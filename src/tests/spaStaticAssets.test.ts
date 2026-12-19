import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mountSpaStatic } from '../../server/lib/spaStatic';

// A browser keeps a cut-off download only when the response allows byte ranges and
// carries a strong validator (Last-Modified counts). It then completes the file with a
// range request, and behind a compressing proxy the halves need not match: the result is
// a broken file cached as immutable (staging, 19 Dec 2026). Hashed assets must not allow it.
describe('hashed /assets responses cannot be resumed from a cut-off download', () => {
  let server: Server;
  let base = '';
  let dist = '';

  beforeAll(async () => {
    dist = fs.mkdtempSync(path.join(os.tmpdir(), 'spa-static-'));
    fs.mkdirSync(path.join(dist, 'assets'));
    fs.writeFileSync(path.join(dist, 'assets', 'chunk-abc123.js'), 'export const a = 1;\n'.repeat(200));
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><div id="root"></div>');
    const app = express();
    mountSpaStatic(app, dist);
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((r) => server.close(r));
    fs.rmSync(dist, { recursive: true, force: true });
  });

  it('sends no Last-Modified and no Accept-Ranges, and stays immutable', async () => {
    const res = await fetch(`${base}/assets/chunk-abc123.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get('last-modified')).toBeNull();
    expect(res.headers.get('accept-ranges')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    const etag = res.headers.get('etag');
    // Express static ETags are weak, so they are not a strong validator either.
    expect(etag).toBeTruthy();
    expect(String(etag).startsWith('W/')).toBe(true);
  });

  it('answers a range request with the whole file, never a partial one', async () => {
    const full = await (await fetch(`${base}/assets/chunk-abc123.js`)).text();
    const res = await fetch(`${base}/assets/chunk-abc123.js`, { headers: { Range: 'bytes=100-' } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(full);
  });

  it('still answers a missing hashed file with a plain 404, not index.html', async () => {
    const res = await fetch(`${base}/assets/missing-zzz.js`);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('Not found');
  });
});
