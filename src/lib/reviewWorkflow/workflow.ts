/**
 * The workspace's own review workflow (#530): who may record a final decision,
 * when a second person must approve, and how long a review may take.
 *
 * Pure and shared by the server (which enforces it) and the browser (which only
 * explains it). Nothing here reads a clock or a database.
 */

export type DeciderRule = 'any_reviewer' | 'admins_only';
export type SecondApprovalRule = 'off' | 'high_risk' | 'always';

export type ReviewWorkflow = {
  /** Who may record approve, approve with conditions, or reject. */
  decider: DeciderRule;
  /** When a second person must confirm an approval before it is recorded. */
  secondApproval: SecondApprovalRule;
  /** Days a review may take after the vendor submits. 0 = no deadline. */
  reviewDays: number;
};

/** What every workspace has until an administrator changes it: today's behaviour. */
export const DEFAULT_REVIEW_WORKFLOW: ReviewWorkflow = Object.freeze({
  decider: 'any_reviewer',
  secondApproval: 'off',
  reviewDays: 0,
});

export const MAX_REVIEW_DAYS = 90;

export class WorkflowInputError extends Error {}

const DECIDERS: readonly DeciderRule[] = ['any_reviewer', 'admins_only'];
const SECOND: readonly SecondApprovalRule[] = ['off', 'high_risk', 'always'];

/** Reads what is stored defensively: anything unknown falls back to the default for that rule. */
export function workflowOf(raw: unknown): ReviewWorkflow {
  const doc = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const days = Number.isInteger(doc.reviewDays) ? (doc.reviewDays as number) : 0;
  return {
    decider: DECIDERS.includes(doc.decider as DeciderRule) ? (doc.decider as DeciderRule) : 'any_reviewer',
    secondApproval: SECOND.includes(doc.secondApproval as SecondApprovalRule)
      ? (doc.secondApproval as SecondApprovalRule)
      : 'off',
    reviewDays: days >= 1 && days <= MAX_REVIEW_DAYS ? days : 0,
  };
}

/** Strict reading of a request: an unknown value is refused, never guessed. */
export function parseWorkflowInput(raw: unknown): ReviewWorkflow {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new WorkflowInputError('The review workflow could not be read. Reload the page and try again.');
  }
  const doc = raw as Record<string, unknown>;
  if (!DECIDERS.includes(doc.decider as DeciderRule)) {
    throw new WorkflowInputError('Choose who may record a final decision.');
  }
  if (!SECOND.includes(doc.secondApproval as SecondApprovalRule)) {
    throw new WorkflowInputError('Choose when a second approval is needed.');
  }
  const days = doc.reviewDays;
  if (!Number.isInteger(days) || (days as number) < 0 || (days as number) > MAX_REVIEW_DAYS) {
    throw new WorkflowInputError(`The review deadline must be a whole number of days, at most ${MAX_REVIEW_DAYS}. Use 0 for no deadline.`);
  }
  return {
    decider: doc.decider as DeciderRule,
    secondApproval: doc.secondApproval as SecondApprovalRule,
    reviewDays: days as number,
  };
}

export function sameWorkflow(a: ReviewWorkflow, b: ReviewWorkflow): boolean {
  return a.decider === b.decider && a.secondApproval === b.secondApproval && a.reviewDays === b.reviewDays;
}

export function isDefaultWorkflow(w: ReviewWorkflow): boolean {
  return sameWorkflow(w, DEFAULT_REVIEW_WORKFLOW);
}

/** Approve, approve with conditions, reject. "Send back for corrections" is not final. */
export function isFinalOutcome(outcome: string): boolean {
  return outcome === 'approved' || outcome === 'conditional' || outcome === 'rejected';
}

/** Only accepting a vendor can need a second person; refusing or sending back never does. */
export function isAcceptingOutcome(outcome: string): boolean {
  return outcome === 'approved' || outcome === 'conditional';
}

export function isHighRiskLevel(level: unknown): boolean {
  const v = typeof level === 'string' ? level.trim().toLowerCase() : '';
  return v === 'high' || v === 'critical';
}

