import { deflateSync, inflateSync } from 'node:zlib';

/** Hand-built PNG files for the logo tests (#359): honest ones and hostile ones. */

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(bytes: Uint8Array): number {
  let c = ~0;
  for (const byte of bytes) {
    c ^= byte;
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

export function pngChunk(type: string, data: Buffer = Buffer.alloc(0)): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
}

export type HeaderOptions = {
  bitDepth?: number;
  colorType?: number;
  compression?: number;
  filter?: number;
  interlace?: number;
};

export function pngHeader(width: number, height: number, options: HeaderOptions = {}): Buffer {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data.set(
    [
      options.bitDepth ?? 8,
      options.colorType ?? 6,
      options.compression ?? 0,
      options.filter ?? 0,
      options.interlace ?? 0,
    ],
    8,
  );
  return pngChunk('IHDR', data);
}

/** Unfiltered rows (filter byte 0) of one colour. */
export function solidRows(width: number, height: number, pixel: number[]): Buffer {
  const row = Buffer.alloc(1 + width * pixel.length);
  for (let x = 0; x < width; x += 1) row.set(pixel, 1 + x * pixel.length);
  return Buffer.concat(Array.from({ length: height }, () => row));
}

export function pngFile(chunks: Buffer[]): Buffer {
  return Buffer.concat([PNG_SIGNATURE, ...chunks]);
}

/** A well-formed 8-bit PNG of one colour: RGBA for a 4-value pixel, RGB for 3. */
export function solidPng(width: number, height: number, pixel: number[] = [10, 120, 240, 255]): Buffer {
  return pngFile([
    pngHeader(width, height, { colorType: pixel.length === 4 ? 6 : 2 }),
    pngChunk('IDAT', deflateSync(solidRows(width, height, pixel))),
    pngChunk('IEND'),
  ]);
}

export type ParsedPng = {
  width: number;
  height: number;
  colorType: number;
  chunkTypes: string[];
  rows: Buffer;
};

/** Reads back a PNG written by the server, for assertions. */
export function parsePng(bytes: Buffer): ParsedPng {
  const chunkTypes: string[] = [];
  const data: Buffer[] = [];
  let width = 0;
  let height = 0;
  let colorType = -1;
  let offset = 8;
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    chunkTypes.push(type);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      colorType = body[9];
    }
    if (type === 'IDAT') data.push(body);
    offset += 12 + length;
  }
  return { width, height, colorType, chunkTypes, rows: inflateSync(Buffer.concat(data)) };
}
