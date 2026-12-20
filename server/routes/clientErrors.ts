import express, { Router, type ErrorRequestHandler, type Request, type Response } from 'express';
import { createRateLimiter } from '../middleware/rateLimit';
import { buildClientErrorLogEntry, CLIENT_ERROR_MAX_BODY_BYTES } from '../lib/clientErrorReport';
import { buildReleaseIdentity } from '../lib/releaseIdentity';

/**
 * POST /api/client-errors: the browser tells the server that a page broke.
 *
 * Not behind sign-in on purpose: the sign-in page, the public pages and the
 * vendor portal must be able to report too. That makes it an open endpoint, so:
 * it is rate limited per address BEFORE the body is read, the body is capped at
 * 8 KB, there is a per-instance ceiling on lines written per minute, it writes
 * nothing to any database, and it only ever emits one scrubbed log line
 * (see clientErrorReport.ts). Mount it BEFORE the global JSON body parser.
 */

/** An IPv6 customer usually holds a whole /64: limit that, not one address. */
export function clientErrorRateKey(ip: string | undefined): string {
  const raw = (ip || 'unknown').toLowerCase();
  if (raw.includes(':') && !raw.startsWith('::ffff:')) {
    return `client-error:${raw.split(':').slice(0, 4).join(':')}`;
  }
  return `client-error:${raw}`;
}

/** At most this many log lines a minute from one server instance, whoever sends them. */
export const CLIENT_ERROR_LINES_PER_MINUTE = 120;

export function createLineBudget(perMinute = CLIENT_ERROR_LINES_PER_MINUTE, now: () => number = Date.now) {
  let windowStart = now();
  let used = 0;
  return function take(): boolean {
    const t = now();
    if (t - windowStart >= 60_000) {
      windowStart = t;
      used = 0;
    }
    if (used >= perMinute) return false;
    used += 1;
    return true;
  };
}

interface HandlerDeps {
  log: (line: string) => void;
  releaseVersion: string | null;
  takeLine: () => boolean;
}

export function handleClientErrorReport(
  req: Pick<Request, 'body' | 'headers'>,
  res: Pick<Response, 'status'> & { end: () => unknown },
  deps: HandlerDeps,
) {
  // The same empty answer whatever the body was: nothing for a prober to learn.
  res.status(204);
  try {
    if (JSON.stringify(req.body ?? null).length > CLIENT_ERROR_MAX_BODY_BYTES) return res.end();
    const entry = buildClientErrorLogEntry(req.body, {
      userAgent: req.headers['user-agent'],
      releaseVersion: deps.releaseVersion,
    });
    if (entry && deps.takeLine()) deps.log(JSON.stringify(entry));
  } catch {
    // A broken report must never become a server error.
  }
  return res.end();
}

export function createClientErrorRouter(options: {
  perMinutePerAddress?: number;
  linesPerMinute?: number;
  log?: (line: string) => void;
  env?: Record<string, string | undefined>;
} = {}) {
  const router = Router();
  // Read once: the release does not change while the process runs.
  const releaseVersion = buildReleaseIdentity(options.env ?? process.env).sourceSha;
  const deps: HandlerDeps = {
    log: options.log ?? ((line) => console.error(line)),
    releaseVersion,
    takeLine: createLineBudget(options.linesPerMinute),
  };

  // Keyed by address only, never by uid: reports must not be linked to an account.
  router.use(createRateLimiter({
    windowMs: 60_000,
    max: options.perMinutePerAddress ?? 10,
    keyFn: (req) => clientErrorRateKey(req.ip),
  }));
  router.use(express.json({ limit: CLIENT_ERROR_MAX_BODY_BYTES, type: 'application/json' }));
  router.post('/', (req, res) => {
    handleClientErrorReport(req, res, deps);
  });
  // Unparseable or oversized bodies: same empty answer, nothing logged.
  const swallow: ErrorRequestHandler = (_err, _req, res, _next) => {
    res.status(204).end();
  };
  router.use(swallow);
  return router;
}

export default createClientErrorRouter;
