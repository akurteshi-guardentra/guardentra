import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import {
  handleOrgLogoRemove,
  handleOrgLogoUpload,
  orgLogoAuth,
  type OrgLogoDeps,
} from '../lib/orgLogo.ts';
import { ORG_LOGO_MAX_UPLOAD_BYTES } from '../../src/lib/orgLogo.ts';

/**
 * Company logo upload and removal (#359), mounted at /api/org/logo.
 *
 * Order matters: the address-keyed limiter, then the caller check, and only then
 * is the body read. So a request from anyone but a company admin is answered
 * without the server buffering its upload. The body must be a raw PNG; anything
 * else never reaches the handler as a Buffer and is refused there.
 */
export function createOrgLogoRouter(deps: OrgLogoDeps = {}, limits: { perMinute?: number } = {}) {
  const router = Router();
  const limiter = createRateLimiter({ windowMs: 60_000, max: limits.perMinute ?? 20 });
  const auth = orgLogoAuth(deps);
  const body = express.raw({ type: 'image/png', limit: ORG_LOGO_MAX_UPLOAD_BYTES });
  // An over-limit body is refused by the parser; answer in JSON like the handler does.
  const bodyError = (err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if ((err as { type?: string } | null)?.type === 'entity.too.large') {
      res.status(413).json({ error: 'The logo image is too large.', code: 'file_too_large' });
      return;
    }
    next(err);
  };

  router.post('/', limiter, auth, body, bodyError, (req: Request, res: Response) =>
    handleOrgLogoUpload(req, res, deps),
  );
  router.delete('/', limiter, auth, (req: Request, res: Response) =>
    handleOrgLogoRemove(req, res, deps),
  );
  return router;
}
