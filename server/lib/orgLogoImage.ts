import { promisify } from 'node:util';
import { deflate, inflate } from 'node:zlib';

// Both run on the worker pool, not the event loop: compression time depends on
// the picture (up to a few hundred milliseconds for 512 x 512 low-entropy noise).
const inflateAsync = promisify(inflate);
const deflateAsync = promisify(deflate);

/**
 * Turns an uploaded logo into a clean PNG (#359).
 *
 * The browser draws the chosen PNG or JPG onto a canvas and uploads the canvas
 * as a small PNG, so the server never runs a general image decoder on a file a
 * stranger wrote. What the server accepts is one narrow shape only:
 *
 *   8-bit RGB or RGBA, not interlaced, at most 512 x 512, and image data that
 *   inflates to exactly width x height pixels with valid row filters.
 *
 * Any byte string of that shape is a picture and nothing else. The server then
 * writes a new file from those rows: its own header, its own compression, no
 * other chunk. Metadata, text, colour profiles and trailing data cannot survive.
 * That is why a logo does not wait for the malware scanner the way evidence
 * files do. Every size is checked before memory is allocated for it, and the
 * decompression and compression run off the event loop.
 */

export const LOGO_MAX_DIMENSION = 512;

export class OrgLogoImageError extends Error {
  constructor(
    public readonly code: 'unsupported_type' | 'invalid_image' | 'image_too_large',
    message: string,
  ) {
    super(message);
    this.name = 'OrgLogoImageError';
  }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const COLOR_RGB = 2;
const COLOR_RGBA = 6;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
}

export function isPng(bytes: Buffer): boolean {
  return bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE);
}

const invalid = () => new OrgLogoImageError('invalid_image', 'The file is not a readable image.');

export type ReencodedLogo = { png: Buffer; width: number; height: number };

/**
 * Checks that `bytes` is a PNG of the accepted shape and returns a new PNG built
 * from its pixel rows. Throws OrgLogoImageError for anything else.
 */
export async function reencodeLogo(bytes: Buffer): Promise<ReencodedLogo> {
  if (!isPng(bytes)) {
    throw new OrgLogoImageError('unsupported_type', 'Upload a PNG or JPG image.');
  }

  let width = 0;
  let height = 0;
  let colorType = -1;
  let sawHeader = false;
  let sawEnd = false;
  const data: Buffer[] = [];

  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    const start = offset + 8;
    const next = start + length + 4;
    if (next > bytes.length) throw invalid();

    if (type === 'IHDR') {
      if (sawHeader || offset !== 8 || length !== 13) throw invalid();
      sawHeader = true;
      width = bytes.readUInt32BE(start);
      height = bytes.readUInt32BE(start + 4);
      const bitDepth = bytes[start + 8];
      colorType = bytes[start + 9];
      const compression = bytes[start + 10];
      const filter = bytes[start + 11];
      const interlace = bytes[start + 12];
      if (width < 1 || height < 1) throw invalid();
      if (width > LOGO_MAX_DIMENSION || height > LOGO_MAX_DIMENSION) {
        throw new OrgLogoImageError(
          'image_too_large',
          `The image is too large. Use one up to ${LOGO_MAX_DIMENSION} pixels on each side.`,
        );
      }
      if (
        bitDepth !== 8 ||
        (colorType !== COLOR_RGB && colorType !== COLOR_RGBA) ||
        compression !== 0 ||
        filter !== 0 ||
        interlace !== 0
      ) {
        throw new OrgLogoImageError('unsupported_type', 'This kind of PNG is not supported.');
      }
    } else if (!sawHeader) {
      throw invalid();
    } else if (type === 'IDAT') {
      data.push(bytes.subarray(start, start + length));
    } else if (type === 'IEND') {
      if (length !== 0) throw invalid();
      sawEnd = true;
      break;
    } else if ((type.charCodeAt(0) & 0x20) === 0) {
      // Any other critical chunk (a palette, or one this reader does not know).
      throw new OrgLogoImageError('unsupported_type', 'This kind of PNG is not supported.');
    }
    // Other ancillary chunks are skipped unread and never copied.
    offset = next;
  }
  if (!sawHeader || !sawEnd || !data.length) throw invalid();

  const bytesPerPixel = colorType === COLOR_RGBA ? 4 : 3;
  const rowLength = 1 + width * bytesPerPixel;
  const expected = rowLength * height; // at most 513 * 4 * 512, about 1 MB
  let rows: Buffer;
  try {
    // Never produces more than the image needs: a larger stream is an error.
    rows = await inflateAsync(Buffer.concat(data), { maxOutputLength: expected });
  } catch {
    throw invalid();
  }
  // A short stream would leave pixels that were never written.
  if (rows.length !== expected) throw invalid();
  for (let y = 0; y < height; y += 1) {
    if (rows[y * rowLength] > 4) throw invalid();
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, colorType, 0, 0, 0], 8);
  const png = Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', header),
    // Default level: level 9 is many times slower on some pictures for little gain.
    chunk('IDAT', await deflateAsync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return { png, width, height };
}
