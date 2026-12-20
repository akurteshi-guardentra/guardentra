import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import {
  handleArchiveEmptyAssessment,
  handleEvidenceDownload,
  handleOrgAttachmentDownload,
  handleOrgDecision,
  liveEvidenceDeps,
} from '../lib/evidenceAccess.ts';
import { handleAssessmentCreate } from '../lib/assessmentCreate.ts';
import {
  handleOrgVendorArchive,
  handleOrgVendorCreate,
  liveVendorMutationDeps,
} from '../lib/vendorMutation.ts';
import { handleOrgVendorTriage } from '../lib/vendorTriageMutation.ts';
import { handleOrgLogoRemove, handleOrgLogoUpload } from '../lib/orgLogo.ts';
import { ORG_LOGO_ACCEPTED_TYPES, ORG_LOGO_MAX_UPLOAD_BYTES } from '../../src/lib/orgLogo.ts';

const router = Router();
const deps = liveEvidenceDeps();
const vendorDeps = liveVendorMutationDeps();
const limiter = createRateLimiter({ windowMs: 60_000, max: 30 });

router.get('/evidence-download', limiter, (req, res) =>
  handleEvidenceDownload(req, res, deps, 'org')
);

router.get('/attachment-download', limiter, (req, res) =>
  handleOrgAttachmentDownload(req, res, deps)
);

router.post('/vendor-create', limiter, (req, res) =>
  handleOrgVendorCreate(req, res, vendorDeps)
);

router.post('/vendor-archive', limiter, (req, res) =>
  handleOrgVendorArchive(req, res, vendorDeps)
);

router.post('/vendor-triage', limiter, (req, res) => handleOrgVendorTriage(req, res));

router.post('/assessment-create', limiter, (req, res) => handleAssessmentCreate(req, res));
router.post('/assessment-decision', limiter, (req, res) => handleOrgDecision(req, res, deps));

router.post('/archive-empty-assessment', limiter, (req, res) =>
  handleArchiveEmptyAssessment(req, res, deps)
);

// Company logo (#359). The body is the raw image; anything else, or anything over
// the limit, never reaches the handler as a Buffer and is refused there or here.
const logoLimiter = createRateLimiter({ windowMs: 60_000, max: 10 });
const logoBody = express.raw({
  type: [...ORG_LOGO_ACCEPTED_TYPES],
  limit: ORG_LOGO_MAX_UPLOAD_BYTES,
});
// An over-limit body is refused by the parser; answer in JSON like the handler does.
function logoBodyError(err: unknown, _req: Request, res: Response, next: NextFunction) {
  if ((err as { type?: string } | null)?.type === 'entity.too.large') {
    res.status(413).json({ error: 'The logo file must be 1 MB or smaller.', code: 'file_too_large' });
    return;
  }
  next(err);
}
router.post('/logo', logoLimiter, logoBody, logoBodyError, (req: Request, res: Response) =>
  handleOrgLogoUpload(req, res),
);
router.delete('/logo', logoLimiter, (req, res) => handleOrgLogoRemove(req, res));

export default router;
