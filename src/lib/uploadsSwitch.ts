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

export const ANSWERS_ONLY_APPROVAL_NOTICE =
  "For required questions without files, this approval will be recorded as relying on the vendor's written answers.";

export const UNTRUSTED_FILE_APPROVAL_BLOCKED =
  'A file on a required question is quarantined, failed its malware scan, is still waiting for one, or has an unreadable entry. Approval is blocked.';

export const ANSWERS_ONLY_LABEL =
  'Written answers accepted for questions without evidence files';

/**
 * Portal draft save while uploads are off: leave evidenceByQuestion out of the
 * write. The portal loads evidence from the projected view, which keeps only six
 * fields per row, so echoing it back would rewrite (and, under the no-upload
 * rules, be denied for) a stored row with any other field. Leaving it out keeps
 * the stored evidence exactly as it is (Dot's Dec 13 legacy-row check).
 */
export function portalDraftWrite<T extends { evidenceByQuestion?: unknown }>(
  patch: T,
  uploadsOn: boolean,
): Omit<T, 'evidenceByQuestion'> | T {
  if (uploadsOn) return patch;
  const { evidenceByQuestion: _omitted, ...rest } = patch;
  return rest;
}

/**
 * Rebuilding an empty questionnaire clears the evidence map. While uploads are
 * off, the rules refuse to clear stored entries, so leave them in place then.
 */
export function recoveryWrite<T extends { evidenceByQuestion?: unknown }>(
  patch: T,
  storedEvidence: Record<string, unknown[]> | undefined,
  uploadsOn: boolean,
): Omit<T, 'evidenceByQuestion'> | T {
  return Object.keys(storedEvidence || {}).length ? portalDraftWrite(patch, uploadsOn) : patch;
}

export function uploadsSwitchOn(data: Record<string, unknown> | undefined | null): boolean {
  return data?.enabled === true;
}

export type UploadsSwitchState = 'on' | 'off' | 'unknown';

/**
 * Three states: 'unknown' while loading or after a read error. Use this where
 * "off" is the more permissive answer, so the stricter behaviour stays in force
 * until the switch is actually read. The Approve rule no longer reads it
 * (22 Dec 2026, #73); the review page uses it for the exception list.
 */
export function useUploadsSwitchState(firestore: Firestore | null | undefined): UploadsSwitchState {
  const [state, setState] = useState<UploadsSwitchState>('unknown');
  useEffect(() => {
    if (!firestore) {
      setState('unknown');
      return undefined;
    }
    try {
      return onSnapshot(
        doc(firestore, 'system', 'uploads'),
        (snap) => setState(snap.exists() && uploadsSwitchOn(snap.data()) ? 'on' : 'off'),
        () => setState('unknown'),
      );
    } catch {
      setState('unknown');
      return undefined;
    }
  }, [firestore]);
  return state;
}

/** For upload controls: only 'on' shows them, so loading or errors mean off. */
export function useUploadsEnabled(firestore: Firestore | null | undefined): boolean {
  return useUploadsSwitchState(firestore) === 'on';
}
