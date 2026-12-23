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

export type UploadsSwitchState = 'on' | 'off' | 'unknown';

/**
 * Three states, for callers where "off" is the more permissive answer:
 * 'unknown' means the read failed, and those callers must then keep their
 * strict behaviour. The Approve rule no longer reads the switch (22 Dec 2026, #73).
 */
export async function readUploadsSwitchState(db: Firestore): Promise<UploadsSwitchState> {
  try {
    const snap = await db.collection(UPLOADS_SWITCH_COLLECTION).doc(UPLOADS_SWITCH_DOC).get();
    return snap.exists && uploadsSwitchOn(snap.data()) ? 'on' : 'off';
  } catch (err) {
    console.error('[uploads] switch read failed', err);
    return 'unknown';
  }
}

/** For upload paths: only 'on' allows uploads, so a failed read means off. */
export async function readUploadsEnabled(db: Firestore): Promise<boolean> {
  return (await readUploadsSwitchState(db)) === 'on';
}
