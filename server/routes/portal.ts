import { needsRemediationReopen, reopenForRemediation } from '../lib/portalRemediation.ts';
import { markSentOnFirstOpen, needsFirstOpenSend } from '../lib/portalFirstOpen.ts';
import { Router } from 'express';
import { getAuth } from 'firebase-admin/auth';
import { ensureAdmin } from '../middleware/requireFirebaseAuth.ts';
import { createPersonRateLimiter } from '../middleware/personRateLimit.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import { getAdminDb } from '../lib/adminDb.ts';
import { readUploadsEnabled } from '../lib/uploadsSwitch.ts';
import { vendorAiFileNotice } from '../lib/aiFileReviewQuota.ts';
import { safeOrgLogoPath } from '../../src/lib/orgLogo.ts';
import {
  handleEvidenceDownload,
  handlePortalSubmit,
  handlePortalValidate,
  liveEvidenceDeps,
  authorizePortalAi,
  livePortalLinkVersion,
  HttpError,
} from '../lib/evidenceAccess.ts';
import { PORTAL_LINK_COLLECTION, portalLinkAllowsSession, storedPortalLinkVersion } from '../lib/portalLink.ts';
import { buildPortalAssessmentView, hasPrivateReviewerFields, portalAssessmentReadable } from '../lib/portalAssessmentView';
import { handlePreviousAnswers, vendorAnswerReuseEnabled } from '../lib/portalPreviousAnswers';

const router = Router();
const evidenceDeps = liveEvidenceDeps();

/**
 * Mints the scoped session a vendor portal link runs under.
 *
 * Why this exists (docs/KNOWN_ISSUES.md #17): the portal used to call
 * signInAnonymously(), producing a session with no notion of *which* assessment it
 * was for. The rules could therefore only ask "is this assessment open?", never
 * "is this assessment yours?" — so any vendor holding one valid portal link could
 * read and write the evidence of every other in-flight assessment, across all orgs.
 * That was confirmed live, not theoretical.
 *
 * The custom token carries a `portalAssessmentId` claim, and firestore.rules /
 * storage.rules compare it against the assessment id in the path. Possessing link A
 * now grants access to A and nothing else.
 *
 * Deliberately unauthenticated: this *is* the portal's front door, and the trust
 * model is unchanged — access still equals link possession, exactly as before and as
 * ARCHITECTURE_FOUNDATION.md documents. What changes is the blast radius of one link.
 * The endpoint only ever mints a token for an assessment that already exists and is
 * still open, so it grants nothing the caller couldn't already reach.
 */

// Tighter than the AI limiter: a real vendor needs a handful of these per visit
// (one per page load), never dozens. Keyed by IP since there's no uid yet.
const portalSessionLimiter = createRateLimiter({ windowMs: 60_000, max: 20 });

