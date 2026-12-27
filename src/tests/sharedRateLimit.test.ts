// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SHARED_RATE_LIMIT_PAUSE_MS,
  SHARED_RATE_LIMIT_TIMEOUT_MS,
  configureSharedRateLimitStore,
  createRateLimiter,
  type SharedRateLimitStore,
} from '../../server/middleware/rateLimit';
import {
  RATE_LIMIT_TRANSACTION_DEADLINE_MS,
  alignedWindowStart,
  createFirestoreRateLimitStore,
  rateLimitDocId,
  sharedRateLimitStoreEnabled,
} from '../../server/lib/sharedRateLimitStore';
import aiRoutes from '../../server/routes/ai';

function mockReq(uid: string) {
  return { user: { uid }, ip: '127.0.0.1' } as any;
}

function call(limiter: ReturnType<typeof createRateLimiter>, uid: string) {
  return new Promise<{ allowed: boolean; status?: number; retryAfter?: string }>((resolve) => {
    let retryAfter: string | undefined;
    const res: any = {
      setHeader: (_name: string, value: string) => {
        retryAfter = value;
      },
      status: (code: number) => ({ json: () => resolve({ allowed: false, status: code, retryAfter }) }),
    };
    limiter(mockReq(uid), res, () => resolve({ allowed: true }));
  });
}

/** What a real shared store does, held in one object that two "processes" use. */
function memoryStore(): SharedRateLimitStore & { calls: number } {
  const counts = new Map<string, { windowStart: number; count: number }>();
  return {
    calls: 0,
    async hit(bucket, key, windowMs, now) {
      this.calls += 1;
      const windowStart = alignedWindowStart(now, windowMs);
      const id = `${bucket}|${key}`;
      const entry = counts.get(id);
      const count = entry && entry.windowStart === windowStart ? entry.count + 1 : 1;
      counts.set(id, { windowStart, count });
      return { count, resetAt: windowStart + windowMs };
    },
  };
}

