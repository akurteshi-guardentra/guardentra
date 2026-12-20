import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { LOGO_MAX_DIMENSION, OrgLogoImageError, reencodeLogo } from '../../server/lib/orgLogoImage';
import {
  PNG_SIGNATURE,
  parsePng,
  pngChunk,
  pngFile,
  pngHeader,
  solidPng,
  solidRows,
} from './orgLogoPngFixture';

async function codeOf(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (err) {
    expect(err).toBeInstanceOf(OrgLogoImageError);
    return (err as OrgLogoImageError).code;
  }
  throw new Error('expected a rejection');
}

/** Runs `fn` and returns how long it blocked and how much memory the process gained. */
async function cost(fn: () => Promise<unknown>): Promise<{ ms: number; mb: number }> {
  const before = process.memoryUsage().rss;
  const started = performance.now();
  try {
    await fn();
  } catch {
    /* the outcome is asserted by the caller */
  }
  return {
    ms: performance.now() - started,
    mb: (process.memoryUsage().rss - before) / (1024 * 1024),
  };
}

const idat = (rows: Buffer) => pngChunk('IDAT', deflateSync(rows));
const MARKER = 'HIDDEN-PAYLOAD-<script>alert(1)</script>';

describe('#359 logo re-encoding: what is accepted', () => {
  it('writes a new RGBA PNG with the same pixels and only the three needed chunks', async () => {
    const out = await reencodeLogo(solidPng(40, 20, [10, 120, 240, 255]));
    const parsed = parsePng(out.png);
    expect([out.width, out.height, parsed.colorType]).toEqual([40, 20, 6]);
    expect(parsed.chunkTypes).toEqual(['IHDR', 'IDAT', 'IEND']);
    expect(parsed.rows.equals(solidRows(40, 20, [10, 120, 240, 255]))).toBe(true);
  });

  it('accepts an RGB PNG, which some browsers write for an opaque canvas', async () => {
    const out = await reencodeLogo(solidPng(8, 8, [200, 30, 30]));
    const parsed = parsePng(out.png);
    expect(parsed.colorType).toBe(2);
    expect(parsed.rows.equals(solidRows(8, 8, [200, 30, 30]))).toBe(true);
  });

  it('accepts the largest allowed size and image data split across chunks', async () => {
    const rows = solidRows(LOGO_MAX_DIMENSION, LOGO_MAX_DIMENSION, [1, 2, 3, 255]);
    const packed = deflateSync(rows);
    const out = await reencodeLogo(
      pngFile([
        pngHeader(LOGO_MAX_DIMENSION, LOGO_MAX_DIMENSION),
        pngChunk('IDAT', packed.subarray(0, 10)),
        pngChunk('IDAT', packed.subarray(10)),
        pngChunk('IEND'),
      ]),
    );
    expect(parsePng(out.png).rows.equals(rows)).toBe(true);
  });

  it('keeps every valid row filter and refuses an unknown one', async () => {
    const rows = solidRows(4, 5, [9, 9, 9, 255]);
    for (let y = 0; y < 5; y += 1) rows[y * 17] = y; // filters 0..4
    const ok = await reencodeLogo(pngFile([pngHeader(4, 5), idat(rows), pngChunk('IEND')]));
    expect(parsePng(ok.png).rows.equals(rows)).toBe(true);
    rows[0] = 5;
    expect(await codeOf(() => reencodeLogo(pngFile([pngHeader(4, 5), idat(rows), pngChunk('IEND')])))).toBe(
      'invalid_image',
    );
  });

  it('drops everything in the upload that is not pixels', async () => {
    const rows = solidRows(16, 16, [1, 2, 3, 255]);
    const { png: out } = await reencodeLogo(
      Buffer.concat([
        pngFile([
          pngHeader(16, 16),
          pngChunk('tEXt', Buffer.from(`Comment\0${MARKER}`, 'latin1')),
          pngChunk('iCCP', Buffer.from(MARKER, 'latin1')),
          idat(rows),
          pngChunk('zTXt', Buffer.from(MARKER, 'latin1')),
          pngChunk('IEND'),
        ]),
        Buffer.from(MARKER, 'latin1'),
      ]),
    );
    expect(out.includes(Buffer.from('HIDDEN-PAYLOAD', 'latin1'))).toBe(false);
    expect(parsePng(out).chunkTypes).toEqual(['IHDR', 'IDAT', 'IEND']);
  });
});