router.post('/session', portalSessionLimiter, async (req, res) => {
  const assessmentId = String(req.body?.assessmentId || '').trim();

  // Firestore ids are opaque, but reject anything that couldn't be one before
  // spending an admin read on it — also keeps path traversal out of the claim.
  if (!assessmentId || assessmentId.length > 128 || /[/.\s]/.test(assessmentId)) {
    res.status(400).json({ error: 'A valid assessmentId is required.' });
    return;
  }

  try {
    ensureAdmin();
    const snap = await getAdminDb().collection('assessments').doc(assessmentId).get();

    if (!snap.exists) {
      // Same response as a closed portal — don't confirm which assessment ids exist.
      res.status(404).json({ error: 'This assessment link is not available.' });
      return;
    }

    // An assessment with a private link opens only with its key. The answer
    // is the same as for an id that does not exist, so a member who knows the
    // id learns nothing by probing. Assessments created before private links
    // have no record and keep the id-only link already in the vendor's inbox.
    const linkSnap = await getAdminDb().collection(PORTAL_LINK_COLLECTION).doc(assessmentId).get();
    const linkGate = {
      exists: linkSnap.exists,
      record: linkSnap.data(),
      assessmentProtected: (snap.data() || {}).portalLinkProtected === true,
    };
    if (!portalLinkAllowsSession(linkGate, req.body?.key)) {
      res.status(404).json({ error: 'This assessment link is not available.' });
      return;
    }

    let data = snap.data() || {};
    if (needsRemediationReopen(data)) {
      try {
        data = (await reopenForRemediation(getAdminDb(), assessmentId)) || data;
      } catch (err) {
        // The vendor still gets in and can submit; only draft saving waits for the next visit.
        console.error('[portal] Could not move a returned assessment back to In Progress', err);
      }
    }
    if (needsFirstOpenSend(data)) {
      // Never emailed, link passed on by hand: without this the rules refuse every draft save.
      try {
        data = (await markSentOnFirstOpen(getAdminDb(), assessmentId)) || data;
      } catch (err) {
        // The vendor still gets in; the next opening tries again.
        console.error('[portal] Could not mark a hand-delivered assessment as sent', err);
      }
    }
    const status = String(data.status || '');
    const open = data.portalOpen === true;
    const submitted =
      status === 'Under Review' ||
      status === 'Completed' ||
      Boolean(data.completedAt);
    // Allow session for in-progress portals and for post-submit receipt views.
    if (!open && !submitted) {
      res.status(403).json({ error: 'This assessment is no longer available.' });
      return;
    }

    // Deterministic uid so a vendor returning to the same link keeps one identity
    // (autosave, evidence ownership) instead of accumulating orphaned anonymous users.
    // The link version rides on the token: after an administrator re-addresses
    // the link, firestore.rules refuses sessions that carry an earlier version.
    const linkVersion = storedPortalLinkVersion(linkSnap.data());
    const token = await getAuth().createCustomToken(`portal_${assessmentId}`, {
      portalAssessmentId: assessmentId,
      ...(linkVersion > 0 ? { portalLinkVersion: linkVersion } : {}),
    });

    // Branding for SaaS multi-tenant portal chrome (stamped on assessment; org fallback).
    let requesterOrgName = typeof data.requesterOrgName === 'string' ? data.requesterOrgName : '';
    // Only a logo this server stored for the requesting company is sent to the
    // vendor's browser; an outside link on an older record is dropped (#359).
    const requesterOrgId = data.organizationId ? String(data.organizationId) : null;
    let requesterLogoUrl = safeOrgLogoPath(data.requesterLogoUrl, requesterOrgId) || '';
    if ((!requesterOrgName || !requesterLogoUrl) && data.organizationId) {
      try {
        const orgSnap = await getAdminDb().collection('organizations').doc(String(data.organizationId)).get();
        if (orgSnap.exists) {
          const org = orgSnap.data() || {};
          if (!requesterOrgName && typeof org.name === 'string') requesterOrgName = org.name;
          if (!requesterLogoUrl) requesterLogoUrl = safeOrgLogoPath(org.logoUrl, requesterOrgId) || '';
        }
      } catch {
        /* branding is best-effort */
      }
    }

    const assessment = buildPortalAssessmentView(data);
    // No-upload launch: the portal learns the switch here instead of opening a
    // Firestore listener (#124 projected portal). Enforcement stays in the rules
    // and evidence routes; this only drives the UI. Fails closed.
    const uploadsEnabled = await readUploadsEnabled(getAdminDb());
    // Tells the vendor beside the upload button that the customer's AI review may read
    // the files (#437). Shown wherever this deployment can read files, whatever the
    // workspace has chosen so far; nothing is shown where it reads none.
    const aiFileReading = vendorAiFileNotice(uploadsEnabled);
    res.json({
      token,
      assessment,
      uploadsEnabled,
      aiFileReading,
      assessmentReadMode: hasPrivateReviewerFields(data) ? 'projected' : 'direct',
      branding: {
        requesterOrgName: requesterOrgName || 'Requesting organization',
        requesterLogoUrl: requesterLogoUrl || null,
        vendorName: typeof data.vendorName === 'string' ? data.vendorName : null,
        status,
        portalOpen: open,
        submitted,
        completedAt: assessment.completedAt || null,
        decisionOutcome: assessment.decisionOutcome || null,
      },
    });
  } catch (err) {
    // createCustomToken needs credentials that can sign JWTs — a service account key,
    // or ADC plus the "Service Account Token Creator" role. On Cloud Run / App Hosting
    // the default service account has this; a bare local dev shell without ADC does not.
    console.error('[portal] Failed to mint portal session token', err);
    res.status(500).json({ error: 'Could not start the portal session.' });
  }
});

