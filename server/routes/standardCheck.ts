import { Router, type RequestHandler } from 'express';
import {
  handleStandardCheckGet,
  handleStandardCheckVerdict,
  type StandardCheckDeps,
} from '../lib/standardCheck.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import { requireClaimedInviteSeat } from '../middleware/requireClaimedInviteSeat.ts';
import { aiRateLimitKey, standardCheckDeps } from './ai.ts';

/**
 * The check against the workspace's own vendor standard, without a model call (#436 B11):
 * reading what is stored and recording a reviewer's verdict.
 *
 * Kept out of /api/ai on purpose. A standard has up to 30 requirements and each press is
 * one request, which would use up the 30-a-minute AI limit; and everything on that router
 * stays behind the AI limit and the AI journal without an exception. The AI draft is
 * POST /api/ai/standard-check. Mounted behind requireFirebaseAuth in server.ts.
 */
export function createStandardCheckRouter(deps: StandardCheckDeps, seatGuard: RequestHandler = requireClaimedInviteSeat) {
  const router = Router();
  // The review screen asks on every open. While the feature is off the answer is "nothing to
  // show" before the seat guard or the limit can fail, so nobody sees a warning about it.
  router.get('/', (_req, res, next) => {
    if (deps.enabled()) return next();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ check: null });
  });
  router.use(seatGuard);
  router.use(
    createRateLimiter({
      windowMs: 60_000,
      max: 120,
      errorMessage: 'Too many requests, please slow down.',
      keyFn: aiRateLimitKey,
    }),
  );
  router.get('/', (req, res) => handleStandardCheckGet(req, res, deps));
  router.post('/verdict', (req, res) => handleStandardCheckVerdict(req, res, deps));
  return router;
}

export default createStandardCheckRouter(standardCheckDeps);
