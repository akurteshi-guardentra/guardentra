import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import {
  LOGO_OUTPUT_MAX_DIMENSION,
  OrgLogoImageError,
  reencodeLogo,
  sniffLogoType,
} from '../../server/lib/orgLogoImage';

function solidPng(width: number, height: number, rgba: [number, number, number, number]): Buffer {
  const png = new PNG({ width, height });
  for (let i = 0; i < width * height; i += 1) png.data.set(rgba, i * 4);
  return PNG.sync.write(png);
}

function solidJpeg(width: number, height: number): Buffer {
  const data = Buffer.alloc(width * height * 4, 0);
  for (let i = 0; i < width * height; i += 1) data.set([200, 30, 30, 255], i * 4);
  return jpeg.encode({ data, width, height }, 90).data;
}

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(OrgLogoImageError);
    return (err as OrgLogoImageError).code;
  }
  throw new Error('expected a rejection');
}

describe('#359 logo re-encoding', () => {
  it('re-encodes a PNG to a PNG with the same pixels', () => {
    const out = reencodeLogo(solidPng(40, 20, [10, 120, 240, 255]));
    expect(sniffLogoType(out.png)).toBe('png');
    expect([out.width, out.height]).toEqual([40, 20]);
    const decoded = PNG.sync.read(out.png);
    expect([...decoded.data.subarray(0, 4)]).toEqual([10, 120, 240, 255]);
  });

  it('turns a JPG into a PNG', () => {
    const out = reencodeLogo(solidJpeg(64, 32));
    expect(sniffLogoType(out.png)).toBe('png');
    expect([out.width, out.height]).toEqual([64, 32]);
  });

  it('shrinks a large image to the output limit and keeps its shape', () => {
    const out = reencodeLogo(solidPng(2048, 1024, [0, 0, 0, 255]));
    expect(out.width).toBe(LOGO_OUTPUT_MAX_DIMENSION);
    expect(out.height).toBe(LOGO_OUTPUT_MAX_DIMENSION / 2);
  });

  it('keeps transparency when shrinking', () => {
    const out = reencodeLogo(solidPng(1024, 1024, [255, 0, 0, 0]));
    const decoded = PNG.sync.read(out.png);
    expect(decoded.data[3]).toBe(0);
  });

  it('drops everything in the upload that is not pixels', () => {
    const marker = 'HIDDEN-PAYLOAD-<script>alert(1)</script>';
    const source = solidPng(16, 16, [1, 2, 3, 255]);
    // A text chunk before IEND and extra bytes after the end of the image.
    const text = Buffer.from(`Comment\0${marker}`, 'latin1');
    const chunk = Buffer.concat([
      Buffer.from([0, 0, 0, text.length]),
      Buffer.from('tEXt', 'latin1'),
      text,
      Buffer.alloc(4), // checksum is not verified for ancillary chunks we never keep
    ]);
    const iend = source.length - 12;
    const tampered = Buffer.concat([
      source.subarray(0, iend),
      chunk,
      source.subarray(iend),
      Buffer.from(marker, 'latin1'),
    ]);
    let out: Buffer;
    try {
      out = reencodeLogo(tampered).png;
    } catch (err) {
      // Refusing the file is also safe.
      expect(err).toBeInstanceOf(OrgLogoImageError);
      return;
    }
    expect(out.includes(Buffer.from('HIDDEN-PAYLOAD', 'latin1'))).toBe(false);
  });

  it('refuses SVG, GIF, HTML and empty input', () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(codeOf(() => reencodeLogo(svg))).toBe('unsupported_type');
    expect(codeOf(() => reencodeLogo(Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1')))).toBe(
      'unsupported_type',
    );
    expect(codeOf(() => reencodeLogo(Buffer.from('<html></html>')))).toBe('unsupported_type');
    expect(codeOf(() => reencodeLogo(Buffer.alloc(0)))).toBe('unsupported_type');
  });

  it('refuses a file that only starts like an image', () => {
    const png = solidPng(16, 16, [1, 2, 3, 255]);
    expect(codeOf(() => reencodeLogo(png.subarray(0, 40)))).toBe('invalid_image');
    expect(codeOf(() => reencodeLogo(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 2])))).toBe(
      'invalid_image',
    );
  });

  function pngChunk(type: string, data: Buffer): Buffer {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    // The checksum is deliberately left zero: these files must be refused before it matters.
    return Buffer.concat([head, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
  }

  it('refuses a PNG with a second header that swaps in a huge size', () => {
    const honest = solidPng(16, 16, [0, 0, 0, 255]);
    const second = Buffer.alloc(13);
    second.writeUInt32BE(20000, 0);
    second.writeUInt32BE(20000, 4);
    second.set([8, 6, 0, 0, 0], 8);
    const firstEnd = 8 + 12 + 13;
    const crafted = Buffer.concat([
      honest.subarray(0, firstEnd),
      pngChunk('IHDR', second),
      honest.subarray(firstEnd),
    ]);
    const before = process.memoryUsage().rss;
    expect(codeOf(() => reencodeLogo(crafted))).toBe('invalid_image');
    // Refused from the chunk list: no gigabyte pixel buffer was ever allocated.
    expect(process.memoryUsage().rss - before).toBeLessThan(200 * 1024 * 1024);
  });

  it('refuses an interlaced PNG, which the decoder would inflate without a limit', () => {
    const interlaced = Buffer.from(solidPng(16, 16, [0, 0, 0, 255]));
    interlaced[8 + 8 + 12] = 1;
    expect(codeOf(() => reencodeLogo(interlaced))).toBe('unsupported_type');
  });

  it('refuses a PNG whose chunks are out of order, cut short or never end', () => {
    const png = solidPng(16, 16, [0, 0, 0, 255]);
    const signature = png.subarray(0, 8);
    const rest = png.subarray(8);
    // A chunk before the header.
    expect(
      codeOf(() => reencodeLogo(Buffer.concat([signature, pngChunk('tEXt', Buffer.from('x')), rest]))),
    ).toBe('invalid_image');
    // A chunk length that runs past the end of the file.
    const overrun = Buffer.from(png);
    overrun.writeUInt32BE(0x7fffffff, 8 + 12 + 13);
    expect(codeOf(() => reencodeLogo(overrun))).toBe('invalid_image');
    // No IEND.
    expect(codeOf(() => reencodeLogo(png.subarray(0, png.length - 12)))).toBe('invalid_image');
  });

  it('decodes the largest JPG the limits allow', () => {
    const out = reencodeLogo(solidJpeg(2500, 2000));
    expect([out.width, out.height]).toEqual([512, 410]);
  });

  it('reports a JPG over the pixel limit as too large, not as a broken file', () => {
    expect(codeOf(() => reencodeLogo(solidJpeg(3000, 2000)))).toBe('image_too_large');
  });

  it('refuses an image whose header claims a huge size, before decoding it', () => {
    const bomb = Buffer.from(solidPng(8, 8, [0, 0, 0, 255]));
    bomb.writeUInt32BE(30000, 16);
    bomb.writeUInt32BE(30000, 20);
    expect(codeOf(() => reencodeLogo(bomb))).toBe('image_too_large');

    const jpg = Buffer.from(solidJpeg(8, 8));
    const sof = jpg.indexOf(Buffer.from([0xff, 0xc0]));
    expect(sof).toBeGreaterThan(0);
    jpg.writeUInt16BE(60000, sof + 5);
    jpg.writeUInt16BE(60000, sof + 7);
    expect(codeOf(() => reencodeLogo(jpg))).toBe('image_too_large');
  });
});