// Counted for each questionnaire session (its token names one assessment), so vendors
// behind one network address do not use up each other's requests.
const evidenceLimiter = createPersonRateLimiter({ windowMs: 60_000, max: 30, addressMax: 300 });
// Scan refresh must not consume the allowance needed to submit or access evidence.
const assessmentViewLimiter = createPersonRateLimiter({ windowMs: 60_000, max: 30, addressMax: 300 });

// Historical records can still carry reviewer-only fields. Never send the raw
// Admin document: the same scoped identity and allowlist apply on every refresh.
router.post('/assessment-view', assessmentViewLimiter, async (req, res) => {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  let decoded;
  try {
    ensureAdmin();
    decoded = await getAuth().verifyIdToken(token);
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  const assessmentId = String(req.body?.assessmentId || '').trim();
  if (!assessmentId || assessmentId.length > 128 || /[/.\s]/.test(assessmentId)) {
    return res.status(400).json({ error: 'A valid assessmentId is required.' });
  }
  try {
    await authorizePortalAi(decoded, assessmentId, livePortalLinkVersion);
  } catch (err) {
    return res.status(err instanceof HttpError ? err.status : 403).json({ error: 'Portal assessment access denied.' });
  }
  try {
    const snap = await getAdminDb().collection('assessments').doc(assessmentId).get();
    if (!snap.exists) return res.status(404).json({ error: 'This assessment link is not available.' });
    const data = snap.data() || {};
    if (!portalAssessmentReadable(data)) {
      return res.status(403).json({ error: 'This assessment link is not available.' });
    }
    return res.json({ assessment: buildPortalAssessmentView(data) });
  } catch {
    return res.status(503).json({ error: 'Assessment temporarily unavailable.' });
  }
});

// Vendor answer reuse (slice 1): the vendor's own earlier answers to the same
// questions for the SAME requesting organization, as suggestions only. Same
// scoped identity as assessment-view. Off unless the server switch is on and
// the requesting organization opted in for this assessment; when off the
// answer is an empty result, so the portal needs no special case.
const previousAnswersLimiter = createPersonRateLimiter({ windowMs: 60_000, max: 10, addressMax: 300 });
router.post('/previous-answers', previousAnswersLimiter, (req, res) =>
  handlePreviousAnswers(req, res, {
    verifyIdToken: async (token) => {
      ensureAdmin();
      return getAuth().verifyIdToken(token);
    },
    authorize: (decoded, assessmentId) =>
      authorizePortalAi(decoded as Parameters<typeof authorizePortalAi>[0], assessmentId, livePortalLinkVersion),
    db: () => getAdminDb() as never,
    enabled: () => vendorAnswerReuseEnabled(),
  })
);

router.post('/submit', evidenceLimiter, (req, res) =>
  handlePortalSubmit(req, res, evidenceDeps)
);

router.post('/evidence-validate', evidenceLimiter, (req, res) =>
  handlePortalValidate(req, res, evidenceDeps)
);

router.get('/evidence-download', evidenceLimiter, (req, res) =>
  handleEvidenceDownload(req, res, evidenceDeps, 'portal')
);

export default router;
