import type { EvidenceState } from './evidenceTrust';

/**
 * File status in plain words, for the vendor portal and the reviewer's panel.
 *
 * The state itself still comes only from the backend trust record; this file
 * decides the wording. Two rules for the wording:
 *  - never call a file safe, clean or passed before the scanner has said so;
 *  - a blocked file always comes with the next step.
 */
export type EvidenceStatusTone = 'ok' | 'wait' | 'blocked' | 'neutral';
export type EvidenceStatusAudience = 'vendor' | 'reviewer';

export type EvidenceStatusCopy = {
  label: string;
  tone: EvidenceStatusTone;
  /** A second line with the next step; absent when there is nothing to do. */
  help?: string;
  /** True only while a check is actually running. */
  busy?: boolean;
};

type DisplayState = EvidenceState | 'missing' | 'unknown' | 'malformed';

export function evidenceStatusCopy(state: DisplayState, audience: EvidenceStatusAudience): EvidenceStatusCopy {
  const vendor = audience === 'vendor';
  switch (state) {
    case 'clean':
      return { label: 'Virus check passed', tone: 'ok' };
    case 'scan_pending':
      return {
        label: 'Being checked for viruses',
        tone: 'wait',
        busy: true,
        help: vendor
          ? 'You can keep answering. The check usually takes less than a minute.'
          : 'The file can be opened once the check has passed.',
      };
    case 'uploaded':
    case 'validation_pending':
    case 'validated':
      // Not handed to the scanner yet (or, for an old file, never): no check is
      // running, so nothing here says one is.
      return {
        label: 'Waiting for the virus check',
        tone: 'wait',
        help: vendor
          ? 'You can keep answering. If this does not change after a few minutes, remove the file and upload it again.'
          : 'There is no check result for this file yet, so it cannot be opened.',
      };
    case 'quarantined':
      return {
        label: 'Blocked by the security check',
        tone: 'blocked',
        help: vendor
          ? 'This file was not accepted and will not be shared with the reviewer. Remove it and upload a different copy, for example a fresh PDF export.'
          : 'This file was blocked and cannot be opened. Ask the vendor to upload a different copy.',
      };
    case 'scan_failed':
      return {
        label: 'Could not be checked',
        tone: 'blocked',
        help: vendor
          ? 'Remove it and upload it again. If it fails again, describe the document in the comment box instead.'
          : 'The check did not finish, so the file cannot be opened. Ask the vendor to upload it again.',
      };
    case 'missing':
    case 'unknown':
    case 'malformed':
    default:
      return {
        label: 'Status not available',
        tone: 'neutral',
        help: vendor
          ? 'Remove it and upload it again.'
          : 'There is no check result for this file, so it cannot be opened.',
      };
  }
}

export const EVIDENCE_TONE_TEXT_CLASS: Record<EvidenceStatusTone, string> = {
  ok: 'text-emerald-400',
  wait: 'text-sky-300',
  blocked: 'text-rose-300',
  neutral: 'text-slate-400',
};

/** Shown when a vendor asks for an AI suggestion with no checked file on the question. */
export const AI_NEEDS_CHECKED_FILE =
  'An AI suggestion needs at least one file on this question that has passed the virus check. Upload a file, or wait for the check to finish.';

const KNOWN_FILE_MESSAGES = [/must be .{0,20}\d+ ?MB/i, /^Allowed types/i, /is empty/i, /not available yet/i];

/**
 * What a vendor sees when an upload fails. A message written for people (size,
 * type) is passed through; anything else, such as a storage or network error
 * code, becomes one plain sentence.
 */
export function uploadErrorForPeople(err: unknown): string {
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (message && KNOWN_FILE_MESSAGES.some((re) => re.test(message))) return message;
  const code = (err as { code?: string } | null)?.code || '';
  if (code === 'storage/unauthorized' || code === 'permission-denied') {
    return 'This link is not allowed to upload files. Reload the page; if it happens again, ask the sender for a new link.';
  }
  if (code === 'storage/canceled') return 'The upload was cancelled.';
  return 'The upload did not go through. Check your connection and try again.';
}
