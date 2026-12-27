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
/**
 * A transaction without an answer for this long is given up, so later requests
 * of that caller are not stuck behind it. Longer than a contended transaction
 * needs, shorter than the limiter's pause after a timeout.
 */
export const RATE_LIMIT_TRANSACTION_DEADLINE_MS = 20_000;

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

interface WaitingHit {
  windowStart: number;
  resolve: (hit: RateLimitHit) => void;
  reject: (err: unknown) => void;
}

export function createFirestoreRateLimitStore(db: () => Firestore): SharedRateLimitStore {
  /**
   * Requests waiting per record. One process runs at most one transaction per
   * record at a time and counts everything that queued up meanwhile in the next
   * one. Without this, simultaneous requests of one caller fight over the same
   * record and Firestore retries push all of them past the limiter's timeout.
   */
  const waiting = new Map<string, WaitingHit[]>();

  /** Adds `amount` to the record. Returns the count before it and the window it was counted in. */
  async function add(id: string, bucket: string, windowMs: number, ownWindow: number, amount: number) {
    const firestore = db();
    const ref = firestore.collection(RATE_LIMIT_COLLECTION).doc(id);
    return firestore.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists ? snap.data() : undefined;
      const stored = typeof data?.windowStart === 'number' ? data.windowStart : null;
      // A request can arrive here after another process has opened the next
      // window (queueing, clock difference). It is counted in that window.
      const windowStart = stored === ownWindow + windowMs ? stored : ownWindow;
      const before = stored === windowStart && typeof data?.count === 'number' ? data.count : 0;
      // Not read by this code. It lets a Firestore TTL policy on `expireAt` clear
      // records of callers who never return (adding that policy is an owner step).
      const expireAt = Timestamp.fromMillis(windowStart + windowMs + RATE_LIMIT_RECORD_KEEP_MS);
      tx.set(ref, { bucket, windowStart, windowMs, count: before + amount, expireAt });
      return { before, windowStart };
    });
  }

  function withDeadline<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`no answer within ${RATE_LIMIT_TRANSACTION_DEADLINE_MS} ms`)),
        RATE_LIMIT_TRANSACTION_DEADLINE_MS,
      );
      timer.unref?.();
    });
    return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
  }

  async function drain(id: string, bucket: string, windowMs: number, queue: WaitingHit[]) {
    while (queue.length > 0) {
      const { windowStart } = queue[0];
      const next = queue.findIndex((hit) => hit.windowStart !== windowStart);
      const batch = queue.splice(0, next === -1 ? queue.length : next);
      try {
        const counted = await withDeadline(add(id, bucket, windowMs, windowStart, batch.length));
        batch.forEach((hit, i) =>
          hit.resolve({ count: counted.before + i + 1, resetAt: counted.windowStart + windowMs }),
        );
      } catch (err) {
        batch.forEach((hit) => hit.reject(err));
      }
    }
    waiting.delete(id);
  }

  return {
    hit(bucket: string, key: string, windowMs: number, now: number): Promise<RateLimitHit> {
      const id = rateLimitDocId(bucket, key);
      const windowStart = alignedWindowStart(now, windowMs);
      return new Promise((resolve, reject) => {
        const entry = { windowStart, resolve, reject };
        const queue = waiting.get(id);
        if (queue) {
          queue.push(entry);
          return;
        }
        const fresh = [entry];
        waiting.set(id, fresh);
        void drain(id, bucket, windowMs, fresh);
      });
    },
  };
}

/** `RATE_LIMIT_SHARED_STORE=firestore` switches the shared counters on. Anything else: off. */
export function sharedRateLimitStoreEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.RATE_LIMIT_SHARED_STORE || '').trim().toLowerCase() === 'firestore';
}
