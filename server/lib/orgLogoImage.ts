import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';

/**
 * Turns an uploaded logo into a clean PNG (#359).
 *
 * The uploaded bytes are never stored or served. They are decoded to plain
 * pixels and a new PNG is written from those pixels, so nothing else in the file
 * (metadata, trailing data, a second format hidden inside) survives. That is why
 * a logo does not wait for the malware scanner the way evidence files do.
 */

export const LOGO_MAX_SOURCE_DIMENSION = 4096;
/** Kept low enough that the largest accepted JPG decodes inside the decoder's memory ceiling. */
export const LOGO_MAX_SOURCE_PIXELS = 5_000_000;
export const LOGO_OUTPUT_MAX_DIMENSION = 512;

export class OrgLogoImageError extends Error {
  constructor(
    public readonly code: 'unsupported_type' | 'invalid_image' | 'image_too_large',
    message: string,
  ) {
    super(message);
    this.name = 'OrgLogoImageError';
  }
}

type Pixels = { width: number; height: number; data: Uint8Array };

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function sniffLogoType(bytes: Buffer): 'png' | 'jpeg' | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  return null;
}

function checkDimensions(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new OrgLogoImageError('invalid_image', 'The file is not a readable image.');
  }
  if (
    width > LOGO_MAX_SOURCE_DIMENSION ||
    height > LOGO_MAX_SOURCE_DIMENSION ||
    width * height > LOGO_MAX_SOURCE_PIXELS
  ) {
    throw new OrgLogoImageError(
      'image_too_large',
      `The image is too large. Use one up to ${LOGO_MAX_SOURCE_DIMENSION} pixels on each side.`,
    );
  }
}

/**
 * Walks the PNG chunk list before any pixel memory is allocated and returns the
 * image size. The decoder is only handed a file whose one and only IHDR is the
 * first chunk and is not interlaced: a second IHDR would replace the size that
 * was checked, and the decoder inflates an interlaced image with no output limit.
 */
function pngHeaderSize(bytes: Buffer): { width: number; height: number; end: number } {
  const invalid = () => new OrgLogoImageError('invalid_image', 'The file is not a readable image.');
  let offset = 8;
  let size: { width: number; height: number } | null = null;
  let sawEnd = false;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    const next = offset + 12 + length;
    if (next > bytes.length) throw invalid();
    if (type === 'IHDR') {
      if (size || offset !== 8 || length !== 13) throw invalid();
      if (bytes[offset + 8 + 12] !== 0) {
        throw new OrgLogoImageError(
          'unsupported_type',
          'Interlaced PNG images are not supported. Save the logo as a standard PNG.',
        );
      }
      size = { width: bytes.readUInt32BE(offset + 8), height: bytes.readUInt32BE(offset + 12) };
    } else if (!size) {
      throw invalid();
    }
    offset = next;
    if (type === 'IEND') {
      sawEnd = true;
      break;
    }
  }
  if (!size || !sawEnd) throw invalid();
  return { ...size, end: offset };
}

/** Size from the first JPEG frame header, read before any pixel memory is allocated. */
function jpegHeaderSize(bytes: Buffer): { width: number; height: number } {
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1];
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      offset += 2;
      continue;
    }
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2) break;
    const isFrame =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  throw new OrgLogoImageError('invalid_image', 'The file is not a readable image.');
}

function decode(bytes: Buffer): Pixels {
  const type = sniffLogoType(bytes);
  if (!type) {
    throw new OrgLogoImageError('unsupported_type', 'Upload a PNG or JPG image.');
  }
  const pngHeader = type === 'png' ? pngHeaderSize(bytes) : null;
  const header = pngHeader || jpegHeaderSize(bytes);
  checkDimensions(header.width, header.height);
  try {
    if (type === 'png') {
      // Only the validated chunk list is decoded; bytes after IEND are dropped.
      const png = PNG.sync.read(bytes.subarray(0, pngHeader?.end));
      checkDimensions(png.width, png.height);
      return { width: png.width, height: png.height, data: png.data };
    }
    const image = jpeg.decode(bytes, {
      useTArray: true,
      formatAsRGBA: true,
      maxResolutionInMP: LOGO_MAX_SOURCE_PIXELS / 1_000_000,
      maxMemoryUsageInMB: 160,
    });
    checkDimensions(image.width, image.height);
    return { width: image.width, height: image.height, data: image.data };
  } catch (err) {
    if (err instanceof OrgLogoImageError) throw err;
    // The JPG decoder's own ceilings: report them as size, not as a broken file.
    if (/maxMemoryUsageInMB|maxResolutionInMP/.test(String((err as Error)?.message))) {
      throw new OrgLogoImageError('image_too_large', 'The image is too large. Use a smaller logo.');
    }
    throw new OrgLogoImageError('invalid_image', 'The file is not a readable image.');
  }
}

/** Area-average downscale with alpha-weighted colour, so transparent edges stay clean. */
function downscale(source: Pixels, maxDimension: number): Pixels {
  const scale = Math.min(1, maxDimension / Math.max(source.width, source.height));
  if (scale === 1) return source;
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  const out = new Uint8Array(width * height * 4);
  const xRatio = source.width / width;
  const yRatio = source.height / height;
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.floor(y * yRatio);
    const y1 = Math.max(y0 + 1, Math.min(source.height, Math.ceil((y + 1) * yRatio)));
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.floor(x * xRatio);
      const x1 = Math.max(x0 + 1, Math.min(source.width, Math.ceil((x + 1) * xRatio)));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = y0; sy < y1; sy += 1) {
        let i = (sy * source.width + x0) * 4;
        for (let sx = x0; sx < x1; sx += 1) {
          const alpha = source.data[i + 3];
          r += source.data[i] * alpha;
          g += source.data[i + 1] * alpha;
          b += source.data[i + 2] * alpha;
          a += alpha;
          i += 4;
        }
      }
      const o = (y * width + x) * 4;
      if (a > 0) {
        out[o] = Math.round(r / a);
        out[o + 1] = Math.round(g / a);
        out[o + 2] = Math.round(b / a);
        out[o + 3] = Math.round(a / ((y1 - y0) * (x1 - x0)));
      }
    }
  }
  return { width, height, data: out };
}

export type ReencodedLogo = { png: Buffer; width: number; height: number };

/**
 * Decode an uploaded PNG or JPG and write a new PNG no larger than
 * `maxDimension` on its long side. Throws OrgLogoImageError for
 * anything that is not a readable PNG/JPG within the size limits.
 */
export function reencodeLogo(
  bytes: Buffer,
  maxDimension: number = LOGO_OUTPUT_MAX_DIMENSION,
): ReencodedLogo {
  const pixels = downscale(decode(bytes), maxDimension);
  const png = new PNG({ width: pixels.width, height: pixels.height });
  png.data = Buffer.from(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength);
  return {
    png: PNG.sync.write(png, { colorType: 6, deflateLevel: 9 }),
    width: pixels.width,
    height: pixels.height,
  };
}
