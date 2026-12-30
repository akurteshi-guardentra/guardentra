import { Router } from 'express';
import { createPersonRateLimiter } from '../middleware/personRateLimit.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import {
  handleArchiveEmptyAssessment,
  handleEvidenceDownload,
  handleOrgAttachmentDownload,
  handleOrgDecision,
  liveEvidenceDeps,
} from '../lib/evidenceAccess.ts';
import { handleAssessmentCreate } from '../lib/assessmentCreate.ts';
import { handleAssessmentDueDate } from '../lib/assessmentDueDate.ts';
import {
  handleOrgVendorArchive,
  handleOrgVendorCreate,
  liveVendorMutationDeps,
} from '../lib/vendorMutation.ts';
import { handleOrgVendorContact, liveVendorContactDeps } from '../lib/vendorContact.ts';
import { handleOrgVendorTriage } from '../lib/vendorTriageMutation.ts';
import { handleOrgVendorImpact } from '../lib/vendorImpact.ts';
import { handleOrgPortalLink, handleOrgPortalLinkRecipient } from '../lib/portalLinkIssue.ts';
import { handleOrgMemberRemove, handleOrgMemberRole } from '../lib/orgMembers.ts';
import { handleOrgMemberInvite, handleOrgMemberInviteRevoke } from '../lib/orgInvites.ts';
import { handleAiFileReadingRead, handleOrgSettings, handleWeeklySummaryRead } from '../lib/orgSettings.ts';
import { handleVendorStandardRead, handleVendorStandardSave } from '../lib/vendorStandard.ts';
import { handleApprovalRead, handleReviewWorkflowRead, handleReviewWorkflowSave } from '../lib/reviewWorkflow.ts';
import { handleCustomQuestionnairesRead, handleCustomQuestionnairesSave } from '../lib/customQuestionnaires.ts';
import {
  handleVendorSignalsCheck,
  handleVendorSignalsDetail,
  handleVendorSignalsList,
  handleVendorSignalsWebsite,
} from '../lib/vendorSignals/routes.ts';
import { createOrgLogoRouter } from './orgLogo.ts';

const router = Router();
const deps = liveEvidenceDeps();
const vendorDeps = liveVendorMutationDeps();
const vendorContactDeps = liveVendorContactDeps();
/** 30 a minute for each signed-in person; 600 a minute for one network address in total. */
const limiter = createPersonRateLimiter({ windowMs: 60_000, max: 30, addressMax: 600 });
/**
 * What the Settings page reads each time it opens. Counted apart from the changes
 * above: on one shared count, opening Settings a few times used up the requests needed
 * for saving, and a refused read made its card disappear.
 */
const settingsReadLimiter = createPersonRateLimiter({ windowMs: 60_000, max: 120, addressMax: 600 });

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

router.post('/vendor-contact', limiter, (req, res) => handleOrgVendorContact(req, res, vendorContactDeps));
router.post('/vendor-triage', limiter, (req, res) => handleOrgVendorTriage(req, res));
router.post('/vendor-impact', limiter, (req, res) => handleOrgVendorImpact(req, res));

router.post('/assessment-create', limiter, (req, res) => handleAssessmentCreate(req, res));
router.post('/assessment-due-date', limiter, (req, res) => handleAssessmentDueDate(req, res));
router.post('/assessment-decision', limiter, (req, res) => handleOrgDecision(req, res, deps));

router.post('/portal-link', limiter, (req, res) => handleOrgPortalLink(req, res, deps));
router.post('/portal-link-recipient', limiter, (req, res) => handleOrgPortalLinkRecipient(req, res, deps));

router.post('/member-role', limiter, (req, res) => handleOrgMemberRole(req, res, deps));
router.post('/member-remove', limiter, (req, res) => handleOrgMemberRemove(req, res, deps));
router.post('/member-invite', limiter, (req, res) => handleOrgMemberInvite(req, res, deps));
router.post('/member-invite-revoke', limiter, (req, res) => handleOrgMemberInviteRevoke(req, res, deps));
router.post('/settings', limiter, (req, res) => handleOrgSettings(req, res, deps));
router.get('/settings/ai-file-reading', settingsReadLimiter, (req, res) => handleAiFileReadingRead(req, res, deps));
router.get('/settings/weekly-summary', settingsReadLimiter, (req, res) => handleWeeklySummaryRead(req, res, deps));
// The workspace's own vendor standard (#436 B11). Off unless VENDOR_STANDARD_ENABLED is set.
router.get('/standard', settingsReadLimiter, (req, res) => handleVendorStandardRead(req, res, deps));
router.post('/standard', limiter, (req, res) => handleVendorStandardSave(req, res, deps));
// The workspace's own review workflow (#530). Off unless REVIEW_WORKFLOW_ENABLED is set.
// The assessment list and the review screen read it on every open: reads use the Settings read limit, not the limit for changes.
router.get('/review-workflow', settingsReadLimiter, (req, res) => handleReviewWorkflowRead(req, res, deps));
router.get('/review-workflow/approval', settingsReadLimiter, (req, res) => handleApprovalRead(req, res, deps));
router.post('/review-workflow', limiter, (req, res) => handleReviewWorkflowSave(req, res, deps));
// The workspace's own questionnaires (#528). Off unless CUSTOM_QUESTIONNAIRES_ENABLED is set.
router.get('/questionnaires', settingsReadLimiter, (req, res) => handleCustomQuestionnairesRead(req, res, deps));
router.post('/questionnaires', limiter, (req, res) => handleCustomQuestionnairesSave(req, res, deps));

router.post('/archive-empty-assessment', limiter, (req, res) =>
  handleArchiveEmptyAssessment(req, res, deps)
);

// Outside checks between reviews (#472). Off unless VENDOR_SIGNALS_ENABLED is true.
// "Check now" makes outbound requests, so it has its own, tighter limit.
// The list is asked for on every visit to the vendor list, so reading has a
// limit of its own: it must never use up the limit the actions above share.
const signalsReadLimiter = createPersonRateLimiter({ windowMs: 60_000, max: 60, addressMax: 600 });
const signalsWriteLimiter = createRateLimiter({ windowMs: 60_000, max: 20 });
const checkNowLimiter = createRateLimiter({ windowMs: 60_000, max: 6 });
router.get('/vendor-signals', signalsReadLimiter, (req, res) => handleVendorSignalsList(req, res, vendorContactDeps));
router.get('/vendor-signals/vendor', signalsReadLimiter, (req, res) => handleVendorSignalsDetail(req, res, vendorContactDeps));
router.post('/vendor-signals/website', signalsWriteLimiter, (req, res) => handleVendorSignalsWebsite(req, res, vendorContactDeps));
router.post('/vendor-signals/check', checkNowLimiter, (req, res) => handleVendorSignalsCheck(req, res, vendorContactDeps));

// Company logo upload and removal (#359).
router.use('/logo', createOrgLogoRouter());

export default router;
