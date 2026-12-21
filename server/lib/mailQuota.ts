import type { Firestore } from 'firebase-admin/firestore';
import { MAIL_QUOTA_COLLECTION, mailQuotaDocId } from './mailText';

/**
 * Counts one email against the workspace's daily allowance. Returns false,
 * and counts nothing, when the allowance is used up. The counter lives in a
 * server-only collection (no client rule matches it).
 */
export async function reserveDailyMail(
  db: Firestore,
  organizationId: string,
  now: Date,
  cap: number,
): Promise<boolean> {
  const ref = db.collection(MAIL_QUOTA_COLLECTION).doc(mailQuotaDocId(organizationId, now));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const used = snap.exists && typeof snap.data()?.count === 'number' ? (snap.data()?.count as number) : 0;
    if (used >= cap) return false;
    tx.set(ref, { organizationId, day: now.toISOString().slice(0, 10), count: used + 1 }, { merge: true });
    return true;
  });
}

/**
 * Gives back one email counted by `reserveDailyMail` when nothing was sent
 * for it, so a refused request does not use up the workspace's allowance.
 */
export async function releaseDailyMail(db: Firestore, organizationId: string, now: Date): Promise<void> {
  const ref = db.collection(MAIL_QUOTA_COLLECTION).doc(mailQuotaDocId(organizationId, now));
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const used = snap.exists && typeof snap.data()?.count === 'number' ? (snap.data()?.count as number) : 0;
    if (used > 0) tx.set(ref, { count: used - 1 }, { merge: true });
  });
}
