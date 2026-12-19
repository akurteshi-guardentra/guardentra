#!/usr/bin/env node
/**
 * Writes .br and .gz copies next to the text files in dist/assets after `vite build`.
 * The server (server/lib/spaStatic.ts) sends them to browsers that accept them, so
 * scripts and styles travel at about a third of their size without compressing on
 * every request. Hashed file names never change content, so this runs once per build.
 */
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, gzipSync, constants } from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const COMPRESSIBLE = /\.(js|css|svg|json|txt|map)$/;
/** Below this, the saving is smaller than the cost of a second file lookup. */
export const MIN_BYTES = 1024;

export function precompressDir(dir) {
  let files = 0;
  let before = 0;
  let after = 0;
  for (const name of readdirSync(dir)) {
    if (!COMPRESSIBLE.test(name)) continue;
    const file = path.join(dir, name);
    if (!statSync(file).isFile()) continue;
    const raw = readFileSync(file);
    if (raw.length < MIN_BYTES) continue;
    const br = brotliCompressSync(raw, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
        [constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
      },
    });
    const gz = gzipSync(raw, { level: 9 });
    // Keep a variant only when it is really smaller.
    if (br.length < raw.length) writeFileSync(`${file}.br`, br);
    if (gz.length < raw.length) writeFileSync(`${file}.gz`, gz);
    files += 1;
    before += raw.length;
    after += Math.min(br.length, raw.length);
  }
  return { files, before, after };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = path.resolve(process.argv[2] || 'dist/assets');
  const { files, before, after } = precompressDir(dir);
  const kb = (n) => `${(n / 1024).toFixed(0)} kB`;
  console.log(`precompress: ${files} files, ${kb(before)} -> ${kb(after)} (brotli)`);
}
