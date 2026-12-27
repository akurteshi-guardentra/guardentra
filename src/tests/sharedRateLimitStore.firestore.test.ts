// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { SHARED_RATE_LIMIT_TIMEOUT_MS } from '../../server/middleware/rateLimit';
import {
  RATE_LIMIT_COLLECTION,
  createFirestoreRateLimitStore,
  rateLimitDocId,
} from '../../server/lib/sharedRateLimitStore';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('shared rate limit counter, real Firestore transaction (local emulator only)', () => {
  let appA: App;
  let appB: App;
  let dbA: Firestore;
  let dbB: Firestore;
  beforeAll(() => {
    // Two admin apps stand in for two server processes.
    appA = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'rate-limit-a');
    appB = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'rate-limit-b');
    dbA = getFirestore(appA);
    dbB = getFirestore(appB);
  });
  afterAll(async () => {
    await dbA.terminate();
    await dbB.terminate();
    await deleteApp(appA);
    await deleteApp(appB);
  });

  const key = () => `uid:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const t0 = Date.UTC(2026, 11, 26, 12, 0, 5);

  it('counts simultaneous requests from two processes exactly once each', async () => {
    const a = createFirestoreRateLimitStore(() => dbA);
    const b = createFirestoreRateLimitStore(() => dbB);
    const k = key();
    const hits = await Promise.all(
      Array.from({ length: 12 }, (_, i) => (i % 2 ? b : a).hit('ai-user', k, 60_000, t0)),
    );
    expect(hits.map((h) => h.count).sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(new Set(hits.map((h) => h.resetAt))).toEqual(new Set([Date.UTC(2026, 11, 26, 12, 1, 0)]));
    // The emulator makes the second process wait seconds for the record lock.
  }, 30_000);

  it('a burst from one caller stays well inside the limiter timeout', async () => {
    const store = createFirestoreRateLimitStore(() => dbA);
    const k = key();
    await store.hit('notify', k, 60_000, t0); // connection set-up is not what is measured
    const started = Date.now();
    const hits = await Promise.all(Array.from({ length: 30 }, () => store.hit('notify', k, 60_000, t0)));
    expect(Date.now() - started).toBeLessThan(SHARED_RATE_LIMIT_TIMEOUT_MS);
    expect(hits.map((h) => h.count)).toEqual(Array.from({ length: 30 }, (_, i) => i + 2));
  });

  it('keeps requests of two windows apart when they queue together', async () => {
    const store = createFirestoreRateLimitStore(() => dbA);
    const k = key();
    const hits = await Promise.all(
      [t0, t0, t0 + 60_000, t0 + 60_000].map((now) => store.hit('notify', k, 60_000, now)),
    );
    expect(hits.map((h) => h.count)).toEqual([1, 2, 1, 2]);
  });

  it('a request that arrives late is counted in the window already open, not in place of it', async () => {
    const a = createFirestoreRateLimitStore(() => dbA);
    const b = createFirestoreRateLimitStore(() => dbB);
    const k = key();
    for (let i = 1; i <= 3; i++) expect((await b.hit('notify', k, 60_000, t0 + 60_000)).count).toBe(i);
    expect(await a.hit('notify', k, 60_000, t0)).toEqual({ count: 4, resetAt: Date.UTC(2026, 11, 26, 12, 2, 0) });
    expect((await b.hit('notify', k, 60_000, t0 + 60_000)).count).toBe(5);
  });

  it('starts again in the next window and keeps one record per key', async () => {
    const store = createFirestoreRateLimitStore(() => dbA);
    const k = key();
    expect((await store.hit('notify', k, 60_000, t0)).count).toBe(1);
    expect((await store.hit('notify', k, 60_000, t0 + 1_000)).count).toBe(2);
    expect((await store.hit('notify', k, 60_000, t0 + 60_000)).count).toBe(1);
    const snap = await dbA.collection(RATE_LIMIT_COLLECTION).doc(rateLimitDocId('notify', k)).get();
    const { expireAt, ...rest } = snap.data() as Record<string, any>;
    expect(rest).toEqual({
      bucket: 'notify',
      windowStart: Date.UTC(2026, 11, 26, 12, 1, 0),
      windowMs: 60_000,
      count: 1,
    });
    expect(expireAt.toMillis()).toBe(Date.UTC(2026, 11, 27, 12, 2, 0));
    expect(JSON.stringify(snap.data())).not.toContain(k);
  });

  it('keeps limits with different names apart', async () => {
    const store = createFirestoreRateLimitStore(() => dbA);
    const k = key();
    await store.hit('ai-user', k, 60_000, t0);
    expect((await store.hit('notify', k, 60_000, t0)).count).toBe(1);
  });
});
