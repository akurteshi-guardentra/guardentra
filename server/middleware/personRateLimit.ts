import type { Request, RequestHandler } from 'express';
import { getAuth } from 'firebase-admin/auth';
import { createRateLimiter } from './rateLimit.ts';
import { ensureAdmin } from './requireFirebaseAuth.ts';

/** Verified caller per request, so two limits on one route check the token once. */
const callers = new WeakMap<Request, string>();

async function identifyCaller(req: Request): Promise<void> {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (token && !callers.has(req)) {
    try {
      ensureAdmin();
      const { uid } = await getAuth().verifyIdToken(token);
      if (uid) callers.set(req, `uid:${uid}`);
    } catch {
      // Not a valid session: counted by address below, refused by the handler.
    }
  }
}

/**
 * A limit for each signed-in person instead of for everyone behind one network
 * address, so colleagues in one office do not use up each other's requests.
 *
 * The person comes from a verified token only. A request without a valid one is
 * counted by address with the same `max`, so a made-up token buys nothing. The
 * wider `addressMax` runs first, before any token is checked, and still bounds
 * what one address can send in total.
 *
 * This decides only how requests are counted. Access stays with each handler,
 * which verifies the caller itself.
 */
export function createPersonRateLimiter(options: {
  windowMs: number;
  max: number;
  addressMax: number;
}): RequestHandler {
  const { windowMs, max, addressMax } = options;
  const byAddress = createRateLimiter({ windowMs, max: addressMax, keyFn: (req) => req.ip || 'unknown' });
  const byPerson = createRateLimiter({ windowMs, max, keyFn: (req) => callers.get(req) || '' });
  return (req, res, next) =>
    byAddress(req, res, () => {
      identifyCaller(req).then(() => byPerson(req, res, next)).catch(next);
    });
}
