import type { Firestore } from 'firebase-admin/firestore';

/**
 * No-upload launch switch (Dec 13 launch checklist).
 *
 * Uploads are OFF unless Firestore `system/uploads` has `enabled === true`.
 * storage.rules and firestore.rules read the same document, so the browser, the
 * rules and this server agree on one switch. Only the Admin SDK / console can
 * write `system/*`.
 *
 * Fail closed: a missing document, any other value, or a read error means off.
 */
export const UPLOADS_SWITCH_COLLECTION = 'system';
export const UPLOADS_SWITCH_DOC = 'uploads';

export const UPLOADS_DISABLED_CODE = 'UPLOADS_DISABLED';
export const UPLOADS_DISABLED_MESSAGE =
  'File uploads are not available yet. Answer the questions and use the comment box to describe your evidence.';

export function uploadsSwitchOn(data: Record<string, unknown> | null | undefined): boolean {
  return data?.enabled === true;
}

export async function readUploadsEnabled(db: Firestore): Promise<boolean> {
  try {
    const snap = await db.collection(UPLOADS_SWITCH_COLLECTION).doc(UPLOADS_SWITCH_DOC).get();
    return snap.exists && uploadsSwitchOn(snap.data());
  } catch (err) {
    console.error('[uploads] switch read failed; treating uploads as off', err);
    return false;
  }
}
