import type { Request, Response } from 'express';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from './adminDb.ts';
import {
  HttpError,
  requireOrgAssessmentAccess,
  requireVerifiedToken,
  type EvidenceDeps,
} from './evidenceAccess.ts';
import { NotificationIntentError, resolvePublicAppUrl } from './notificationIntent.ts';
import { PORTAL_LINK_COLLECTION, buildPortalUrl, storedPortalLinkKey } from './portalLink.ts';
import { ensureAdmin, isProductionLike } from '../middleware/requireFirebaseAuth.ts';

export type PortalLinkIssueStore = {
  readKey(assessmentId: string): Promise<{ exists: boolean; key: string | null }>;
  recordIssue(assessmentId: string, entry: { uid: string; at: string }): Promise<void>;
};

export function livePortalLinkIssueStore(): PortalLinkIssueStore {
  return {
    async readKey(assessmentId) {
      ensureAdmin();
      const snap = await getAdminDb().collection(PORTAL_LINK_COLLECTION).doc(assessmentId).get();
      return { exists: snap.exists, key: snap.exists ? storedPortalLinkKey(snap.data()) : null };
    },
    async recordIssue(assessmentId, entry) {
      ensureAdmin();
      await getAdminDb()
        .collection(PORTAL_LINK_COLLECTION)
        .doc(assessmentId)
        .update({ issuedLog: FieldValue.arrayUnion(entry) });
    },
  };
}

/**
 * POST /api/org/portal-link: hands the vendor's private link to an
 * administrator of the requesting organization, for the case where the vendor
 * cannot find the email and asks for the link another way.
 *
 * Whoever holds the link can answer as the vendor, so this is administrator
 * only and every issue is recorded (who, when) on the server-only link record
 * before the link is returned. An ordinary member cannot obtain the link.
 * "Send reminder" emails the same link to the vendor's contact and needs no
 * call here.
 */
export async function handleOrgPortalLink(
  req: Request,
  res: Response,
  deps: Pick<EvidenceDeps, 'verifyIdToken' | 'getAssessment' | 'getUser'>,
  store: PortalLinkIssueStore = livePortalLinkIssueStore(),
  env: NodeJS.ProcessEnv = process.env,
  now: () => Date = () => new Date(),
): Promise<void> {
  try {
    const decoded = await requireVerifiedToken(req, deps);
    const assessmentId = String(req.body?.assessmentId || '').trim();
    if (!assessmentId || assessmentId.length > 128 || /[/.\s]/.test(assessmentId)) {
      res.status(400).json({ error: 'A valid assessmentId is required.' });
      return;
    }
    const assessment = await deps.getAssessment(assessmentId);
    if (!assessment) {
      res.status(404).json({ error: 'Assessment not found.' });
      return;
    }
    try {
      await requireOrgAssessmentAccess(decoded, assessment, deps.getUser, { adminOnly: true });
    } catch (err) {
      // Another organization's id answers like an id that does not exist.
      if (err instanceof HttpError && err.message === 'Cross-tenant access denied') {
        res.status(404).json({ error: 'Assessment not found.' });
        return;
      }
      throw err;
    }

    const productionLike = isProductionLike(env);
    const baseUrl = resolvePublicAppUrl(
      productionLike ? env.PUBLIC_APP_URL : env.PUBLIC_APP_URL || 'http://localhost:8080',
      productionLike,
    );
    const link = await store.readKey(assessmentId);
    const protectedAssessment = (assessment as { portalLinkProtected?: unknown }).portalLinkProtected === true;
    if ((link.exists && !link.key) || (!link.exists && protectedAssessment)) {
      throw new HttpError(409, 'The vendor link for this assessment is unavailable.');
    }
    if (link.exists) {
      // Record first: a link is never handed out without its record.
      await store.recordIssue(assessmentId, { uid: decoded.uid, at: now().toISOString() });
      console.info('[portal-link] issued to administrator', { assessmentId, uid: decoded.uid });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ url: buildPortalUrl(baseUrl, assessmentId, link.key), privateLink: link.exists });
  } catch (err) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof NotificationIntentError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('[portal-link] issue failed', err);
    res.status(500).json({ error: 'Could not issue the vendor link.' });
  }
}
