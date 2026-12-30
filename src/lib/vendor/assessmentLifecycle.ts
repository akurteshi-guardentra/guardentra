/**
 * Pure portal ↔ tracker lifecycle patches.
 *
 * VendorPortal and Assessments compose these so Vitest can cover create →
 * autosave → submit → org decision without Firebase.
 */
import type { AssessmentStatus, FrameworkId, RiskLevel } from './types';
import type { DecisionOutcome } from './assessmentExceptions';
import { overallProgressPct, type PortalQuestion } from './questionBank';
import { QUESTION_BANK_VERSION } from './frameworkPacks';

export type PortalAnswersMap = Record<string, string | string[]>;
export type PortalCommentsMap = Record<string, string>;
export type PortalEvidenceMap = Record<string, unknown[]>;

/** Immutable vendor submission captured at Submit — org may compare after reopen. */
export type SubmittedAssessmentSnapshot = {
  answers: PortalAnswersMap;
  comments: PortalCommentsMap;
  evidenceByQuestion: PortalEvidenceMap;
  submittedAt: string;
  attestations?: Record<string, unknown>;
  answerProposals?: Record<string, unknown>;
};

function compactAnswers(
  answers: Record<string, string | string[] | undefined>
): PortalAnswersMap {
  const out: PortalAnswersMap = {};
  for (const [k, v] of Object.entries(answers)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/** Shared create payload for local store + cloud `assessments` docs. */
export function buildCreateAssessmentFields(input: {
  vendorId: string;
  vendorName: string;
  organizationId: string;
  frameworks: FrameworkId[];
  frameworkPackIds?: string[];
  frameworkName?: string;
  questions: PortalQuestion[];
  sourceQuestionCount?: number;
  dueAt: string;
  nowIso?: string;
  triageTier?: string | null;
  reviewCadence?: string | null;
  reminderScheduleId?: string | null;
  reminderSchedule?: Record<string, unknown> | null;
  inviteEmail?: string | null;
  requesterOrgName?: string | null;
  requesterLogoUrl?: string | null;
  /** The requesting organization lets this vendor see its own earlier answers (answer reuse). */
  allowAnswerReuse?: boolean;
  /** The workspace's own questionnaires added to this assessment (#528): names and sizes as sent. */
  customQuestionnaires?: Array<{ id: string; name: string; questionCount: number }>;
  customQuestionnairesVersion?: number;
}): {
  vendorId: string;
  vendorName: string;
  organizationId: string;
  frameworks: FrameworkId[];
  frameworkPackIds?: string[];
  questionBankVersion: string;
  frameworkName?: string;
  status: 'Not Started';
  dueAt: string;
  dueDate: string;
  progressPct: 0;
  progress: 0;
  questionCount: number;
  sourceQuestionCount?: number;
  questions: PortalQuestion[];
  portalOpen: true;
  createdAt: string;
  triageTier?: string;
  reviewCadence?: string;
  reminderScheduleId?: string;
  reminderSchedule?: Record<string, unknown>;
  allowAnswerReuse?: true;
  customQuestionnaires?: Array<{ id: string; name: string; questionCount: number }>;
  customQuestionnairesVersion?: number;
  inviteEmail?: string;
  versionLocked: true;
  requesterOrgName?: string;
  requesterLogoUrl?: string;
} {
  const now = input.nowIso || new Date().toISOString();
  return {
    vendorId: input.vendorId,
    vendorName: input.vendorName,
    organizationId: input.organizationId,
    frameworks: input.frameworks,
    frameworkPackIds: input.frameworkPackIds,
    questionBankVersion: QUESTION_BANK_VERSION,
    frameworkName: input.frameworkName,
    status: 'Not Started',
    dueAt: input.dueAt,
    dueDate: input.dueAt.slice(0, 10),
    progressPct: 0,
    progress: 0,
    questionCount: input.questions.length,
    sourceQuestionCount: input.sourceQuestionCount,
    questions: input.questions,
    portalOpen: true,
    createdAt: now,
    versionLocked: true,
    ...(input.triageTier ? { triageTier: input.triageTier } : {}),
    ...(input.reviewCadence ? { reviewCadence: input.reviewCadence } : {}),
    ...(input.reminderScheduleId ? { reminderScheduleId: input.reminderScheduleId } : {}),
    ...(input.reminderSchedule ? { reminderSchedule: input.reminderSchedule } : {}),
    // Written only as exactly true; absent means "not allowed".
    ...(input.allowAnswerReuse === true ? { allowAnswerReuse: true as const } : {}),
    ...(input.customQuestionnaires?.length
      ? {
          customQuestionnaires: input.customQuestionnaires,
          ...(typeof input.customQuestionnairesVersion === 'number'
            ? { customQuestionnairesVersion: input.customQuestionnairesVersion }
            : {}),
        }
      : {}),
    ...(input.inviteEmail ? { inviteEmail: input.inviteEmail } : {}),
    ...(input.requesterOrgName ? { requesterOrgName: input.requesterOrgName } : {}),
    ...(input.requesterLogoUrl ? { requesterLogoUrl: input.requesterLogoUrl } : {}),
  };
}

/**
 * Autosave draft: Never Completed. Progress > 0 → In Progress; else Sent.
 * Submit is the only portal path that sets Under Review.
 */
export function buildPortalAutosavePatch(input: {
  questions: PortalQuestion[];
  answers: Record<string, string | string[] | undefined>;
  comments: PortalCommentsMap;
  evidenceByQuestion: PortalEvidenceMap;
  currentStatus?: string;
  nowIso?: string;
}): {
  answers: PortalAnswersMap;
  comments: PortalCommentsMap;
  evidenceByQuestion: PortalEvidenceMap;
  progressPct: number;
  progress: number;
  status: 'Sent' | 'In Progress';
  updatedAt: string;
} {
  const answers = compactAnswers(input.answers);
  const pct = overallProgressPct(input.questions, answers);
  return {
    answers,
    comments: input.comments,
    evidenceByQuestion: input.evidenceByQuestion,
    progressPct: pct,
    progress: pct,
    status: input.currentStatus === 'In Progress' || pct > 0 ? 'In Progress' : 'Sent',
    updatedAt: input.nowIso || new Date().toISOString(),
  };
}

/** Vendor submit for org review — Under Review at 100%, portal closed, snapshot frozen. */
export function buildPortalSubmitPatch(input: {
  answers: Record<string, string | string[] | undefined>;
  comments: PortalCommentsMap;
  evidenceByQuestion: PortalEvidenceMap;
  nowIso?: string;
  attestations?: Record<string, unknown>;
  answerProposals?: Record<string, unknown>;
}): {
  answers: PortalAnswersMap;
  comments: PortalCommentsMap;
  evidenceByQuestion: PortalEvidenceMap;
  progressPct: 100;
  progress: 100;
  status: 'Under Review';
  completedAt: string;
  portalOpen: false;
  submittedSnapshot: SubmittedAssessmentSnapshot;
  attestations?: Record<string, unknown>;
  answerProposals?: Record<string, unknown>;
  versionLocked: true;
} {
  const now = input.nowIso || new Date().toISOString();
  const answers = compactAnswers(input.answers);
  return {
    answers,
    comments: input.comments,
    evidenceByQuestion: input.evidenceByQuestion,
    progressPct: 100,
    progress: 100,
    status: 'Under Review',
    completedAt: now,
    portalOpen: false,
    submittedSnapshot: {
      answers,
      comments: input.comments,
      evidenceByQuestion: input.evidenceByQuestion,
      submittedAt: now,
      ...(input.attestations ? { attestations: input.attestations } : {}),
      ...(input.answerProposals ? { answerProposals: input.answerProposals } : {}),
    },
    versionLocked: true,
    ...(input.attestations ? { attestations: input.attestations } : {}),
    ...(input.answerProposals ? { answerProposals: input.answerProposals } : {}),
  };
}

/**
 * Org-controlled correction reopen (P0-1). Vendor cannot self-reopen; org records reason
 * and re-enables portal writes. Remediate via buildOrgDecisionPatch is the other path.
 *
 * Not written from the browser: firestore.rules keeps status and portalOpen
 * server-only (#360). A reopen has to go through a server route.
 */
export function buildOrgCorrectionReopenPatch(input: {
  reopenedBy: string;
  reason: string;
  nowIso?: string;
}): {
  portalOpen: true;
  status: 'In Progress';
  correctionReopenedAt: string;
  correctionReopenedBy: string;
  correctionReason: string;
} {
  const at = input.nowIso || new Date().toISOString();
  return {
    portalOpen: true,
    // In Progress (not Under Review) so isReceiptMode does not treat leftover
    // completedAt from the original submit as a receipt lock. Does not touch
    // submittedSnapshot or completedAt — original submission stays retrievable.
    status: 'In Progress',
    correctionReopenedAt: at,
    correctionReopenedBy: input.reopenedBy,
    correctionReason: input.reason.trim(),
  };
}

/** Vendor portal receipt vs editable questionnaire (pure; no Firebase). */
export function isReceiptMode(data: {
  status?: string;
  decisionOutcome?: string;
  completedAt?: string;
  portalOpen?: boolean;
  correctionReopenedAt?: string;
}): boolean {
  if (data.decisionOutcome === 'remediate' && data.portalOpen === true) return false;
  if (data.correctionReopenedAt && data.portalOpen === true && data.status === 'In Progress') {
    return false;
  }
  if (data.status === 'Completed' || data.status === 'Under Review') return true;
  if (data.completedAt) return true;
  return false;
}

export function canSignOffAssessment(assessment: {
  status?: AssessmentStatus | string;
  progressPct?: number;
  progress?: number;
}): boolean {
  const progress = assessment.progressPct ?? assessment.progress ?? 0;
  return (
    assessment.status === 'Under Review' ||
    assessment.status === 'Completed' ||
    progress > 0
  );
}

export function decisionClosesPortal(outcome: DecisionOutcome): boolean {
  return outcome === 'approved' || outcome === 'conditional' || outcome === 'rejected';
}

/** Terminal FastTrack outcomes. `remediate` is not terminal. */
export function isTerminalDecisionOutcome(outcome: unknown): boolean {
  return outcome === 'approved' || outcome === 'conditional' || outcome === 'rejected';
}

export function hasTerminalOrgDecision(assessment: {
  decisionOutcome?: unknown;
}): boolean {
  return isTerminalDecisionOutcome(assessment.decisionOutcome);
}

/**
 * After a "remediate" decision the vendor corrects and submits again: until then
 * the portal is open and the assessment is back with the vendor. The new submit
 * closes the portal, and the assessment waits for a review again (#481).
 * Rows that do not say whether the portal is open count as back with the vendor.
 */
export function isBackWithVendorForRemediation(assessment: {
  decisionOutcome?: unknown;
  portalOpen?: unknown;
}): boolean {
  return assessment.decisionOutcome === 'remediate' && assessment.portalOpen !== false;
}

/** Submitted again after a "remediate" decision: that decision was about the answers before (#481). */
export function isResubmittedAfterRemediation(assessment: {
  decisionOutcome?: unknown;
  portalOpen?: unknown;
}): boolean {
  return assessment.decisionOutcome === 'remediate' && assessment.portalOpen === false;
}

const DECISION_OUTCOMES: readonly DecisionOutcome[] = ['approved', 'conditional', 'remediate', 'rejected'];

/**
 * The outcome an org reviewer actually recorded, or null when no decision exists.
 * Reports must use this, never the reviewer's unsaved form selection: a pre-decision
 * export must not read as an approval (#124 finding, 2026-10-31). `remediate` counts
 * as recorded (it is non-terminal but still a decision on record).
 */
export function recordedDecisionOutcome(assessment: {
  decisionOutcome?: unknown;
  decidedAt?: unknown;
  portalOpen?: unknown;
}): DecisionOutcome | null {
  const outcome = assessment.decisionOutcome;
  if (isResubmittedAfterRemediation(assessment)) return null;
  if (!DECISION_OUTCOMES.includes(outcome as DecisionOutcome)) return null;
  if (typeof assessment.decidedAt !== 'string' || !assessment.decidedAt.trim()) return null;
  return outcome as DecisionOutcome;
}

export function nextReviewAtForDecision(
  outcome: DecisionOutcome,
  from: Date = new Date()
): string {
  const next = new Date(from.getTime());
  if (outcome === 'conditional') {
    next.setMonth(next.getMonth() + 6);
  } else {
    next.setFullYear(next.getFullYear() + 1);
  }
  return next.toISOString();
}

/**
 * The next-review date a recorded decision schedules. Shared by the vendor record
 * projection and the decision packet so they cannot disagree (#124 acceptance
 * finding 2: the packet printed decidedAt + 1 year while the vendor record had the
 * remediation due date). Remediate follows up at the remediation due date;
 * terminal outcomes schedule the periodic review.
 */
export function decisionNextReviewAt(input: {
  outcome: DecisionOutcome;
  decidedAt?: string | null;
  remediationDueAt?: string | null;
}): string {
  const closes = decisionClosesPortal(input.outcome);
  const followUp = closes ? null : normalizeRemediationDueAt(input.remediationDueAt);
  if (followUp) return followUp;
  const decided = input.decidedAt ? new Date(input.decidedAt) : new Date();
  return nextReviewAtForDecision(
    input.outcome,
    Number.isNaN(decided.getTime()) ? new Date() : decided
  );
}

export type VendorDecisionProjection = {
  residualRiskLevel: RiskLevel;
  nextReviewAt: string;
  lastAssessmentAt: string;
  updatedAt: string;
  assessmentStatus?: 'Completed';
};

/**
 * Vendor record fields written with every recorded decision (#124 journey findings 7–8):
 * nextReviewAt stayed null and updatedAt never moved after a decision.
 * The reviewer-recorded residualRiskLevel is the authoritative classification. riskScore is
 * deliberately NOT written: there is no validated quantitative scoring model yet, and a
 * fixed number per band would be false precision (owner decision 2026-10-31).
 * Terminal outcomes schedule the next periodic review; remediate schedules follow-up at the
 * remediation due date and leaves the vendor Under Review.
 */
export function buildVendorDecisionProjection(input: {
  outcome: DecisionOutcome;
  residualRiskLevel: RiskLevel;
  decidedAt: string;
  remediationDueAt?: string | null;
}): VendorDecisionProjection {
  const closes = decisionClosesPortal(input.outcome);
  const projection: VendorDecisionProjection = {
    residualRiskLevel: input.residualRiskLevel,
    nextReviewAt: decisionNextReviewAt(input),
    lastAssessmentAt: input.decidedAt,
    updatedAt: input.decidedAt,
  };
  if (closes) projection.assessmentStatus = 'Completed';
  return projection;
}

export type OrgDecisionPatch = {
  decisionOutcome: DecisionOutcome;
  decisionNotes?: string | null;
  decidedAt: string;
  decidedBy: string;
  /** Human-readable decider (name or email) for display; decidedBy stays the stable id. */
  decidedByName?: string;
  remediationOwner?: string | null;
  remediationDueAt?: string | null;
  residualRiskLevel: RiskLevel;
  status: 'Completed' | 'Under Review';
  progressPct?: number;
  progress?: number;
  portalOpen: boolean;
  completedAt?: string;
  /** Set to 'answers_only' when Approve relied on a written answer for a question without files (uploads off or on). */
  approvalBasis?: 'answers_only';
};

export function decisionRequiresRemediationPlan(outcome: DecisionOutcome): boolean {
  return outcome === 'conditional' || outcome === 'remediate';
}

export function normalizeRemediationDueAt(raw: string | undefined | null): string | null {
  const value = String(raw || '').trim();
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const parsed = new Date(`${value}T23:59:59.999Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) return null;
    return parsed.toISOString();
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

/**
 * Org FastTrack decision terminal.
 * approved / conditional / rejected → Completed + portal closed.
 * remediate → stays Under Review + portal open for follow-up.
 */
export function buildOrgDecisionPatch(input: {
  outcome: DecisionOutcome;
  decidedBy: string;
  decidedByName?: string;
  decisionNotes?: string;
  remediationOwner?: string;
  remediationDueAt?: string;
  residualRiskLevel: RiskLevel;
  nowIso?: string;
  /** Only honoured for an approved outcome. */
  approvalBasis?: 'answers_only';
}): OrgDecisionPatch {
  const decidedAt = input.nowIso || new Date().toISOString();
  const notes = input.decisionNotes?.trim();
  const closes = decisionClosesPortal(input.outcome);
  const requiresPlan = decisionRequiresRemediationPlan(input.outcome);
  const remediationOwner = input.remediationOwner?.trim();
  const remediationDueAt = normalizeRemediationDueAt(input.remediationDueAt);

  if (!input.residualRiskLevel) throw new Error('Residual risk level is required for every decision.');
  if (requiresPlan && (!notes || !remediationOwner || !remediationDueAt)) {
    throw new Error('Conditional/remediate decisions require notes, remediation owner, and due date.');
  }

  const patch: OrgDecisionPatch = closes
    ? {
        decisionOutcome: input.outcome,
        decidedAt,
        decidedBy: input.decidedBy,
        residualRiskLevel: input.residualRiskLevel,
        status: 'Completed',
        progressPct: 100,
        progress: 100,
        portalOpen: false,
        completedAt: decidedAt,
      }
    : {
        decisionOutcome: input.outcome,
        decidedAt,
        decidedBy: input.decidedBy,
        residualRiskLevel: input.residualRiskLevel,
        status: 'Under Review',
        portalOpen: true,
      };

  const decidedByName = input.decidedByName?.trim();
  if (decidedByName) patch.decidedByName = decidedByName;

  if (notes) patch.decisionNotes = notes;
  else if (closes) patch.decisionNotes = null;

  if (requiresPlan) {
    patch.remediationOwner = remediationOwner!;
    patch.remediationDueAt = remediationDueAt!;
  } else {
    patch.remediationOwner = null;
    patch.remediationDueAt = null;
  }
  if (input.outcome === 'approved' && input.approvalBasis === 'answers_only') {
    patch.approvalBasis = 'answers_only';
  }
  return patch;
}

export function decisionRequiresNotes(outcome: DecisionOutcome): boolean {
  return decisionRequiresRemediationPlan(outcome);
}

/**
 * Who recorded the decision, for display. Prefers the stored name; older decisions only
 * carry the decider's uid, which is resolved when it is the signed-in user.
 */
export function decidedByDisplay(
  assessment: { decidedBy?: string | null; decidedByName?: string | null },
  currentUser?: { uid?: string | null; label?: string | null } | null,
): string | undefined {
  if (assessment.decidedByName) return assessment.decidedByName;
  if (
    assessment.decidedBy &&
    currentUser?.uid &&
    currentUser.label &&
    assessment.decidedBy === currentUser.uid
  ) {
    return currentUser.label;
  }
  return assessment.decidedBy || undefined;
}
