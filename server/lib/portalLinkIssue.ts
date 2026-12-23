import type { Request, Response } from 'express';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { getAdminDb } from './adminDb.ts';
import {
  HttpError,
  requireOrgAssessmentAccess,
  requireVerifiedToken,
  type EvidenceDeps,
} from './evidenceAccess.ts';
import { NotificationIntentError, resolvePublicAppUrl } from './notificationIntent.ts';
import {
  PORTAL_LINK_COLLECTION,
  buildPortalUrl,
  newPortalLinkKey,
  normalizePortalRecipient,
  storedPortalLinkKey,
  storedPortalLinkRecipient,
  storedPortalLinkVersion,
} from './portalLink.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from './audit/materialIntent.ts';
import { ensureAdmin, isProductionLike } from '../middleware/requireFirebaseAuth.ts';

export type PortalLinkIssueEntry = {
  uid: string;
  at: string;
  organizationId: string;
  vendorId: string | null;
};

export type PortalLinkIssueStore = {
  readKey(assessmentId: string): Promise<{ exists: boolean; key: string | null }>;
  recordIssue(assessmentId: string, entry: PortalLinkIssueEntry): Promise<void>;
};

/**
 * Records that an administrator took the vendor's private link: the entry on
 * the server-only link record and the durable `assessment.link_issued` audit
 * intent commit together or not at all. The link is the vendor's key, so the
 * audit entry names who took it and when, never the link or its key.
 */
export async function recordPortalLinkIssue(
  db: Firestore,
  assessmentId: string,
  entry: PortalLinkIssueEntry,
): Promise<void> {
  const organizationId = entry.organizationId.trim();
  if (!organizationId) throw new HttpError(500, 'Assessment organization is required for durable audit');
  const ref = db.collection(PORTAL_LINK_COLLECTION).doc(assessmentId);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpError(409, 'The vendor link for this assessment is unavailable.');
    // A link record of another organization is never logged against this one.
    const recordOrganizationId = (snap.data() as { organizationId?: unknown } | undefined)?.organizationId;
    if (recordOrganizationId !== organizationId) {
      throw new HttpError(409, 'The vendor link for this assessment is unavailable.');
    }
    const prepared = await prepareMaterialAuditIntent(tx, db, {
      // Every issue is its own entry; the same administrator can take it twice.
      eventId: materialAuditEventId([organizationId, 'assessment.link_issued', assessmentId, entry.uid, entry.at]),
      tenantId: organizationId,
      eventType: 'assessment.link_issued',
      actorId: entry.uid,
      actorType: 'user',
      objectType: 'assessment',
      objectId: assessmentId,
      createdAt: entry.at,
      payload: {
        vendorId: entry.vendorId,
        linkVersion: storedPortalLinkVersion(snap.data()),
        channel: 'administrator_copy',
      },
    });
    tx.update(ref, { issuedLog: FieldValue.arrayUnion({ uid: entry.uid, at: entry.at }) });
    commitPreparedMaterialAuditIntent(tx, prepared);
  });
}