describe('#359 logo re-encoding: what is refused', () => {
  it('refuses anything that is not a PNG, including a JPG', async () => {
    for (const bytes of [
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1'),
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]),
      Buffer.from('<html></html>'),
      Buffer.alloc(0),
      PNG_SIGNATURE.subarray(0, 7),
    ]) {
      expect(await codeOf(() => reencodeLogo(bytes))).toBe('unsupported_type');
    }
  });

  it.each([
    ['16-bit', { bitDepth: 16 }],
    ['greyscale', { colorType: 0 }],
    ['palette', { colorType: 3 }],
    ['greyscale with alpha', { colorType: 4 }],
    ['interlaced', { interlace: 1 }],
    ['unknown compression', { compression: 1 }],
    ['unknown filter method', { filter: 1 }],
  ])('refuses a %s PNG', async (_label, options) => {
    const file = pngFile([pngHeader(8, 8, options), idat(solidRows(8, 8, [0, 0, 0, 255])), pngChunk('IEND')]);
    expect(await codeOf(() => reencodeLogo(file))).toBe('unsupported_type');
  });

  it('refuses a palette chunk or any critical chunk it does not know', async () => {
    const rows = idat(solidRows(8, 8, [0, 0, 0, 255]));
    for (const extra of [pngChunk('PLTE', Buffer.alloc(3)), pngChunk('ZZZZ', Buffer.alloc(1))]) {
      expect(await codeOf(() => reencodeLogo(pngFile([pngHeader(8, 8), extra, rows, pngChunk('IEND')])))).toBe(
        'unsupported_type',
      );
    }
  });

  it('refuses a size over the limit from the header alone, quickly and without memory', async () => {
    for (const [w, h] of [
      [LOGO_MAX_DIMENSION + 1, 1],
      [1, LOGO_MAX_DIMENSION + 1],
      [30000, 30000],
      [0xffffffff, 0xffffffff],
    ]) {
      const file = pngFile([pngHeader(w, h), idat(Buffer.alloc(16)), pngChunk('IEND')]);
      let code = '';
      const used = await cost(async () => {
        code = await codeOf(() => reencodeLogo(file));
      });
      expect(code).toBe('image_too_large');
      expect(used.ms).toBeLessThan(200);
      expect(used.mb).toBeLessThan(50);
    }
    expect(await codeOf(() => reencodeLogo(pngFile([pngHeader(0, 8), idat(Buffer.alloc(1)), pngChunk('IEND')])))).toBe(
      'invalid_image',
    );
  });

  it('refuses a second header that swaps in a huge size, without allocating for it', async () => {
    const file = pngFile([
      pngHeader(16, 16),
      pngHeader(20000, 20000),
      idat(solidRows(16, 16, [0, 0, 0, 255])),
      pngChunk('IEND'),
    ]);
    let code = '';
    const used = await cost(async () => {
      code = await codeOf(() => reencodeLogo(file));
    });
    expect(code).toBe('invalid_image');
    expect(used.mb).toBeLessThan(50);
  });

  it('refuses image data that is missing, empty or cut short, so no unwritten pixel is ever served', async () => {
    const full = deflateSync(solidRows(512, 1, [7, 7, 7, 255]));
    const files = [
      pngFile([pngHeader(512, 1), pngChunk('IEND')]), // no IDAT
      pngFile([pngHeader(512, 1), pngChunk('IDAT'), pngChunk('IEND')]), // empty IDAT
      pngFile([pngHeader(512, 1), pngChunk('IDAT', full.subarray(0, 2)), pngChunk('IEND')]), // zlib header only
      pngFile([pngHeader(512, 1), pngChunk('IDAT', full.subarray(0, 6)), pngChunk('IEND')]), // cut short
      // A complete stream for a smaller picture than the header claims.
      pngFile([pngHeader(512, 153), idat(solidRows(512, 1, [7, 7, 7, 255])), pngChunk('IEND')]),
      pngFile([pngHeader(15, 1), pngChunk('IDAT', deflateSync(Buffer.alloc(0))), pngChunk('IEND')]),
    ];
    // Leave recognisable bytes in freed memory first: none may appear in an output.
    for (let i = 0; i < 200; i += 1) Buffer.allocUnsafe(4096).fill('Authorization: Bearer SECRET-TOKEN ');
    for (let round = 0; round < 20; round += 1) {
      for (const file of files) {
        expect(await codeOf(() => reencodeLogo(file))).toBe('invalid_image');
      }
    }
  });

  it('refuses image data that inflates past the picture, without inflating all of it', async () => {
    const bomb = pngFile([
      pngHeader(16, 16),
      pngChunk('IDAT', deflateSync(Buffer.alloc(512 * 1024 * 1024), { level: 9 })),
      pngChunk('IEND'),
    ]);
    expect(bomb.length).toBeLessThan(1024 * 1024);
    let code = '';
    const used = await cost(async () => {
      code = await codeOf(() => reencodeLogo(bomb));
    });
    expect(code).toBe('invalid_image');
    expect(used.ms).toBeLessThan(500);
    expect(used.mb).toBeLessThan(50);
    // One byte too many is also refused.
    const over = Buffer.concat([solidRows(4, 4, [0, 0, 0, 255]), Buffer.alloc(1)]);
    expect(await codeOf(() => reencodeLogo(pngFile([pngHeader(4, 4), idat(over), pngChunk('IEND')])))).toBe(
      'invalid_image',
    );
  });

  it('refuses chunks that are out of order, cut short, overlong or never end', async () => {
    const rows = idat(solidRows(16, 16, [0, 0, 0, 255]));
    const good = pngFile([pngHeader(16, 16), rows, pngChunk('IEND')]);
    const overrun = Buffer.from(good);
    overrun.writeUInt32BE(0xffffffff, 8 + 25);
    const longHeader = pngFile([pngChunk('IHDR', Buffer.alloc(14)), rows, pngChunk('IEND')]);
    for (const file of [
      pngFile([pngChunk('tEXt', Buffer.from('x')), pngHeader(16, 16), rows, pngChunk('IEND')]),
      pngFile([rows, pngHeader(16, 16), pngChunk('IEND')]),
      overrun,
      longHeader,
      good.subarray(0, good.length - 12), // no IEND
      good.subarray(0, 40),
      pngFile([pngHeader(16, 16), rows, pngChunk('IEND', Buffer.alloc(8))]),
      PNG_SIGNATURE,
    ]) {
      expect(await codeOf(() => reencodeLogo(file))).toBe('invalid_image');
    }
  });

  it('does not hold up the server while it compresses a slow-to-compress picture', async () => {
    // Every byte randomly 0 or 1: the worst case found for the compressor.
    const rows = Buffer.alloc((1 + 512 * 4) * 512);
    let state = 0x2545f491;
    for (let i = 0; i < rows.length; i += 1) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      rows[i] = (state >>> 7) & 1;
    }
    for (let y = 0; y < 512; y += 1) rows[y * (1 + 512 * 4)] = 0;
    const file = pngFile([pngHeader(512, 512), idat(rows), pngChunk('IEND')]);

    // A timer due every 5 ms measures the longest stretch the event loop was held.
    let longestGap = 0;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      longestGap = Math.max(longestGap, now - last);
      last = now;
    }, 5);
    const started = performance.now();
    last = started;
    const out = await reencodeLogo(file);
    const total = performance.now() - started;
    clearInterval(timer);

    expect(parsePng(out.png).rows.equals(rows)).toBe(true);
    // Level 9 on the event loop took about 3.6 s here; the loop must stay free.
    expect(longestGap).toBeLessThan(150);
    expect(total).toBeLessThan(1500);
  });

  it('stays fast on a file made of very many tiny chunks', async () => {
    const packed = deflateSync(solidRows(16, 16, [0, 0, 0, 255]));
    const parts = [pngHeader(16, 16)];
    for (let i = 0; i < 60_000; i += 1) parts.push(pngChunk('tEXt', Buffer.from('k\0v')));
    for (const byte of packed) parts.push(pngChunk('IDAT', Buffer.from([byte])));
    parts.push(pngChunk('IEND'));
    const file = pngFile(parts);
    expect(file.length).toBeLessThan(1536 * 1024);
    let ok = false;
    const used = await cost(async () => {
      ok = (await reencodeLogo(file)).width === 16;
    });
    expect(ok).toBe(true);
    expect(used.ms).toBeLessThan(1000);
  });
});
