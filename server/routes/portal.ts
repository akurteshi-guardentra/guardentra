import { Router } from 'express';
import { getAuth } from 'firebase-admin/auth';
import { ensureAdmin } from '../middleware/requireFirebaseAuth.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import { getAdminDb } from '../lib/adminDb.ts';
import { readUploadsEnabled } from '../lib/uploadsSwitch.ts';
import { safeOrgLogoPath } from '../../src/lib/orgLogo.ts';
import {
  handleEvidenceDownload,
  handlePortalSubmit,
  handlePortalValidate,
  liveEvidenceDeps,
  authorizePortalAi,
  HttpError,
} from '../lib/evidenceAccess.ts';
import { buildPortalAssessmentView, hasPrivateReviewerFields, portalAssessmentReadable } from '../lib/portalAssessmentView';
import { buildPreviousAnswerSuggestions, vendorAnswerReuseEnabled } from '../lib/portalPreviousAnswers';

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

    const data = snap.data() || {};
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
    const token = await getAuth().createCustomToken(`portal_${assessmentId}`, {
      portalAssessmentId: assessmentId,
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
    res.json({
      token,
      assessment,
      uploadsEnabled,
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

const evidenceLimiter = createRateLimiter({ windowMs: 60_000, max: 30 });
// Scan refresh must not consume the allowance needed to submit or access evidence.
const assessmentViewLimiter = createRateLimiter({ windowMs: 60_000, max: 30 });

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
    await authorizePortalAi(decoded, assessmentId);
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
const previousAnswersLimiter = createRateLimiter({ windowMs: 60_000, max: 10 });
const EMPTY_PREVIOUS_ANSWERS = { sourceSubmittedAt: null, suggestions: {} };
router.post('/previous-answers', previousAnswersLimiter, async (req, res) => {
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
    await authorizePortalAi(decoded, assessmentId);
  } catch (err) {
    return res.status(err instanceof HttpError ? err.status : 403).json({ error: 'Portal assessment access denied.' });
  }
  res.setHeader('Cache-Control', 'no-store');
  const enabled = vendorAnswerReuseEnabled();
  if (!enabled) return res.json(EMPTY_PREVIOUS_ANSWERS);
  try {
    const db = getAdminDb();
    const snap = await db.collection('assessments').doc(assessmentId).get();
    if (!snap.exists) return res.status(404).json({ error: 'This assessment link is not available.' });
    const data = snap.data() || {};
    // Cheap exits before the second read; the builder re-checks all of them.
    if (data.allowAnswerReuse !== true || data.portalOpen !== true ||
      typeof data.organizationId !== 'string' || typeof data.vendorId !== 'string') {
      return res.json(EMPTY_PREVIOUS_ANSWERS);
    }
    const earlier = await db.collection('assessments')
      .where('organizationId', '==', data.organizationId)
      .where('vendorId', '==', data.vendorId)
      .limit(25)
      .get();
    return res.json(buildPreviousAnswerSuggestions({
      current: { id: assessmentId, data },
      earlier: earlier.docs.map((doc) => ({ id: doc.id, data: doc.data() || {} })),
      enabled,
    }));
  } catch {
    return res.status(503).json({ error: 'Previous answers are temporarily unavailable.' });
  }
});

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
