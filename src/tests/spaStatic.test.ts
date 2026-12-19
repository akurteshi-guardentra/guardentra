// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { acceptedEncodings, findPrecompressed, mountSpaStatic } from '../../server/lib/spaStatic';
// @ts-ignore plain .mjs build script
import { precompressDir } from '../../scripts/precompress-dist.mjs';

const BIG_JS = `export const x = "${'guardentra '.repeat(400)}";\n`;
const SECRET = 'outside-dist-secret';

type Reply = { status: number; headers: http.IncomingHttpHeaders; body: Buffer };

function get(port: number, urlPath: string, acceptEncoding?: string, method = 'GET'): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: urlPath, method, headers: acceptEncoding ? { 'accept-encoding': acceptEncoding } : {} },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      }
    );
    req.on('error', reject);
    req.end();
  });
}

describe('acceptedEncodings', () => {
  it('reads plain and weighted lists and honours q=0', () => {
    expect([...acceptedEncodings('gzip, deflate, br')]).toEqual(['gzip', 'deflate', 'br']);
    expect(acceptedEncodings('br;q=0, gzip;q=0.5').has('br')).toBe(false);
    expect(acceptedEncodings('br;q=0, gzip;q=0.5').has('gzip')).toBe(true);
    expect(acceptedEncodings(undefined).size).toBe(0);
  });
});

describe('mountSpaStatic with precompressed assets', () => {
  let root: string;
  let dist: string;
  let server: http.Server;
  let port: number;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ge-spa-'));
    dist = path.join(root, 'dist');
    fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(root, 'secret.txt'), SECRET);
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>t</title>');
    fs.writeFileSync(path.join(dist, 'assets', 'app-abc123.js'), BIG_JS);
    fs.writeFileSync(path.join(dist, 'assets', 'app-abc123.css'), `.a{color:red}${'/* pad */'.repeat(300)}`);
    fs.writeFileSync(path.join(dist, 'assets', 'tiny-abc123.js'), 'export{}');
    fs.writeFileSync(path.join(dist, 'assets', 'font-abc123.woff2'), Buffer.alloc(4096, 7));
    precompressDir(path.join(dist, 'assets'));
    const app = express();
    mountSpaStatic(app, dist);
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise((r) => server.close(r));
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('precompresses large text files only', () => {
    const found = findPrecompressed(path.join(dist, 'assets'));
    expect([...found.keys()].sort()).toEqual(['app-abc123.css', 'app-abc123.js']);
  });

  it('sends brotli when accepted, with the script content type and immutable caching', async () => {
    const r = await get(port, '/assets/app-abc123.js', 'gzip, deflate, br');
    expect(r.status).toBe(200);
    expect(r.headers['content-encoding']).toBe('br');
    expect(r.headers['content-type']).toMatch(/javascript/);
    expect(r.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(r.headers.vary).toMatch(/Accept-Encoding/i);
    expect(zlib.brotliDecompressSync(r.body).toString()).toBe(BIG_JS);
    expect(r.body.length).toBeLessThan(BIG_JS.length / 4);
    // Same rule as the plain files (#331): nothing that lets a browser resume a cut-off download.
    expect(r.headers['last-modified']).toBeUndefined();
    expect(r.headers['accept-ranges']).toBeUndefined();
  });

  it('sends gzip when brotli is not accepted', async () => {
    const r = await get(port, '/assets/app-abc123.css', 'gzip');
    expect(r.headers['content-encoding']).toBe('gzip');
    expect(r.headers['content-type']).toMatch(/text\/css/);
    expect(zlib.gunzipSync(r.body).toString()).toContain('.a{color:red}');
  });

  it('sends the plain file, still marked Vary, when no encoding is accepted', async () => {
    const r = await get(port, '/assets/app-abc123.js', 'identity');
    expect(r.status).toBe(200);
    expect(r.headers['content-encoding']).toBeUndefined();
    expect(r.headers.vary).toMatch(/Accept-Encoding/i);
    expect(r.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(r.body.toString()).toBe(BIG_JS);
  });

  it('answers HEAD with the compressed headers and no body', async () => {
    const r = await get(port, '/assets/app-abc123.js', 'br', 'HEAD');
    expect(r.status).toBe(200);
    expect(r.headers['content-encoding']).toBe('br');
    expect(r.body.length).toBe(0);
  });

  it('serves files without a compressed copy unchanged', async () => {
    const tiny = await get(port, '/assets/tiny-abc123.js', 'br');
    expect(tiny.headers['content-encoding']).toBeUndefined();
    expect(tiny.body.toString()).toBe('export{}');
    const font = await get(port, '/assets/font-abc123.woff2', 'br');
    expect(font.status).toBe(200);
    expect(font.headers['content-encoding']).toBeUndefined();
  });

  it('keeps a plain 404 (never index.html) for an unknown asset', async () => {
    const r = await get(port, '/assets/gone-000000.js', 'br');
    expect(r.status).toBe(404);
    expect(r.headers['content-type']).toMatch(/text\/plain/);
    expect(r.headers['cache-control']).toBe('no-store');
  });

  it('never reads outside dist/assets', async () => {
    for (const p of ['/assets/..%2f..%2fsecret.txt', '/assets/%2e%2e/%2e%2e/secret.txt', '/assets/..%5c..%5csecret.txt', '/assets/%00']) {
      const r = await get(port, p, 'br');
      expect(r.body.toString()).not.toContain(SECRET);
      expect(r.headers['content-encoding']).toBeUndefined();
    }
  });

  it('still serves index.html with no-cache for app routes', async () => {
    const r = await get(port, '/dashboard', 'br');
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-cache');
    expect(r.body.toString()).toContain('<title>t</title>');
  });
});
