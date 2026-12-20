import { Router } from 'express';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import { handleOrgLogoServe } from '../lib/orgLogo.ts';

/** Public company-logo images (#359); see handleOrgLogoServe. */
const router = Router();
const limiter = createRateLimiter({ windowMs: 60_000, max: 120 });

router.get('/logo/:organizationId/:file', limiter, (req, res) => handleOrgLogoServe(req, res));

export default router;
