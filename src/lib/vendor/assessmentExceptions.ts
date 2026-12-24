/**
 * Exceptions-first review helpers for org sign-off (FastTrack steps 6–7).
 * Pure: no Firestore / React.
 */
import { isAnswered } from './questionBank';
import {
  approvalBlockedByUntrustedEvidence,
  approvalReliesOnAnswersOnly,
  effectiveEvidenceState,
  hasTrustedEvidence,
  isTrustedEvidence,
  type ApprovalBasis,
  type EvidenceTrustMap,
} from './evidenceTrust';

export type ExceptionReason = 'unanswered' | 'negative' | 'missing_evidence';

/**
 * Why a `missing_evidence` question has no trusted evidence (#124 acceptance
 * finding 3). A quarantined upload was labelled "Missing evidence", which hides
 * that the vendor did upload something and the scanner blocked it. Display
 * only: the reason code and the approval guard are unchanged.
 */
export type EvidenceGapStatus = 'none' | 'pending' | 'quarantined' | 'scan_failed' | 'unreadable';

export interface ExceptionQuestion {
  id: string;
  category?: string;
  question?: string;
  required?: boolean;
}

export interface AssessmentException {
  id: string;
  category: string;
  question: string;
  reason: ExceptionReason;
  answer?: string | string[];
  /** Set only for reason `missing_evidence`. */
  evidenceStatus?: EvidenceGapStatus;
}

const NEGATIVE = new Set(['No', 'Partially']);

function formatAnswer(value: string | string[] | undefined): string | string[] | undefined {
  return value;
}

function hasEvidence(
  questionId: string,
  evidenceByQuestion?: Record<string, unknown[]>,
  trustMap?: EvidenceTrustMap | null
): boolean {
  return hasTrustedEvidence(questionId, evidenceByQuestion, trustMap);
}

/**
 * Worst-first: quarantined beats scan_failed beats any untrusted upload.
 *
 * 'none' means the question truly has no files: the list is absent or empty.
 * A list that is present but holds only missing or malformed entries, or a
 * value that is not a list at all, is 'unreadable', never 'none' (Dot's #304
 * review, Dec 14): the no-upload answers-only Approve applies only to 'none',
 * so broken entries keep blocking Approve.
 */
export function evidenceGapStatus(
  items: unknown,
  trustMap?: EvidenceTrustMap | null
): EvidenceGapStatus {
  if (items === undefined || items === null) return 'none';
  if (!Array.isArray(items)) return 'unreadable';
  if (items.length === 0) return 'none';
  const states = items.map((item) => effectiveEvidenceState(item, trustMap));
  if (states.includes('quarantined')) return 'quarantined';
  if (states.includes('scan_failed')) return 'scan_failed';
  if (states.some((st) => st !== 'missing' && st !== 'malformed')) return 'pending';
  return 'unreadable';
}

/**
 * Flag gaps that need reviewer attention: unanswered required, No/Partially,
 * or required questions with an empty evidence list when evidence is tracked.
 */
export function listAssessmentExceptions(input: {
  questions: ExceptionQuestion[];
  answers?: Record<string, string | string[]>;
  evidenceByQuestion?: Record<string, unknown[]>;
  evidenceTrustByStoragePath?: EvidenceTrustMap | null;
}): AssessmentException[] {
  const answers = input.answers || {};
  const out: AssessmentException[] = [];

  for (const q of input.questions) {
    if (!q.id) continue;
    const required = q.required !== false;
    const answer = answers[q.id];
    const answered = isAnswered(answer);
    const category = q.category || 'General';
    const question = q.question || q.id;

    if (required && !answered) {
      out.push({
        id: q.id,
        category,
        question,
        reason: 'unanswered',
        answer: formatAnswer(answer),
      });
      continue;
    }

    if (answered) {
      const scalar = Array.isArray(answer) ? null : answer;
      if (scalar && NEGATIVE.has(scalar)) {
        out.push({
          id: q.id,
          category,
          question,
          reason: 'negative',
          answer: formatAnswer(answer),
        });
      }
    }

    if (
      required &&
      answered &&
      !hasEvidence(q.id, input.evidenceByQuestion, input.evidenceTrustByStoragePath)
    ) {
      out.push({
        id: q.id,
        category,
        question,
        reason: 'missing_evidence',
        answer: formatAnswer(answer),
        evidenceStatus: evidenceGapStatus(
          input.evidenceByQuestion?.[q.id],
          input.evidenceTrustByStoragePath
        ),
      });
    }
  }

  const categoryRank = (c: string) => c.toLowerCase();
  return out.sort((a, b) => {
    const byCat = categoryRank(a.category).localeCompare(categoryRank(b.category));
    if (byCat !== 0) return byCat;
    return a.id.localeCompare(b.id);
  });
}

/** Why Approve is refused. Other outcomes never go through this check. */
export type ApprovalBlock =
  | 'no_questions'
  | 'untrusted_evidence'
  | 'unanswered'
  | 'unverified_evidence'
  | 'unlinked_evidence';

