import type { NextFunction, Request, Response } from 'express';

interface RateLimitOptions {
  windowMs: number;
  max: number;
  /** Optional custom key — use for per-tenant AI limits (org id). */
  keyFn?: (req: Request) => string;
  errorMessage?: string;
  /**
   * Name of a limit that every server process must count together (#436 B12).
   * Set it only on limiters keyed by a verified user or organization: the
   * shared store keeps one small record per key. When no shared store is
   * configured, or the store fails, the limiter counts in this process only,
   * exactly as a limiter without a name does.
   */
  shared?: string;
}

/** One counted request. `count` includes this request. */
export interface RateLimitHit {
  count: number;
  resetAt: number;
}

/** A counter that all server processes see. */
export interface SharedRateLimitStore {
  hit(bucket: string, key: string, windowMs: number, now: number): Promise<RateLimitHit>;
}

/** A slow store must not hold a request up; past this the local count decides. */
export const SHARED_RATE_LIMIT_TIMEOUT_MS = 1_500;
/**
 * After an error the store is left alone for this long, for every caller. After a
 * timeout only for the caller it happened to, so that one busy caller cannot
 * switch the shared count off for the others.
 */
export const SHARED_RATE_LIMIT_PAUSE_MS = 30_000;

let sharedStore: SharedRateLimitStore | null = null;
let lastStoreWarningAt = 0;
let storePausedUntil = 0;

/** Called once at start-up. `null` (the default) keeps every limiter per process. */
export function configureSharedRateLimitStore(store: SharedRateLimitStore | null) {
  sharedStore = store;
  storePausedUntil = 0;
}

class StoreTimeout extends Error {}

function warnStoreFailure(bucket: string, err: unknown) {
  const now = Date.now();
  if (now - lastStoreWarningAt < 60_000) return;
  lastStoreWarningAt = now;
  const reason = err instanceof Error ? err.message : String(err);
  console.warn(`[rate-limit] shared store unavailable for "${bucket}", counting in this process: ${reason}`);
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new StoreTimeout(`no answer within ${ms} ms`)), ms);
    timer.unref?.();
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Minimal fixed-window rate limiter — no new dependency required.
 * Keyed by keyFn, else verified Firebase uid, else IP.
 *
 * State is per process unless the limiter has a `shared` name and a shared
 * store is configured. A shared limiter still counts locally on every request,
 * so when the store fails or is slow the request is judged by the local count
 * instead of being let through unchecked or refused wrongly.
 */
export function createRateLimiter({ windowMs, max, keyFn, errorMessage, shared }: RateLimitOptions) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  const pausedKeys = new Map<string, number>();

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) {
      if (now > entry.resetAt) hits.delete(key);
    }
    for (const [key, until] of pausedKeys) {
      if (now >= until) pausedKeys.delete(key);
    }
  }, windowMs);
  cleanup.unref?.();

  function hitLocal(key: string, now: number): RateLimitHit {
    const entry = hits.get(key);
    if (!entry || now > entry.resetAt) {
      const fresh = { count: 1, resetAt: now + windowMs };
      hits.set(key, fresh);
      return { ...fresh };
    }
    entry.count += 1;
    // A copy: requests that arrive while this one waits for the shared store
    // raise the entry, and must not change what this request is judged by.
    return { ...entry };
  }

  function decide(hit: RateLimitHit, now: number, res: Response, next: NextFunction) {
    if (hit.count > max) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((hit.resetAt - now) / 1000))));
      res.status(429).json({
        error: errorMessage || 'Too many requests, please slow down.',
      });
      return;
    }
    next();
  }

  return function rateLimit(req: Request, res: Response, next: NextFunction) {
    const identity = (keyFn && keyFn(req)) || (req as Request & { user?: { uid?: string } }).user?.uid || '';
    const key = identity || req.ip || 'unknown';
    const now = Date.now();
    const local = hitLocal(key, now);
    const store = shared ? sharedStore : null;

    // Per process when: no shared name or store; the caller is only known by IP
    // address (the store keeps one record per key, and addresses are unbounded);
    // this process already knows the caller is over the limit; or the store
    // failed a moment ago.
    const pausedUntil = Math.max(storePausedUntil, pausedKeys.get(key) ?? 0);
    if (!store || !shared || !identity || local.count > max || now < pausedUntil) {
      decide(local, now, res, next);
      return;
    }

    withTimeout(
      Promise.resolve().then(() => store.hit(shared, key, windowMs, now)),
      SHARED_RATE_LIMIT_TIMEOUT_MS,
    )
      .then(
        (hit) => decide(hit, Date.now(), res, next),
        (err) => {
          const until = Date.now() + SHARED_RATE_LIMIT_PAUSE_MS;
          if (err instanceof StoreTimeout) pausedKeys.set(key, until);
          else storePausedUntil = until;
          warnStoreFailure(shared, err);
          decide(local, now, res, next);
        },
      )
      .catch(next);
  };
}
