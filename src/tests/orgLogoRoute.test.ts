// @vitest-environment node
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOrgLogoRouter } from '../../server/routes/orgLogo';
import { parseOrgLogoPath } from '../lib/orgLogo';
import { fakeDb } from './orgLogoFakeDb';
import { solidPng } from './orgLogoPngFixture';

// The real middleware chain over real HTTP: limiter, caller check, body parser,
// handler. Mounted the way server.ts mounts it, after the global JSON parser.
let server: Server | undefined;

async function start(perMinute = 100) {
  const { db, rows } = fakeDb({
    'users/admin-1': { organizationId: 'org-1', role: 'admin' },
    'users/member-1': { organizationId: 'org-1', role: 'member' },
    'organizations/org-1': { name: 'Customer Co' },
  });
  const verifyIdToken = vi.fn(async (token: string) => {
    if (token === 'admin') return { uid: 'admin-1' } as never;
    if (token === 'member') return { uid: 'member-1' } as never;
    throw new Error('bad token');
  });
  const app = express();
  app.use(express.json());
  app.use(
    '/api/org/logo',
    createOrgLogoRouter({ db, verifyIdToken, allowUpload: () => true }, { perMinute }),
  );
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = (
    method: 'POST' | 'DELETE',
    token: string | null,
    body?: Buffer | string,
    contentType = 'image/png',
  ) =>
    fetch(`${origin}/api/org/logo`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': contentType } : {}),
      },
      body: body as BodyInit | undefined,
    });
  return { rows, send, verifyIdToken };
}

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

const OVERSIZED = Buffer.concat([solidPng(8, 8), Buffer.alloc(1536 * 1024 + 1)]);

describe('#359 logo upload route', () => {
  it('saves a PNG from an admin and removes it again', async () => {
    const { rows, send } = await start();
    const saved = await send('POST', 'admin', solidPng(32, 16));
    expect(saved.status).toBe(200);
    const body = (await saved.json()) as { logoUrl: string };
    expect(parseOrgLogoPath(body.logoUrl)?.organizationId).toBe('org-1');
    expect(rows.get('organizations/org-1')?.logoUrl).toBe(body.logoUrl);

    const removed = await send('DELETE', 'admin');
    expect(removed.status).toBe(200);
    expect(rows.get('organizations/org-1')?.logoUrl).toBeNull();
  });

  it.each([
    ['no token', null, 401, 'authentication_required'],
    ['a bad token', 'forged', 401, 'invalid_token'],
    ['a member', 'member', 403, 'admin_required'],
  ])('answers %s before reading an oversized body', async (_label, token, status, code) => {
    const { rows, send } = await start();
    // Were the body read first, the parser would answer 413 instead.
    const res = await send('POST', token, OVERSIZED);
    expect(res.status).toBe(status);
    expect(((await res.json()) as { code: string }).code).toBe(code);
    expect(rows.get('organizations/org-1')?.logoUrl).toBeUndefined();
  });

  it('answers an oversized body from an admin with a JSON 413', async () => {
    const { send } = await start();
    const res = await send('POST', 'admin', OVERSIZED);
    expect(res.status).toBe(413);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(((await res.json()) as { code: string }).code).toBe('file_too_large');
  });

  it.each([
    ['a JSON body', JSON.stringify({ logoUrl: 'https://outside.example/pixel.png' }), 'application/json'],
    ['a JPG content type', solidPng(8, 8), 'image/jpeg'],
    ['an SVG content type', '<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml'],
    ['an SVG declared as PNG', '<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/png'],
    ['no content type match', solidPng(8, 8), 'application/octet-stream'],
  ])('refuses %s from an admin and saves nothing', async (_label, body, contentType) => {
    const { rows, send } = await start();
    const res = await send('POST', 'admin', body, contentType);
    expect(res.status).toBe(415);
    expect(rows.get('organizations/org-1')?.logoUrl).toBeUndefined();
  });

  it('limits requests per address before any token is checked', async () => {
    const { send, verifyIdToken } = await start(3);
    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await send('POST', 'forged', solidPng(8, 8))).status);
    expect(statuses).toEqual([401, 401, 401, 429, 429]);
    expect(verifyIdToken).toHaveBeenCalledTimes(3);
  });
});
