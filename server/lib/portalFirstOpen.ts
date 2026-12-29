import type { Firestore } from 'firebase-admin/firestore';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from './audit/materialIntent.ts';

type Data = Record<string, unknown>;

/**
 * An assessment that was created but never emailed stays "Not Started": the
 * vendor had no contact address, or the invitation could not be queued. The
 * customer can still copy the vendor's link from the list and pass it on by
 * hand, and the page tells them to. firestore.rules saves a vendor's draft only
 * while the assessment is "Sent" or "In Progress", so on such a link every
 * answer was refused and lost on reload.
 */
export function needsFirstOpenSend(data: Data): boolean {
  return (
    data.status === 'Not Started' &&
    data.portalOpen === true &&
    !data.sentAt &&
    !data.submittedAt &&
    !data.completedAt &&
    !data.decisionOutcome
  );
}

/**
 * The first opening of a valid link counts as the delivery: the assessment
 * becomes "Sent", with its own history entry saying that it was delivered by
 * the link and not by an email. Uses the same entry id as the emailed
 * invitation, so an invitation sent afterwards adds no second "sent" entry.
 * Returns the assessment as it is after the call, or null when it is gone.
 */
export async function markSentOnFirstOpen(
  db: Firestore,
  assessmentId: string,
  now: () => Date = () => new Date(),
): Promise<Data | null> {
  const ref = db.collection('assessments').doc(assessmentId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const data = (snap.data() || {}) as Data;
    if (!needsFirstOpenSend(data)) return data;

    const organizationId = String(data.organizationId || '').trim();
    const vendorId = String(data.vendorId || '').trim();
    if (!organizationId) return data;
    const sentAt = now().toISOString();

    const vendorRef = vendorId ? db.collection('vendors').doc(vendorId) : null;
    const vendorSnap = vendorRef ? await tx.get(vendorRef) : null;
    const vendorIsOurs =
      Boolean(vendorSnap?.exists) && String(vendorSnap?.data()?.organizationId || '') === organizationId;

    const prepared = await prepareMaterialAuditIntent(tx, db, {
      eventId: materialAuditEventId([
        organizationId,
        'assessment.sent',
        assessmentId,
        String(data.createdAt || 'initial'),
      ]),
      tenantId: organizationId,
      eventType: 'assessment.sent',
      actorId: null,
      actorType: 'system',
      objectType: 'assessment',
      objectId: assessmentId,
      payload: { vendorId: vendorId || null, queueAccepted: false, deliveredBy: 'link_opened' },
      createdAt: sentAt,
    });

    const patch = { status: 'Sent', sentAt, updatedAt: sentAt };
    tx.update(ref, patch);
    if (vendorRef && vendorIsOurs) {
      tx.set(vendorRef, { assessmentStatus: 'Sent', lastAssessmentAt: sentAt }, { merge: true });
    }
    commitPreparedMaterialAuditIntent(tx, prepared);
    return { ...data, ...patch };
  });
}