/**
 * How many people who may decide a workspace needs for its workflow to work.
 * A second approval needs two; otherwise one.
 */
export function decidersNeeded(w: ReviewWorkflow): number {
  return w.secondApproval === 'off' ? 1 : 2;
}

/** The first approval that waits for a second person, as far as the rules need it. */
export type StandingApproval = {
  status: string;
  cycleToken: string;
  outcome: string;
  residualRiskLevel: string;
  requestedBy: string;
  /** The version of the rules the first approval was given under. */
  workflowVersion: number;
  remediationOwner: string;
  remediationDueAt: string;
  /** The first approver is partner staff, not a member of the workspace. */
  viaPartner?: boolean;
};

export type DecisionGate =
  /** The caller may not record this decision at all. */
  | { kind: 'refused'; message: string }
  /** Record the decision now. `confirms` is set when this is the second approval. */
  | { kind: 'record'; confirms: boolean }
  /** Keep this as the first approval and wait for a second person. */
  | { kind: 'request' }
  /** A second person is needed, but the vendor can still change the answers. */
  | { kind: 'not_yet'; message: string };

export const ANSWERS_STILL_OPEN_MESSAGE =
  'This approval needs a second person, and the vendor can still change the answers. Approve once the vendor has submitted, or send the questionnaire back or reject now.';

export const ADMINS_ONLY_MESSAGE =
  'In this workspace only an administrator records the final decision. You can still send the questionnaire back for corrections.';

/**
 * What the workflow says about one decision request.
 *
 * `standing` counts as the first approval only when it is still waiting, belongs
 * to the same round of answers, was given under the same version of the rules by
 * someone else who may still decide, and asks for the same outcome and residual
 * risk (and, with conditions, the same remediation owner and date). Anything else
 * is a new first approval.
 *
 * Both approvals need answers the vendor can no longer change, so the two people
 * approve the same thing. Partner staff may give one of the two approvals, not both.
 */
export function gateDecision(input: {
  workflow: ReviewWorkflow;
  outcome: string;
  residualRiskLevel: string;
  callerUid: string;
  callerIsAdmin: boolean;
  /** The vendor's criticality as stored on the vendor record, if any. */
  vendorCriticality?: unknown;
  cycleToken: string;
  /** The version of the rules in force now. */
  workflowVersion: number;
  /** False while the vendor can still change the answers (questionnaire not submitted, or reopened). */
  answersLocked: boolean;
  /** The remediation plan of this request; compared for "approve with conditions". */
  remediationOwner?: string;
  remediationDueAt?: string;
  standing?: StandingApproval | null;
  /** Whether the person who gave `standing` may still record this decision today. */
  firstApproverMayDecide?: boolean;
  /** The caller is partner staff acting in the client's workspace. */
  callerIsPartner?: boolean;
}): DecisionGate {
  const { workflow, outcome } = input;
  if (workflow.decider === 'admins_only' && isFinalOutcome(outcome) && !input.callerIsAdmin) {
    return { kind: 'refused', message: ADMINS_ONLY_MESSAGE };
  }
  if (!isAcceptingOutcome(outcome) || workflow.secondApproval === 'off') return { kind: 'record', confirms: false };
  const s = input.standing;
  // A first approval that still counts: waiting, for this round of answers, under the
  // rules in force, from someone who may still decide.
  const current =
    !!s &&
    s.status === 'pending' &&
    s.cycleToken === input.cycleToken &&
    s.workflowVersion === input.workflowVersion &&
    !!s.requestedBy &&
    input.firstApproverMayDecide === true;
  const needed =
    workflow.secondApproval === 'always' ||
    isHighRiskLevel(input.residualRiskLevel) ||
    isHighRiskLevel(input.vendorCriticality) ||
    // Someone already asked for a second person on these answers. Choosing a lower
    // risk now does not turn the approval into a one-person decision.
    current;
  if (!needed) return { kind: 'record', confirms: false };
  if (!input.answersLocked) return { kind: 'not_yet', message: ANSWERS_STILL_OPEN_MESSAGE };
  const samePlan =
    outcome !== 'conditional' ||
    (!!s &&
      s.remediationOwner === (input.remediationOwner || '') &&
      s.remediationDueAt === (input.remediationDueAt || ''));
  const confirms =
    current &&
    !!s &&
    s.outcome === outcome &&
    s.residualRiskLevel === input.residualRiskLevel &&
    samePlan &&
    s.requestedBy !== input.callerUid &&
    // At least one of the two is the workspace's own person: two people of a partner
    // firm do not approve a client's vendor between themselves.
    !(input.callerIsPartner === true && s.viaPartner === true);
  return confirms ? { kind: 'record', confirms: true } : { kind: 'request' };
}