afterEach(() => {
  configureSharedRateLimitStore(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('rate limits shared across server processes (#436 B12)', () => {
  it('two processes together allow the limit once, not once each', async () => {
    configureSharedRateLimitStore(memoryStore());
    const processA = createRateLimiter({ windowMs: 60_000, max: 4, shared: 'ai-user' });
    const processB = createRateLimiter({ windowMs: 60_000, max: 4, shared: 'ai-user' });
    const results = [];
    for (let i = 0; i < 8; i++) results.push(await call(i % 2 ? processB : processA, 'user-1'));
    expect(results.filter((r) => r.allowed)).toHaveLength(4);
    expect(results.slice(4).every((r) => r.status === 429 && Number(r.retryAfter) >= 1)).toBe(true);
    // Another user has their own count.
    expect((await call(processA, 'user-2')).allowed).toBe(true);
  });

  it('without a shared store the same two processes each allow the full limit (the old behaviour)', async () => {
    const processA = createRateLimiter({ windowMs: 60_000, max: 4, shared: 'ai-user' });
    const processB = createRateLimiter({ windowMs: 60_000, max: 4, shared: 'ai-user' });
    const results = [];
    for (let i = 0; i < 8; i++) results.push(await call(i % 2 ? processB : processA, 'user-1'));
    expect(results.filter((r) => r.allowed)).toHaveLength(8);
  });

  it('a limiter without a shared name never asks the store', async () => {
    const store = memoryStore();
    configureSharedRateLimitStore(store);
    const limiter = createRateLimiter({ windowMs: 60_000, max: 1 });
    expect((await call(limiter, 'user-1')).allowed).toBe(true);
    expect((await call(limiter, 'user-1')).status).toBe(429);
    expect(store.calls).toBe(0);
  });

  it('keeps limits with different names apart', async () => {
    configureSharedRateLimitStore(memoryStore());
    const ai = createRateLimiter({ windowMs: 60_000, max: 1, shared: 'ai-user' });
    const notify = createRateLimiter({ windowMs: 60_000, max: 1, shared: 'notify' });
    expect((await call(ai, 'user-1')).allowed).toBe(true);
    expect((await call(notify, 'user-1')).allowed).toBe(true);
    expect((await call(ai, 'user-1')).status).toBe(429);
  });

  it('when the store fails, the process still enforces its own count and says so once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    configureSharedRateLimitStore({
      hit: async () => {
        throw new Error('firestore down');
      },
    });
    const limiter = createRateLimiter({ windowMs: 60_000, max: 2, shared: 'notify' });
    expect((await call(limiter, 'user-1')).allowed).toBe(true);
    expect((await call(limiter, 'user-1')).allowed).toBe(true);
    expect((await call(limiter, 'user-1')).status).toBe(429);
    expect(warn.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it('when the store does not answer in time, the local count decides', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    configureSharedRateLimitStore({ hit: () => new Promise(() => {}) });
    const limiter = createRateLimiter({ windowMs: 60_000, max: 1, shared: 'notify' });
    const pending = call(limiter, 'user-1');
    await vi.advanceTimersByTimeAsync(SHARED_RATE_LIMIT_TIMEOUT_MS + 1);
    expect((await pending).allowed).toBe(true);
    // Already over the limit locally: refused at once, without waiting for the store.
    expect((await call(limiter, 'user-1')).status).toBe(429);
  });

  it('does not ask the store again once this process has seen the caller go over', async () => {
    const store = memoryStore();
    configureSharedRateLimitStore(store);
    const limiter = createRateLimiter({ windowMs: 60_000, max: 2, shared: 'ai-user' });
    for (let i = 0; i < 6; i++) await call(limiter, 'user-1');
    expect(store.calls).toBe(2);
  });

  it('after a store failure it leaves the store alone for a while, then tries again', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 26, 12, 0, 1) });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let calls = 0;
    let broken = true;
    const good = memoryStore();
    configureSharedRateLimitStore({
      hit: (...args) => {
        calls += 1;
        return broken ? Promise.reject(new Error('down')) : good.hit(...args);
      },
    });
    const limiter = createRateLimiter({ windowMs: 600_000, max: 50, shared: 'ai-user' });
    await call(limiter, 'user-1');
    await call(limiter, 'user-1');
    await call(limiter, 'user-2');
    expect(calls).toBe(1);
    broken = false;
    await vi.advanceTimersByTimeAsync(SHARED_RATE_LIMIT_PAUSE_MS + 1);
    expect((await call(limiter, 'user-1')).allowed).toBe(true);
    expect(calls).toBe(2);
  });

  it.each([
    ['fails', () => Promise.reject(new Error('down'))],
    ['does not answer', () => new Promise<never>(() => {})],
  ])('a burst while the store %s still gets exactly the limit', async (_name, hit) => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    configureSharedRateLimitStore({ hit });
    const limiter = createRateLimiter({ windowMs: 60_000, max: 10, shared: 'notify' });
    const burst = Promise.all(Array.from({ length: 11 }, () => call(limiter, 'user-1')));
    await vi.advanceTimersByTimeAsync(SHARED_RATE_LIMIT_TIMEOUT_MS + 1);
    const results = await burst;
    expect(results.filter((r) => r.allowed)).toHaveLength(10);
    expect(results.filter((r) => r.status === 429)).toHaveLength(1);
  });

  it('a timeout for one caller leaves the shared count on for the others', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const good = memoryStore();
    const asked: string[] = [];
    configureSharedRateLimitStore({
      hit: (bucket, key, windowMs, now) => {
        asked.push(key);
        return key === 'slow' ? new Promise<never>(() => {}) : good.hit(bucket, key, windowMs, now);
      },
    });
    const limiter = createRateLimiter({ windowMs: 60_000, max: 5, shared: 'notify' });
    const slow = call(limiter, 'slow');
    await vi.advanceTimersByTimeAsync(SHARED_RATE_LIMIT_TIMEOUT_MS + 1);
    expect((await slow).allowed).toBe(true);
    await call(limiter, 'slow');
    await call(limiter, 'user-2');
    expect(asked).toEqual(['slow', 'user-2']);
  });

  it('a store that throws instead of rejecting is treated as a failure, not a crash', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    configureSharedRateLimitStore({
      hit: () => {
        throw new Error('sync failure');
      },
    });
    const limiter = createRateLimiter({ windowMs: 60_000, max: 1, shared: 'notify' });
    expect((await call(limiter, 'user-1')).allowed).toBe(true);
    expect((await call(limiter, 'user-1')).status).toBe(429);
  });

  it('a caller known only by IP address is counted per process, never in the store', async () => {
    const store = memoryStore();
    configureSharedRateLimitStore(store);
    const limiter = createRateLimiter({ windowMs: 60_000, max: 1, shared: 'notify' });
    const anonymous = () =>
      new Promise<boolean>((resolve) => {
        const res: any = { setHeader: () => {}, status: () => ({ json: () => resolve(false) }) };
        limiter({ ip: '203.0.113.7' } as any, res, () => resolve(true));
      });
    expect(await anonymous()).toBe(true);
    expect(await anonymous()).toBe(false);
    expect(store.calls).toBe(0);
  });

  it('the email and per-organization AI limits are shared ones too', () => {
    const read = (file: string) => readFileSync(new URL(`../../server/${file}`, import.meta.url), 'utf8');
    expect(read('routes/notify.ts')).toContain("shared: 'notify'");
    expect(read('lib/aiGenerateGuard.ts')).toContain("shared: 'ai-generate-org'");
  });

  it('a transaction that never answers does not hold back later requests of that caller', async () => {
    vi.useFakeTimers();
    let transactions = 0;
    const db = {
      collection: () => ({ doc: () => ({}) }),
      runTransaction: () => {
        transactions += 1;
        return transactions === 1
          ? new Promise(() => {})
          : Promise.resolve({ before: 0, windowStart: 0 });
      },
    };
    const store = createFirestoreRateLimitStore(() => db as any);
    const first = store.hit('notify', 'user-1', 60_000, 1).catch((err: Error) => err.message);
    const second = store.hit('notify', 'user-1', 60_000, 2);
    await vi.advanceTimersByTimeAsync(RATE_LIMIT_TRANSACTION_DEADLINE_MS + 1);
    expect(await first).toContain('no answer');
    expect((await second).count).toBe(1);
    expect(transactions).toBe(2);
  });

  it('is off unless the environment asks for firestore', () => {
    expect(sharedRateLimitStoreEnabled({})).toBe(false);
    expect(sharedRateLimitStoreEnabled({ RATE_LIMIT_SHARED_STORE: 'redis' })).toBe(false);
    expect(sharedRateLimitStoreEnabled({ RATE_LIMIT_SHARED_STORE: ' Firestore ' })).toBe(true);
  });

  it('record ids do not show the user or organization, and windows align to the clock', () => {
    const id = rateLimitDocId('ai-user', 'uid:abc123');
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(id).not.toContain('abc123');
    expect(rateLimitDocId('notify', 'uid:abc123')).not.toBe(id);
    expect(alignedWindowStart(125_000, 60_000)).toBe(120_000);
  });

  it('the AI per-user limit is one of the shared ones', async () => {
    const store = memoryStore();
    configureSharedRateLimitStore(store);
    const layer = (aiRoutes as unknown as { stack: { handle: Function & { name: string } }[] }).stack.find(
      (l) => l.handle.name === 'rateLimit',
    )!;
    await new Promise<void>((resolve) => layer.handle(mockReq('user-9'), {} as any, () => resolve()));
    expect(store.calls).toBe(1);
  });
});
