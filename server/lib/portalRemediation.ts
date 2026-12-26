import type { Firestore } from 'firebase-admin/firestore';

type Data = Record<string, unknown>;

/** True for an assessment returned with "remediate" that the vendor cannot save drafts on yet. */
export function needsRemediationReopen(data: Data): boolean {
  return data.decisionOutcome === 'remediate' && data.portalOpen === true && data.status === 'Under Review';
}

/**
 * The vendor opened the link of an assessment that came back with "remediate"
 * (#481). The decision leaves it "Under Review", and firestore.rules saves a
 * vendor's draft only while it is "Sent" or "In Progress", so the server moves
 * it on here. That also repairs assessments returned before this fix.
 *
 * Read again inside the transaction: a new decision or submit that landed
 * meanwhile wins. The answers, the decision and the stored submission stay.
 * Returns the assessment as it now stands, or null when it is gone.
 */
export async function reopenForRemediation(db: Firestore, assessmentId: string): Promise<Data | null> {
  const ref = db.collection('assessments').doc(assessmentId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = (snap.data() || {}) as Data;
    if (!snap.exists) return null;
    if (!needsRemediationReopen(data)) return data;
    const patch = { status: 'In Progress', updatedAt: new Date().toISOString() };
    tx.update(ref, patch);
    return { ...data, ...patch };
  });
}
