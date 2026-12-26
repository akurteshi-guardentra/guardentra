import { createHash } from 'crypto';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import type { RateLimitHit, SharedRateLimitStore } from '../middleware/rateLimit';

/**
 * Server-only counters for limits that all server processes share (#436 B12).
 * No client rule matches this collection, so browsers can neither read nor
 * write it. One record per limit and key, overwritten when a new window
 * starts, so the collection grows with the number of users and organizations,
 * not with traffic.
 */
export const RATE_LIMIT_COLLECTION = 'rate_limits';
/** How long a record stays useful after its window ended. */
export const RATE_LIMIT_RECORD_KEEP_MS = 24 * 60 * 60 * 1000;

/** The key can hold a uid or an organization id; the record id shows neither. */
export function rateLimitDocId(bucket: string, key: string): string {
  return createHash('sha256').update(`${bucket}\n${key}`).digest('hex');
}

/**
 * Windows are aligned to the clock (not to the first request), so every
 * process computes the same window for the same moment.
 */
export function alignedWindowStart(now: number, windowMs: number): number {
  return Math.floor(now / windowMs) * windowMs;
}

export function createFirestoreRateLimitStore(db: () => Firestore): SharedRateLimitStore {
  return {
    async hit(bucket: string, key: string, windowMs: number, now: number): Promise<RateLimitHit> {
      const firestore = db();
      const ref = firestore.collection(RATE_LIMIT_COLLECTION).doc(rateLimitDocId(bucket, key));
      const windowStart = alignedWindowStart(now, windowMs);
      // Not read by this code. It lets a Firestore TTL policy on `expireAt` clear
      // records of callers who never return (adding that policy is an owner step).
      const expireAt = Timestamp.fromMillis(windowStart + windowMs + RATE_LIMIT_RECORD_KEEP_MS);
      const count = await firestore.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const data = snap.exists ? snap.data() : undefined;
        const sameWindow = data?.windowStart === windowStart && typeof data?.count === 'number';
        const next = sameWindow ? (data.count as number) + 1 : 1;
        tx.set(ref, { bucket, windowStart, windowMs, count: next, expireAt });
        return next;
      });
      return { count, resetAt: windowStart + windowMs };
    },
  };
}

/** `RATE_LIMIT_SHARED_STORE=firestore` switches the shared counters on. Anything else: off. */
export function sharedRateLimitStoreEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.RATE_LIMIT_SHARED_STORE || '').trim().toLowerCase() === 'firestore';
}