export const APPROVAL_NEEDS_QUESTIONS =
  'This assessment has no questions, so there is nothing to approve. Rebuild the questionnaire or archive the assessment.';

export const APPROVAL_NEEDS_ANSWERS =
  'A required question has no answer. Approval is blocked until every required question is answered.';

export const APPROVAL_UNVERIFIED_EVIDENCE =
  'A stored file on a question is not verified clean. Approval is blocked until every stored file is verified clean.';

export const APPROVAL_UNLINKED_EVIDENCE =
  'A stored file that no current question uses is not verified clean. Approval is blocked.';

/**
 * The one Approve rule, shared by the decision API and the review page (#304
 * third finding). Pass exceptions built with `evidenceByQuestion ?? {}`, so an
 * absent evidence map counts as "no files" and not as "evidence not tracked".
 *
 * A missing or empty question snapshot (or one without a usable question id) is
 * never approvable, whatever the upload switch says.
 *
 * A required, answered question without any file does not block: Approve may
 * rest on the written answer, and the result then carries `basis: 'answers_only'`
 * so the decision is recorded as such. The upload switch does not change this
 * rule (owner decision "Allow written answers", 22 Dec 2026, #73; until then
 * uploads on required a clean file on every required, answered question).
 * Always:
 * - every required question must be answered. Blanking an answer also turns its
 *   evidence gap into `unanswered`, which would otherwise hide a bad file;
 * - every stored file must be trusted, on a required or optional question, or
 *   kept from before a rebuild with no current question (Dot, Dec 17). A clean
 *   file does not vouch for another one next to it.
 */
export function checkApproval(input: {
  exceptions: AssessmentException[];
  questions: Array<{ id?: string }>;
  evidenceByQuestion?: Record<string, unknown> | null;
  evidenceTrustByStoragePath?: EvidenceTrustMap | null;
}): { block: ApprovalBlock } | { block: null; basis?: ApprovalBasis } {
  const { exceptions, evidenceTrustByStoragePath: trust } = input;
  if (!input.questions.some((q) => q?.id)) return { block: 'no_questions' };
  if (approvalBlockedByUntrustedEvidence(exceptions)) return { block: 'untrusted_evidence' };
  // A blocked file next to a clean one, or a required question left blank, stops
  // Approve (with uploads on these two were once skipped; found by the 21 Dec 2026
  // staging scanner test, #73).
  if (exceptions.some((e) => e.reason === 'unanswered')) return { block: 'unanswered' };
  const current = new Set(input.questions.map((q) => q.id));
  const unresolved = Object.entries(input.evidenceByQuestion ?? {}).filter(
    ([, items]) =>
      evidenceGapStatus(items, trust) !== 'none' &&
      !(Array.isArray(items) && items.every((item) => isTrustedEvidence(item, trust)))
  );
  if (unresolved.some(([id]) => current.has(id))) return { block: 'unverified_evidence' };
  if (unresolved.length) return { block: 'unlinked_evidence' };
  return approvalReliesOnAnswersOnly(exceptions)
    ? { block: null, basis: 'answers_only' }
    : { block: null };
}

/** Key of {@link DecisionFlagSummary.flagCounts}. */
export type DecisionFlagKey =
  | 'unanswered'
  | 'negative'
  | 'no_file'
  | 'untrusted_file'
  | 'unlinked_untrusted_file';

export interface DecisionFlagSummary {
  /**
   * Current questions, each counted once, with a required answer missing, a
   * No or Partially answer, or at least one stored file that is not trusted.
   */
  flaggedQuestionCount: number;
  /** Required, answered questions with no file at all. Not a finding while uploads are off. */
  noFileQuestionCount: number;
  /** Questions (or, for `unlinked_untrusted_file`, file groups) per kind of flag. */
  flagCounts: Partial<Record<DecisionFlagKey, number>>;
}

/**
 * What the server records in a decision's audit entry about the state the
 * reviewer decided over (#436 B4). Counts only: no question ids, question
 * text, answers or file names.
 *
 * A file that is not trusted counts whether its question is required or not
 * and whether a clean file sits next to it: the same test {@link checkApproval}
 * uses, so a decision other than Approve over a blocked file is on record.
 */
export function summarizeDecisionFlags(input: {
  exceptions: AssessmentException[];
  questions: Array<{ id?: string }>;
  evidenceByQuestion?: Record<string, unknown> | null;
  evidenceTrustByStoragePath?: EvidenceTrustMap | null;
}): DecisionFlagSummary {
  const trust = input.evidenceTrustByStoragePath;
  const current = new Set(input.questions.map((q) => q?.id).filter((id): id is string => Boolean(id)));
  const unanswered = new Set<string>();
  const negative = new Set<string>();
  const noFile = new Set<string>();
  for (const e of input.exceptions) {
    if (e.reason === 'unanswered') unanswered.add(e.id);
    else if (e.reason === 'negative') negative.add(e.id);
    else if (e.evidenceStatus === 'none') noFile.add(e.id);
  }
  const untrusted = new Set<string>();
  let unlinked = 0;
  for (const [id, items] of Object.entries(input.evidenceByQuestion ?? {})) {
    const unresolved =
      evidenceGapStatus(items, trust) !== 'none' &&
      !(Array.isArray(items) && items.every((item) => isTrustedEvidence(item, trust)));
    if (!unresolved) continue;
    if (current.has(id)) untrusted.add(id);
    else unlinked += 1;
  }
  const flagCounts: Partial<Record<DecisionFlagKey, number>> = {};
  if (unanswered.size) flagCounts.unanswered = unanswered.size;
  if (negative.size) flagCounts.negative = negative.size;
  if (noFile.size) flagCounts.no_file = noFile.size;
  if (untrusted.size) flagCounts.untrusted_file = untrusted.size;
  if (unlinked) flagCounts.unlinked_untrusted_file = unlinked;
  return {
    flaggedQuestionCount: new Set([...unanswered, ...negative, ...untrusted]).size,
    noFileQuestionCount: noFile.size,
    flagCounts,
  };
}