export function livePortalLinkIssueStore(): PortalLinkIssueStore {
  return {
    async readKey(assessmentId) {
      ensureAdmin();
      const snap = await getAdminDb().collection(PORTAL_LINK_COLLECTION).doc(assessmentId).get();
      return { exists: snap.exists, key: snap.exists ? storedPortalLinkKey(snap.data()) : null };
    },
    async recordIssue(assessmentId, entry) {
      ensureAdmin();
      await recordPortalLinkIssue(getAdminDb(), assessmentId, entry);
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
    if (!(await adminOfAssessmentOrNotFound(decoded, assessment, deps, res))) return;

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
      const vendorId = (assessment as { vendorId?: unknown }).vendorId;
      await store.recordIssue(assessmentId, {
        uid: decoded.uid,
        at: now().toISOString(),
        organizationId: String((assessment as { organizationId?: unknown }).organizationId || ''),
        vendorId: typeof vendorId === 'string' && vendorId ? vendorId : null,
      });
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

/**
 * Administrator check shared by the link routes. Anyone outside the
 * assessment's organization gets the same 404 as for an id that does not
 * exist, so the routes do not reveal which ids are real.
 */
async function adminOfAssessmentOrNotFound(
  decoded: Awaited<ReturnType<typeof requireVerifiedToken>>,
  assessment: Record<string, unknown>,
  deps: Pick<EvidenceDeps, 'getUser'>,
  res: Response,
): Promise<boolean> {
  try {
    await requireOrgAssessmentAccess(decoded, assessment, deps.getUser, { adminOnly: true });
    return true;
  } catch (err) {
    if (
      err instanceof HttpError &&
      (err.message === 'Cross-tenant access denied' ||
        err.message === 'Organization membership required' ||
        err.message === 'Portal sessions cannot use organization evidence routes')
    ) {
      res.status(404).json({ error: 'Assessment not found.' });
      return false;
    }
    throw err;
  }
}

export type PortalLinkReaddressResult =
  | { outcome: 'changed'; previousRecipientEmail: string | null }
  | { outcome: 'unchanged' }
  | { outcome: 'contact_differs' }
  | { outcome: 'no_private_link' }
  | { outcome: 'closed' };

export type PortalLinkReaddressStore = {
  readdress(input: {
    assessmentId: string;
    organizationId: string;
    recipientEmail: string;
    uid: string;
    at: string;
  }): Promise<PortalLinkReaddressResult>;
};

/** Pure decision for one re-address attempt; the store applies it in a transaction. */
export function decidePortalLinkReaddress(input: {
  assessment: Record<string, unknown> | null;
  organizationId: string;
  linkRecord: unknown;
  vendorContactEmail: unknown;
  requestedRecipient: string;
}): PortalLinkReaddressResult['outcome'] {
  const a = input.assessment;
  if (!a || String(a.organizationId || '') !== input.organizationId) return 'no_private_link';
  if (!storedPortalLinkKey(input.linkRecord)) return 'no_private_link';
  const status = String(a.status || '').toLowerCase();
  if (status === 'completed' || status === 'under review') return 'closed';
  const current = normalizePortalRecipient(input.vendorContactEmail);
  if (!current || current !== normalizePortalRecipient(input.requestedRecipient)) return 'contact_differs';
  if (storedPortalLinkRecipient(input.linkRecord) === current) return 'unchanged';
  return 'changed';
}

export function livePortalLinkReaddressStore(
  getDb: () => Firestore = () => {
    ensureAdmin();
    return getAdminDb();
  },
): PortalLinkReaddressStore {
  return {
    async readdress({ assessmentId, organizationId, recipientEmail, uid, at }) {
      const db = getDb();
      const assessmentRef = db.collection('assessments').doc(assessmentId);
      const linkRef = db.collection(PORTAL_LINK_COLLECTION).doc(assessmentId);
      return db.runTransaction(async (tx) => {
        const [assessmentSnap, linkSnap] = await Promise.all([tx.get(assessmentRef), tx.get(linkRef)]);
        const assessment = assessmentSnap.exists ? assessmentSnap.data() || {} : null;
        const vendorId = String(assessment?.vendorId || '').trim();
        const vendorSnap = vendorId ? await tx.get(db.collection('vendors').doc(vendorId)) : null;
        const vendor =
          vendorSnap?.exists && String(vendorSnap.data()?.organizationId || '') === organizationId
            ? vendorSnap.data() || {}
            : {};
        const record = linkSnap.exists ? linkSnap.data() : null;
        const outcome = decidePortalLinkReaddress({
          assessment,
          organizationId,
          linkRecord: record,
          vendorContactEmail: vendor.primaryContactEmail,
          requestedRecipient: recipientEmail,
        });
        if (outcome !== 'changed') return { outcome } as PortalLinkReaddressResult;

        const previous = storedPortalLinkRecipient(record);
        const version = storedPortalLinkVersion(record) + 1;
        const to = normalizePortalRecipient(recipientEmail) as string;
        const preparedAudit = await prepareMaterialAuditIntent(tx, db, {
          eventId: materialAuditEventId([organizationId, 'assessment.link_recipient_changed', assessmentId, version]),
          tenantId: organizationId,
          eventType: 'assessment.link_recipient_changed',
          actorId: uid,
          actorType: 'user',
          objectType: 'assessment',
          objectId: assessmentId,
          payload: { vendorId, linkVersion: version, previousRecipient: previous, recipient: to },
          createdAt: at,
        });
        // A new key: the link in the earlier contact's inbox stops working.
        tx.update(linkRef, {
          key: newPortalLinkKey(),
          recipientEmail: to,
          version,
          recipientLog: FieldValue.arrayUnion({ uid, at, from: previous, to, version }),
        });
        // Sessions opened with the earlier link carry the earlier version and
        // are refused by firestore.rules and the portal routes from now on.
        tx.update(assessmentRef, { portalLinkVersion: version });
        commitPreparedMaterialAuditIntent(tx, preparedAudit);
        return { outcome: 'changed', previousRecipientEmail: previous } as PortalLinkReaddressResult;
      });
    },
  };
}

/**
 * POST /api/org/portal-link-recipient: an administrator confirms that the
 * vendor's private link should go to the vendor's new contact address.
 *
 * The address must be sent in the request and must equal the vendor's current
 * contact address, so the administrator confirms the exact address they were
 * shown. The link gets a new key (the old link stops working), and the change
 * is recorded on the link record and in the audit journal. Nothing is emailed
 * here; the administrator sends the invitation or reminder afterwards.
 */
export async function handleOrgPortalLinkRecipient(
  req: Request,
  res: Response,
  deps: Pick<EvidenceDeps, 'verifyIdToken' | 'getAssessment' | 'getUser'>,
  store: PortalLinkReaddressStore = livePortalLinkReaddressStore(),
  now: () => Date = () => new Date(),
  endSessions: (assessmentId: string) => Promise<void> = endPortalSessions,
): Promise<void> {
  try {
    const decoded = await requireVerifiedToken(req, deps);
    const assessmentId = String(req.body?.assessmentId || '').trim();
    const recipientEmail = normalizePortalRecipient(req.body?.recipientEmail);
    if (!assessmentId || assessmentId.length > 128 || /[/.\s]/.test(assessmentId)) {
      res.status(400).json({ error: 'A valid assessmentId is required.' });
      return;
    }
    if (!recipientEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
      res.status(400).json({ error: 'The new contact address is required.' });
      return;
    }
    // Letters from other alphabets can make two different addresses look the
    // same on screen, so the administrator could not see what they confirm.
    if (!/^[\x21-\x7e]+$/.test(recipientEmail)) {
      res.status(400).json({
        error:
          "The vendor's contact email contains unusual characters. Retype the address on the vendor, then try again.",
      });
      return;
    }
    const assessment = await deps.getAssessment(assessmentId);
    if (!assessment) {
      res.status(404).json({ error: 'Assessment not found.' });
      return;
    }
    if (!(await adminOfAssessmentOrNotFound(decoded, assessment, deps, res))) return;

    const result = await store.readdress({
      assessmentId,
      organizationId: String(assessment.organizationId || ''),
      recipientEmail,
      uid: decoded.uid,
      at: now().toISOString(),
    });
    res.setHeader('Cache-Control', 'no-store');
    switch (result.outcome) {
      case 'changed':
        // The version check already shuts earlier sessions out of the
        // assessment. This also stops them from refreshing their sign-in.
        await endSessions(assessmentId).catch(() => {
          console.warn('[portal-link] could not end earlier portal sessions', { assessmentId });
        });
        console.info('[portal-link] recipient changed by administrator', { assessmentId, uid: decoded.uid });
        res.json({ changed: true });
        return;
      case 'unchanged':
        res.json({ changed: false });
        return;
      case 'contact_differs':
        res.status(409).json({ error: "The vendor's contact email is different now. Reload and check it again." });
        return;
      case 'closed':
        res.status(409).json({ error: 'This assessment has been submitted; its link can no longer be changed.' });
        return;
      default:
        res.status(409).json({ error: 'This assessment has no private link to change.' });
    }
  } catch (err) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('[portal-link] recipient change failed', err instanceof Error ? err.name : 'error');
    res.status(500).json({ error: 'Could not change the vendor link.' });
  }
}

/** Ends the sign-in of portal sessions opened before a re-address. */
async function endPortalSessions(assessmentId: string): Promise<void> {
  ensureAdmin();
  try {
    await getAuth().revokeRefreshTokens(`portal_${assessmentId}`);
  } catch (err) {
    // No vendor has opened the link yet: there is no session to end.
    if ((err as { code?: string })?.code !== 'auth/user-not-found') throw err;
  }
}
