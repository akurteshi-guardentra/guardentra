import { Router, type Request, type Response } from 'express';
import { createRateLimiter } from '../middleware/rateLimit';
import { buildClientErrorLogEntry, CLIENT_ERROR_MAX_BODY_BYTES } from '../lib/clientErrorReport';
import { buildReleaseIdentity } from '../lib/releaseIdentity';

/**
 * POST /api/client-errors: the browser tells the server that a page broke.
 *
 * Not behind sign-in on purpose: the sign-in page, the public pages and the
 * vendor portal must be able to report too. That makes it an open endpoint, so
 * it is rate limited per address, size capped, writes nothing to any database
 * and only ever emits one scrubbed log line (see clientErrorReport.ts).
 */
const router = Router();

// Keyed by IP only (never by uid: an attacker could rotate accounts, and a
// signed-in user's reports must not be linked to them).
router.use(createRateLimiter({ windowMs: 60_000, max: 10, keyFn: (req) => `client-error:${req.ip || 'unknown'}` }));

export function handleClientErrorReport(
  req: Pick<Request, 'body' | 'headers'>,
  res: Pick<Response, 'status'> & { end: () => unknown },
  log: (line: string) => void = (line) => console.error(line),
  env: Record<string, string | undefined> = process.env,
) {
  // Always the same empty answer: the endpoint gives a prober nothing to learn.
  res.status(204);
  try {
    const declared = Number(req.headers['content-length'] || 0);
    if (Number.isFinite(declared) && declared > CLIENT_ERROR_MAX_BODY_BYTES) return res.end();
    if (JSON.stringify(req.body ?? null).length > CLIENT_ERROR_MAX_BODY_BYTES) return res.end();
    const release = buildReleaseIdentity(env) as { sourceSha?: unknown } | null | undefined;
    const entry = buildClientErrorLogEntry(req.body, {
      userAgent: req.headers['user-agent'],
      releaseVersion: release?.sourceSha,
    });
    if (entry) log(JSON.stringify(entry));
  } catch {
    // A broken report must never become a server error.
  }
  return res.end();
}

router.post('/', (req, res) => {
  handleClientErrorReport(req, res);
});

export default router;