/**
 * The exceptions a reviewer is shown and that go on the exported summary and PDF.
 *
 * While evidence uploads are switched off a vendor cannot attach a file, so a
 * required question with no file at all is not something the vendor left out.
 * Listing each of those as "Missing evidence" flagged every answered question
 * (35 of 35) and buried the answers that do need a look. With uploads off those
 * rows are left out here. Files that exist but are not trusted (quarantined,
 * scan failed, pending, unreadable) always stay, as do unanswered and
 * No / Partially answers.
 *
 * Display only: the approval guard (`checkApproval`) and the audit record keep
 * using the full list from `listAssessmentExceptions`.
 */
export function exceptionsForReviewDisplay(
  exceptions: AssessmentException[],
  uploads: 'on' | 'off' | 'unknown',
): AssessmentException[] {
  if (uploads !== 'off') return exceptions;
  // A row without a status stays listed: the guard treats it as blocking.
  return exceptions.filter((e) => !(e.reason === 'missing_evidence' && e.evidenceStatus === 'none'));
}

/**
 * The sentence shown in the review and printed on exports when rows were left
 * out by `exceptionsForReviewDisplay`, so a short exception list never reads as
 * "evidence was checked". Empty when nothing was left out. It does not name the
 * upload switch: an approval on written answers can also be recorded with
 * uploads on (22 Dec 2026, #73), and its rows are left out the same way.
 */
export function noFileEvidenceNote(leftOut: number): string {
  if (leftOut <= 0) return '';
  return `${leftOut} answered question${leftOut === 1 ? ' has' : 's have'} no evidence file and ${leftOut === 1 ? 'is' : 'are'} not listed as ${leftOut === 1 ? 'an exception' : 'exceptions'}. This review rests on written answers.`;
}

/** One reviewer-facing row per question, carrying every reason it was flagged. */
export interface GroupedAssessmentException {
  id: string;
  category: string;
  question: string;
  reasons: ExceptionReason[];
  answer?: string | string[];
  evidenceStatus?: EvidenceGapStatus;
}

/**
 * Collapse per-reason exceptions into one row per question (#124 journey finding 6):
 * a "Partially" answer with no trusted evidence was listed twice. Display-only; the
 * approval guard still evaluates the ungrouped list from listAssessmentExceptions.
 */
export function groupExceptionsByQuestion(
  exceptions: AssessmentException[]
): GroupedAssessmentException[] {
  const byId = new Map<string, GroupedAssessmentException>();
  const out: GroupedAssessmentException[] = [];
  for (const ex of exceptions) {
    const existing = byId.get(ex.id);
    if (existing) {
      if (!existing.reasons.includes(ex.reason)) existing.reasons.push(ex.reason);
      if (ex.evidenceStatus) existing.evidenceStatus = ex.evidenceStatus;
      continue;
    }
    const row: GroupedAssessmentException = {
      id: ex.id,
      category: ex.category,
      question: ex.question,
      reasons: [ex.reason],
      answer: ex.answer,
      ...(ex.evidenceStatus ? { evidenceStatus: ex.evidenceStatus } : {}),
    };
    byId.set(ex.id, row);
    out.push(row);
  }
  return out;
}

export function exceptionReasonsLabel(
  reasons: ExceptionReason[],
  evidenceStatus?: EvidenceGapStatus
): string {
  return reasons.map((r) => exceptionReasonLabel(r, evidenceStatus)).join(' · ');
}

export function exceptionReasonLabel(
  reason: ExceptionReason,
  evidenceStatus?: EvidenceGapStatus
): string {
  switch (reason) {
    case 'unanswered':
      return 'Unanswered';
    case 'negative':
      return 'No / Partially';
    case 'missing_evidence':
      switch (evidenceStatus) {
        case 'quarantined':
          return 'Evidence quarantined (malware detected)';
        case 'scan_failed':
          return 'Evidence scan failed';
        case 'pending':
          return 'Evidence not yet verified clean';
        case 'unreadable':
          return 'Evidence entry unreadable';
        default:
          return 'Missing evidence';
      }
    default:
      return reason;
  }
}

export type DecisionOutcome = 'approved' | 'conditional' | 'remediate' | 'rejected';