/**
 * Names the round of answers a decision is about, the same way the decision's
 * journal entry does: a new submission starts a new round.
 */
export function reviewCycleToken(assessment: Record<string, unknown>): string {
  const snapshot =
    assessment.submittedSnapshot && typeof assessment.submittedSnapshot === 'object'
      ? (assessment.submittedSnapshot as Record<string, unknown>)
      : {};
  return String(
    snapshot.submittedAt ||
      assessment.correctionReopenedAt ||
      assessment.completedAt ||
      assessment.createdAt ||
      'initial',
  );
}

/**
 * Whether the vendor can no longer change the answers: the portal is shut. A record
 * from before the portal flag existed counts as shut once it was submitted.
 */
export function answersAreLocked(assessment: Record<string, unknown>): boolean {
  if (assessment.portalOpen === false) return true;
  if (assessment.portalOpen !== undefined && assessment.portalOpen !== null) return false;
  return assessment.status === 'Under Review' || assessment.status === 'Completed';
}

const DAY_MS = 86_400_000;

function toMs(value: unknown): number | null {
  if (typeof value === 'string' && value) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  if (value && typeof value === 'object' && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    const ms = (value as { toMillis: () => number }).toMillis();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

export type ReviewDeadline = {
  /** ISO time by which the review should be decided. */
  dueAt: string;
  overdue: boolean;
  /** Whole days left (0 on the last day), or whole days late when overdue. */
  days: number;
};

/**
 * The review deadline of one assessment, or null when there is none: no rule,
 * nothing submitted yet, a final decision already recorded, or back with the
 * vendor for corrections.
 */
export function reviewDeadline(input: {
  workflow: ReviewWorkflow;
  assessment: {
    submittedAt?: unknown;
    submittedSnapshot?: unknown;
    decisionOutcome?: unknown;
    portalOpen?: unknown;
  };
  nowMs: number;
}): ReviewDeadline | null {
  const days = input.workflow.reviewDays;
  if (!days) return null;
  const a = input.assessment;
  if (isFinalOutcome(String(a.decisionOutcome || ''))) return null;
  // Sent back and not submitted again: the vendor has the next step, not the reviewer.
  if (a.decisionOutcome === 'remediate' && a.portalOpen !== false) return null;
  const snapshot =
    a.submittedSnapshot && typeof a.submittedSnapshot === 'object' ? (a.submittedSnapshot as Record<string, unknown>) : {};
  const submittedMs = toMs(snapshot.submittedAt) ?? toMs(a.submittedAt);
  if (submittedMs === null) return null;
  const dueMs = submittedMs + days * DAY_MS;
  const overdue = input.nowMs > dueMs;
  return {
    dueAt: new Date(dueMs).toISOString(),
    overdue,
    days: Math.floor(Math.abs(dueMs - input.nowMs) / DAY_MS),
  };
}

/** One plain sentence per rule, for Settings and the review screen. Empty for the default. */
export function describeWorkflow(w: ReviewWorkflow): string[] {
  const lines: string[] = [];
  if (w.decider === 'admins_only') lines.push('Only administrators record the final decision.');
  if (w.secondApproval === 'high_risk') lines.push('Approving a high-risk vendor needs a second person.');
  if (w.secondApproval === 'always') lines.push('Every approval needs a second person.');
  if (w.reviewDays > 0) {
    lines.push(`Reviews should be decided within ${w.reviewDays} ${w.reviewDays === 1 ? 'day' : 'days'} after the vendor submits.`);
  }
  return lines;
}
