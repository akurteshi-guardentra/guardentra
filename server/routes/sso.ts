import { Router, type NextFunction, type Request, type Response } from 'express';
import { getAuth } from 'firebase-admin/auth';
import { createPersonRateLimiter } from '../middleware/personRateLimit.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import { ensureAdmin } from '../middleware/requireFirebaseAuth.ts';
import { ssoEnabled } from '../lib/sso/ssoPolicy.ts';
import { liveSsoIdentityPlatform, liveSsoStore, liveTxtLookup } from '../lib/sso/ssoStore.ts';
import {
  handleSsoComplete,
  handleSsoDiscover,
  handleSsoDomainCheck,
  handleSsoDomainSet,
  handleSsoProviderSave,
  handleSsoSettingsRead,
  handleSsoState,
  type SsoDeps,
} from '../lib/sso/ssoHandlers.ts';

export function liveSsoDeps(): SsoDeps {
  return {
    async verifyIdToken(token) {
      ensureAdmin();
      return getAuth().verifyIdToken(token);
    },
    store: liveSsoStore(),
    identity: liveSsoIdentityPlatform(),
    lookupTxt: liveTxtLookup,
    now: () => new Date(),
    env: process.env,
  };
}

/**
 * Single sign-on (issue 532, docs/SSO.md). While SSO_ENABLED is not "true"
 * every path answers 404, before any token is looked at or anything is read.
 */
export function createSsoRouter(
  deps: SsoDeps = liveSsoDeps(),
  enabled: () => boolean = () => ssoEnabled(deps.env),
): Router {
  const router = Router();
  router.use((_req: Request, res: Response, next: NextFunction) => {
    if (!enabled()) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    next();
  });

  // Asked from the sign-in page before anyone is signed in, so counted per network address.
  const discoverLimiter = createRateLimiter({ windowMs: 60_000, max: 20 });
  const readLimiter = createPersonRateLimiter({ windowMs: 60_000, max: 120, addressMax: 600 });
  const changeLimiter = createPersonRateLimiter({ windowMs: 60_000, max: 20, addressMax: 200 });
  // Each check is one DNS question to the outside.
  const domainCheckLimiter = createPersonRateLimiter({ windowMs: 60_000, max: 6, addressMax: 60 });

  router.post('/discover', discoverLimiter, (req, res) => handleSsoDiscover(req, res, deps));
  router.post('/complete', changeLimiter, (req, res) => handleSsoComplete(req, res, deps));
  router.get('/settings', readLimiter, (req, res) => handleSsoSettingsRead(req, res, deps));
  router.post('/settings/domain', changeLimiter, (req, res) => handleSsoDomainSet(req, res, deps));
  router.post('/settings/domain/check', domainCheckLimiter, (req, res) => handleSsoDomainCheck(req, res, deps));
  router.post('/settings/provider', changeLimiter, (req, res) => handleSsoProviderSave(req, res, deps));
  router.post('/settings/state', changeLimiter, (req, res) => handleSsoState(req, res, deps));
  return router;
}
