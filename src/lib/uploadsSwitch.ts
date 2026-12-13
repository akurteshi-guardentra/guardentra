import { useEffect, useState } from 'react';
import { doc, onSnapshot, type Firestore } from 'firebase/firestore';

/**
 * No-upload launch switch (Dec 13 launch checklist).
 *
 * Uploads are OFF unless Firestore `system/uploads` has `enabled === true`.
 * This hook only decides what the UI shows. storage.rules, firestore.rules and
 * the server enforce the same switch, so hiding a control is never the only guard.
 *
 * Fail closed: while loading, when the document is missing, or on a read error,
 * the hook returns false.
 */
export const UPLOADS_OFF_NOTICE =
  'File uploads are not available yet. Answer each question and use the comment box to describe your evidence, for example the document name, date and owner.';

export const UPLOADS_OFF_STAFF_NOTICE =
  'File uploads are turned off for this release. Existing files can still be opened.';

export const UPLOADS_OFF_APPROVAL_HINT =
  'File uploads are off for this release, so required questions have no trusted evidence and Approve is unavailable. Choose Conditional (with the conditions in the notes) or Remediate instead.';

export function uploadsSwitchOn(data: Record<string, unknown> | undefined | null): boolean {
  return data?.enabled === true;
}

export function useUploadsEnabled(firestore: Firestore | null | undefined): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    if (!firestore) {
      setEnabled(false);
      return undefined;
    }
    try {
      return onSnapshot(
        doc(firestore, 'system', 'uploads'),
        (snap) => setEnabled(snap.exists() && uploadsSwitchOn(snap.data())),
        () => setEnabled(false),
      );
    } catch {
      setEnabled(false);
      return undefined;
    }
  }, [firestore]);
  return enabled;
}
