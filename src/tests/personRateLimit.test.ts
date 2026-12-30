// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const verify = vi.hoisted(() => vi.fn());
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ verifyIdToken: verify }) }));
vi.mock('../../server/middleware/requireFirebaseAuth.ts', () => ({ ensureAdmin: vi.fn() }));

import { createPersonRateLimiter } from '../../server/middleware/personRateLimit';

let server: Server;
let origin: string;
const call = async (token?: string) =>
  (await fetch(origin, token ? { headers: { authorization: `Bearer ${token}` } } : {})).status;
const many = async (n: number, token?: string) => {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(await call(token));
  return out;
};

beforeEach(async () => {
  verify.mockReset();
  verify.mockImplementation(async (token: string) => {
    if (!token.startsWith('valid-')) throw new Error('invalid');
    return { uid: token.slice('valid-'.length) };
  });
  const app = express();
  app.use(createPersonRateLimiter({ windowMs: 60_000, max: 3, addressMax: 12 }), (_req, res) => {
    res.json({ ok: true });
  });
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe('limits for each signed-in person', () => {
  it('counts colleagues behind one address apart', async () => {
    expect(await many(4, 'valid-anna')).toEqual([200, 200, 200, 429]);
    expect(await many(4, 'valid-ben')).toEqual([200, 200, 200, 429]);
  });

  it('gives made-up tokens and missing tokens one shared count by address', async () => {
    expect([await call('forged-1'), await call('forged-2'), await call(), await call('forged-3')])
      .toEqual([200, 200, 200, 429]);
    expect(await call('valid-anna')).toBe(200);
  });

  it('still bounds one address in total, before any token is checked', async () => {
    for (const who of ['a', 'b', 'c', 'd']) expect(await many(3, `valid-${who}`)).toEqual([200, 200, 200]);
    verify.mockClear();
    expect(await call('valid-e')).toBe(429);
    expect(verify).not.toHaveBeenCalled();
  });
});
