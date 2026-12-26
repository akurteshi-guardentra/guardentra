/**
 * Audit Lab readiness, computed from the organization's own vendor assessment data.
 *
 * Before this module the readiness scan sent risks, policies, incidents, connectors and
 * compliance rows to the AI and stored whatever score came back. Those modules are frozen
 * (featureFlags.ts), so a customer cannot fill them, and the vendor assessments that the
 * product actually collects were never read. The score was therefore an AI guess.
 *
 * Here the score, coverage, gaps and vendor status are deterministic and explainable:
 *  - control coverage = what vendors answered to each control of the selected pack
 *    (latest submitted assessment per vendor that includes that framework);
 *  - vendor coverage  = which active vendors have a submitted assessment for the pack;
 *  - hygiene          = overdue assessments, overdue reviews, decisions still pending and
 *                       overdue remediation tickets.
 * AI may add plain-language notes on top, but never changes these numbers.
 */
import { FRAMEWORK_PACKS, buildQuestionsForPackIds } from '../vendor/frameworkPacks';
import { isBackWithVendorForRemediation, isResubmittedAfterRemediation } from '../vendor/assessmentLifecycle';
import type { FrameworkId, RiskLevel } from '../vendor/types';

/** 'Not asked' = no submitted questionnaire contained the control (tier cap, older pack). */
export type CoverageStatus = 'Met' | 'Partial' | 'Gap' | 'Not asked';
export type GapPriority = 'High' | 'Medium' | 'Low';
export type ReadinessStatus = 'Ready' | 'Near Ready' | 'Not Ready';

export interface ReadinessAssessmentInput {
  id: string;
  vendorId?: string;
  vendorName?: string;
  frameworks?: string[];
  frameworkPackIds?: string[];
  status?: string;
  dueAt?: string;
  createdAt?: string;
  completedAt?: string;
  decisionOutcome?: string | null;
  portalOpen?: boolean;
  questions?: unknown[];
  answers?: Record<string, unknown>;
  submittedSnapshot?: { answers?: Record<string, unknown> } | null;
}

export interface ReadinessVendorInput {
  id: string;
  name?: string;
  status?: string;
  criticality?: string;
  impactLevel?: string;
  nextReviewAt?: string;
}

export interface ReadinessRemediationInput {
  status?: string;
  deadline?: string;
  dueDate?: string;
}

export interface ReadinessEvidenceGapInput {
  evidenceName?: string;
  reason?: string;
  priority?: string;
  vendorName?: string;
}

export interface ControlCoverageResult {
  id: string;
  name: string;
  category: string;
  status: CoverageStatus;
  evidenceHint: string;
  answered: number;
  yes: number;
  partial: number;
  no: number;
  notApplicable: number;
}

export interface EvidenceGapResult {
  evidenceName: string;
  reason: string;
  priority: GapPriority;
  source: 'assessment_answers' | 'evidence_reviews';
}

export type VendorCoverageState =
  | 'Assessed'
  | 'Awaiting decision'
  | 'In progress'
  | 'Overdue'
  | 'Not assessed';

export interface VendorCoverageResult {
  vendorId: string;
  vendorName: string;
  criticality: string;
  state: VendorCoverageState;
  decisionOutcome: string | null;
  answeredControls: number;
  gapControls: number;
}

export interface ReadinessMetrics {
  activeVendors: number;
  assessedVendors: number;
  inProgressVendors: number;
  notAssessedVendors: number;
  criticalUnassessed: number;
  pendingDecisions: number;
  remediateOrRejected: number;
  overdueAssessments: number;
  overdueReviews: number;
  openRemediations: number;
  overdueRemediations: number;
  totalControls: number;
  /** Controls not in any submitted questionnaire; left out of the coverage percentage. */
  notAskedControls: number;
  metControls: number;
  partialControls: number;
  gapControls: number;
  vendorCoveragePercent: number;
  hygienePercent: number;
  /** Weights this report was scored with (control part is 0 when nothing was measured). */
  scoreWeights: { controls: number; vendors: number; hygiene: number };
}

export interface ReadinessReport {
  framework: string;
  packId: string | null;
  readinessScore: number;
  coveragePercent: number;
  status: ReadinessStatus;
  redFlags: string[];
  recommendations: string[];
  controlCoverage: ControlCoverageResult[];
  evidenceGaps: EvidenceGapResult[];
  vendorCoverage: VendorCoverageResult[];
  metrics: ReadinessMetrics;
  /** Deterministic summary; the page may replace it with AI notes. */
  summary: string;
}

export interface ReadinessInput {
  framework: string;
  assessments: ReadinessAssessmentInput[];
  vendors: ReadinessVendorInput[];
  remediations?: ReadinessRemediationInput[];
  evidenceGaps?: ReadinessEvidenceGapInput[];
  now?: Date;
}

const SUBMITTED_STATUSES = new Set(['Completed', 'Under Review']);
const INACTIVE_VENDOR_STATUSES = new Set(['Archived', 'Terminated']);
const CLOSED_REMEDIATION_STATUSES = new Set(['Resolved', 'Closed']);
/** Cap on stored per-vendor rows so the report doc stays far below Firestore's 1 MiB limit. */
export const MAX_VENDOR_ROWS = 200;
const SEVERE: Set<string> = new Set<RiskLevel>(['Critical', 'High']);

/** Weights are fixed and documented on the page so a score can be explained to a customer. */
export const READINESS_WEIGHTS = { controls: 0.5, vendors: 0.3, hygiene: 0.2 } as const;
/** Highest score a report can get while no control has been measured (one below "Ready"). */
export const UNMEASURED_SCORE_CAP = 84;

export function packForDisplayName(displayName: string) {
  return (
    FRAMEWORK_PACKS.find((p) => p.displayName === displayName && p.status === 'current') ||
    FRAMEWORK_PACKS.find((p) => p.displayName === displayName) ||
    null
  );
}

function time(value: string | undefined): number {
  if (!value) return 0;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : 0;
}

function coversFramework(a: ReadinessAssessmentInput, frameworkId: FrameworkId): boolean {
  if ((a.frameworks || []).includes(frameworkId)) return true;
  return (a.frameworkPackIds || []).some((id) => id.split('@')[0] === frameworkId);
}

/** Map of controlKey -> answer for one assessment. Prefers the submitted snapshot. */
function answersByControl(a: ReadinessAssessmentInput): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const answers = a.submittedSnapshot?.answers || a.answers || {};
  for (const raw of a.questions || []) {
    const q = raw as { id?: string; controlKey?: string };
    if (!q || !q.id) continue;
    const key = q.controlKey || q.id;
    out.set(key, answers[q.id]);
  }
  return out;
}

function isAnswered(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return value !== undefined && value !== null && value !== '';
}

function pct(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.round((part / whole) * 100);
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function listNames(names: string[], max = 3): string {
  if (names.length <= max) return names.join(', ');
  return `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
}

/**
 * Weights used for one report. With no measured control the control part is dropped and
 * vendors/hygiene are scaled up in the same ratio (30:20 becomes 60:40).
 */
export function scoreWeights(controlsMeasured: boolean): { controls: number; vendors: number; hygiene: number } {
  if (controlsMeasured) return { ...READINESS_WEIGHTS };
  const rest = READINESS_WEIGHTS.vendors + READINESS_WEIGHTS.hygiene;
  return { controls: 0, vendors: READINESS_WEIGHTS.vendors / rest, hygiene: READINESS_WEIGHTS.hygiene / rest };
}

export function statusForScore(score: number): ReadinessStatus {
  if (score >= 85) return 'Ready';
  if (score >= 60) return 'Near Ready';
  return 'Not Ready';
}

export function computeReadiness(input: ReadinessInput): ReadinessReport {
  const now = (input.now || new Date()).getTime();
  const pack = packForDisplayName(input.framework);
  // Only Yes/No/Partially/N/A questions measure a control. Single/multiple-choice items
  // are company-profile facts with no pass/fail, so they would inflate coverage.
  const controls = pack
    ? buildQuestionsForPackIds([pack.packId]).filter((q) => q.type === 'yesno')
    : [];

  const activeVendors = input.vendors.filter((v) => !INACTIVE_VENDOR_STATUSES.has(v.status || ''));
  const vendorById = new Map(activeVendors.map((v) => [v.id, v]));

  // Latest assessment per active vendor for this framework: a submitted one wins over
  // a newer draft, because only submitted answers are evidence.
  const relevant = pack
    ? input.assessments.filter((a) => a.vendorId && vendorById.has(a.vendorId) && coversFramework(a, pack.frameworkId))
    : [];
  const latestSubmitted = new Map<string, ReadinessAssessmentInput>();
  const latestOpen = new Map<string, ReadinessAssessmentInput>();
  for (const a of relevant) {
    const vendorId = a.vendorId as string;
    // An assessment reopened for correction goes back to In Progress but keeps its
    // submitted snapshot; that snapshot is still the last submitted evidence.
    const submitted =
      SUBMITTED_STATUSES.has(a.status || '') ||
      isBackWithVendorForRemediation(a) ||
      Boolean(a.submittedSnapshot && a.submittedSnapshot.answers);
    const target = submitted ? latestSubmitted : latestOpen;
    const prev = target.get(vendorId);
    const stamp = (x: ReadinessAssessmentInput) => time(x.completedAt) || time(x.createdAt);
    if (!prev || stamp(a) > stamp(prev)) target.set(vendorId, a);
  }

  // Control coverage across vendors with submitted answers.
  const vendorAnswers = [...latestSubmitted.entries()].map(([vendorId, a]) => ({
    vendorId,
    vendorName: vendorById.get(vendorId)?.name || a.vendorName || 'Vendor',
    critical: SEVERE.has(vendorById.get(vendorId)?.criticality || ''),
    answers: answersByControl(a),
  }));
  const vendorGapCount = new Map<string, number>();
  const vendorAnsweredCount = new Map<string, number>();

  const controlCoverage: ControlCoverageResult[] = [];
  const answerGaps: EvidenceGapResult[] = [];
  for (const control of controls) {
    let yes = 0;
    let partial = 0;
    let no = 0;
    let na = 0;
    let other = 0;
    let unanswered = 0;
    let asked = 0;
    const noVendors: string[] = [];
    const partialVendors: string[] = [];
    let criticalNo = false;
    for (const v of vendorAnswers) {
      if (!v.answers.has(control.controlKey)) continue; // not in that vendor's questionnaire
      asked += 1;
      const value = v.answers.get(control.controlKey);
      if (!isAnswered(value)) {
        unanswered += 1;
        continue;
      }
      vendorAnsweredCount.set(v.vendorId, (vendorAnsweredCount.get(v.vendorId) || 0) + 1);
      if (value === 'Yes') yes += 1;
      else if (value === 'Not Applicable') na += 1;
      else if (value === 'Partially') {
        partial += 1;
        partialVendors.push(v.vendorName);
      } else if (value === 'No') {
        no += 1;
        noVendors.push(v.vendorName);
        if (v.critical) criticalNo = true;
        vendorGapCount.set(v.vendorId, (vendorGapCount.get(v.vendorId) || 0) + 1);
      } else other += 1; // single/multiple choice answers count as answered
    }
    const answered = yes + partial + no + na + other;

    let status: CoverageStatus;
    let evidenceHint: string;
    if (vendorAnswers.length > 0 && asked === 0) {
      status = 'Not asked';
      evidenceHint = 'Not in any submitted questionnaire (for example a shorter tier or older pack version).';
    } else if (answered === 0) {
      status = 'Gap';
      evidenceHint =
        vendorAnswers.length === 0
          ? 'No submitted vendor assessment covers this control yet.'
          : 'No vendor has answered this control yet.';
    } else if (no > 0) {
      status = 'Gap';
      evidenceHint = `Answered "No" by ${listNames(noVendors)}.`;
    } else if (partial > 0 || unanswered > 0) {
      status = 'Partial';
      evidenceHint =
        partial > 0
          ? `Partially met by ${listNames(partialVendors)}.`
          : `${plural(unanswered, 'vendor')} left this unanswered.`;
    } else {
      status = 'Met';
      evidenceHint = `Met by ${plural(answered, 'vendor')}${na ? ` (${na} not applicable)` : ''}.`;
    }

    controlCoverage.push({
      id: control.controlKey,
      name: control.question,
      category: control.category,
      status,
      evidenceHint,
      answered,
      yes,
      partial,
      no,
      notApplicable: na,
    });

    if (no > 0) {
      answerGaps.push({
        evidenceName: control.question,
        reason: `${listNames(noVendors)} answered "No" (${control.category}).`,
        priority: criticalNo ? 'High' : 'Medium',
        source: 'assessment_answers',
      });
    }
  }

  const rank: Record<CoverageStatus, number> = { Gap: 0, Partial: 1, 'Not asked': 2, Met: 3 };
  controlCoverage.sort((a, b) => rank[a.status] - rank[b.status]);

  const metControls = controlCoverage.filter((c) => c.status === 'Met').length;
  const partialControls = controlCoverage.filter((c) => c.status === 'Partial').length;
  const gapControls = controlCoverage.filter((c) => c.status === 'Gap').length;
  const notAskedControls = controlCoverage.filter((c) => c.status === 'Not asked').length;
  const measured = controls.length - notAskedControls;
  const coveragePercent = measured > 0
    ? Math.round(((metControls + partialControls * 0.5) / measured) * 100)
    : 0;

  // Vendor coverage.
  const vendorCoverage: VendorCoverageResult[] = [];
  let pendingDecisions = 0;
  let remediateOrRejected = 0;
  let overdueAssessments = 0;
  let criticalUnassessed = 0;
  const criticalUnassessedNames: string[] = [];
  for (const v of activeVendors) {
    const submitted = latestSubmitted.get(v.id);
    const open = latestOpen.get(v.id);
    const openIsNewer = open && (!submitted || time(open.createdAt) > time(submitted.completedAt || submitted.createdAt));
    let state: VendorCoverageState;
    if (submitted) {
      // Submitted again after a "remediate" decision: the new answers wait for a decision.
      const resubmitted = isResubmittedAfterRemediation(submitted);
      const decided = Boolean(submitted.decisionOutcome) && !resubmitted;
      state = decided ? 'Assessed' : 'Awaiting decision';
      if (!decided) pendingDecisions += 1;
      if ((submitted.decisionOutcome === 'remediate' && !resubmitted) || submitted.decisionOutcome === 'rejected') {
        remediateOrRejected += 1;
      }
    } else if (open) {
      const overdue = Boolean(open.dueAt) && time(open.dueAt) < now;
      state = overdue ? 'Overdue' : 'In progress';
    } else {
      state = 'Not assessed';
    }
    if (openIsNewer && open?.dueAt && time(open.dueAt) < now) overdueAssessments += 1;
    if (!submitted && SEVERE.has(v.criticality || '')) {
      criticalUnassessed += 1;
      criticalUnassessedNames.push(v.name || 'Vendor');
    }
    vendorCoverage.push({
      vendorId: v.id,
      vendorName: v.name || 'Vendor',
      criticality: v.criticality || 'Unrated',
      state,
      // A "remediate" decision was about the answers before the new submission.
      decisionOutcome: (submitted && !isResubmittedAfterRemediation(submitted) && submitted.decisionOutcome) || null,
      answeredControls: vendorAnsweredCount.get(v.id) || 0,
      gapControls: vendorGapCount.get(v.id) || 0,
    });
  }
  const stateRank: Record<VendorCoverageState, number> = {
    Overdue: 0,
    'Not assessed': 1,
    'In progress': 2,
    'Awaiting decision': 3,
    Assessed: 4,
  };
  vendorCoverage.sort(
    (a, b) => stateRank[a.state] - stateRank[b.state] || a.vendorName.localeCompare(b.vendorName)
  );

  const assessedVendors = latestSubmitted.size;
  const inProgressVendors = vendorCoverage.filter((v) => v.state === 'In progress' || v.state === 'Overdue').length;
  const notAssessedVendors = vendorCoverage.filter((v) => v.state === 'Not assessed').length;
  const overdueReviews = activeVendors.filter((v) => v.nextReviewAt && time(v.nextReviewAt) < now).length;

  const remediations = input.remediations || [];
  const openRems = remediations.filter((r) => !CLOSED_REMEDIATION_STATUSES.has(r.status || ''));
  const overdueRemediations = openRems.filter((r) => {
    const due = r.deadline || r.dueDate;
    return Boolean(due) && time(due) > 0 && time(due) < now;
  }).length;

  // Weighted score. Critical/High vendors count double in vendor coverage.
  const weight = (v: ReadinessVendorInput) => (SEVERE.has(v.criticality || '') ? 2 : 1);
  const totalWeight = activeVendors.reduce((s, v) => s + weight(v), 0);
  const assessedWeight = activeVendors.reduce((s, v) => s + (latestSubmitted.has(v.id) ? weight(v) : 0), 0);
  const vendorCoveragePercent = pct(assessedWeight, totalWeight);
  const hygieneIssues = overdueAssessments + overdueReviews + pendingDecisions + overdueRemediations;
  const hygienePercent =
    activeVendors.length === 0
      ? 0
      : Math.round(100 * (1 - Math.min(1, hygieneIssues / activeVendors.length)));
  // When no pack control was in any submitted questionnaire, control coverage is unknown,
  // not zero. It is then left out of the score and the other two parts keep their ratio.
  const controlsMeasured = measured > 0;
  // A framework without a pack has no controls at all and scores 0 below; keep the normal weights there.
  const weights = scoreWeights(controlsMeasured || controls.length === 0);
  const rawScore =
    activeVendors.length === 0 || controls.length === 0
      ? 0
      : Math.round(
          coveragePercent * weights.controls +
            vendorCoveragePercent * weights.vendors +
            hygienePercent * weights.hygiene
        );
  // Without a single measured control the report can never read "Ready": the score stops
  // just below the Ready line, so every screen that shows the number agrees with the status.
  const scoreCapped = !controlsMeasured && controls.length > 0 && rawScore > UNMEASURED_SCORE_CAP;
  const readinessScore = scoreCapped ? UNMEASURED_SCORE_CAP : rawScore;
  const status = statusForScore(readinessScore);

  // Evidence gaps: control "No" answers first, then evidence-review gaps.
  const reviewGaps: EvidenceGapResult[] = (input.evidenceGaps || [])
    .filter((g) => g && g.evidenceName)
    .map((g) => ({
      evidenceName: String(g.evidenceName),
      reason: g.reason || `Vendor evidence gap (${g.vendorName || 'vendor'})`,
      priority: g.priority === 'High' || g.priority === 'Low' ? g.priority : 'Medium',
      source: 'evidence_reviews' as const,
    }));
  const prio: Record<GapPriority, number> = { High: 0, Medium: 1, Low: 2 };
  const evidenceGaps = [...answerGaps, ...reviewGaps]
    .sort((a, b) => prio[a.priority] - prio[b.priority])
    .slice(0, 40);

  const redFlags: string[] = [];
  const recommendations: string[] = [];
  if (!pack) {
    redFlags.push(`"${input.framework}" is not a shipped Guardentra assessment pack, so no controls could be checked.`);
  }
  if (activeVendors.length === 0) {
    redFlags.push('No active vendors yet, so there is nothing to measure.');
    recommendations.push('Add your vendors in Vendors, then send each one an assessment.');
  }
  if (criticalUnassessed > 0) {
    redFlags.push(
      `${plural(criticalUnassessed, 'Critical/High vendor')} with no submitted ${input.framework} assessment: ${listNames(criticalUnassessedNames)}.`
    );
    recommendations.push(`Send a ${input.framework} assessment to ${listNames(criticalUnassessedNames)} first.`);
  }
  // Vendors with nothing sent at all, apart from the Critical/High ones named above.
  // (A Critical/High vendor with an open assessment is "unassessed" but not in this group.)
  const restNotAssessed = vendorCoverage.filter(
    (v) => v.state === 'Not assessed' && !SEVERE.has(v.criticality || '')
  ).length;
  if (restNotAssessed > 0) {
    const who = plural(restNotAssessed, criticalUnassessed > 0 ? 'other vendor' : 'vendor');
    recommendations.push(
      `Send a ${input.framework} assessment to the ${who} that ${restNotAssessed === 1 ? 'has' : 'have'} none.`
    );
  }
  if (overdueAssessments > 0) {
    redFlags.push(`${plural(overdueAssessments, 'assessment')} past the due date.`);
    recommendations.push('Remind vendors with overdue assessments, or extend the due date in Assessments.');
  }
  if (pendingDecisions > 0) {
    redFlags.push(`${plural(pendingDecisions, 'submitted assessment')} still waiting for a decision.`);
    recommendations.push('Record a decision (approve, conditional, remediate or reject) on each submitted assessment.');
  }
  if (gapControls > 0 && assessedVendors > 0) {
    const worst = controlCoverage.filter((c) => c.status === 'Gap' && c.no > 0).slice(0, 3);
    if (worst.length) {
      redFlags.push(`Controls answered "No": ${worst.map((c) => c.name).join(' | ')}`);
    }
    recommendations.push('Open a remediation ticket for each control answered "No" (use the ticket button next to each gap).');
  }
  if (remediateOrRejected > 0) {
    redFlags.push(`${plural(remediateOrRejected, 'vendor')} decided as remediate or rejected.`);
  }
  if (overdueReviews > 0) {
    redFlags.push(`${plural(overdueReviews, 'vendor')} past the scheduled review date.`);
    recommendations.push('Re-assess vendors whose review date has passed.');
  }
  if (overdueRemediations > 0) {
    redFlags.push(`${plural(overdueRemediations, 'remediation ticket')} past the deadline.`);
    recommendations.push('Follow up overdue remediation tickets in the Remediation tab.');
  }
  if (!controlsMeasured && controls.length > 0 && activeVendors.length > 0) {
    redFlags.push(
      `No submitted questionnaire contains the ${input.framework} controls yet, so control coverage is not measured and is left out of the score.`
    );
  }
  if (redFlags.length === 0 && activeVendors.length > 0) {
    recommendations.push('Keep vendor reviews on schedule and re-run this scan after each new assessment.');
  }

  const summary =
    activeVendors.length === 0
      ? `No active vendors yet. Add vendors and send ${input.framework} assessments to measure readiness.`
      : `${assessedVendors} of ${activeVendors.length} active vendors have a submitted ${input.framework} assessment. ` +
        `${metControls} of ${controls.length} controls are met, ${partialControls} partial and ${gapControls} open` +
        `${notAskedControls ? ` (${notAskedControls} not asked, left out of coverage)` : ''}. ` +
        (controlsMeasured
          ? `Score = ${Math.round(weights.controls * 100)}% control coverage (${coveragePercent}%) + `
          : 'Control coverage is not measured yet, so it is left out of the score. Score = ') +
        `${Math.round(weights.vendors * 100)}% vendor coverage (${vendorCoveragePercent}%) + ` +
        `${Math.round(weights.hygiene * 100)}% follow-up hygiene (${hygienePercent}%). ` +
        (scoreCapped ? `The score stops at ${UNMEASURED_SCORE_CAP}% until at least one control is measured. ` : '') +
        'This is a Guardentra readiness estimate from your own assessment data, not an audit opinion.';

  return {
    framework: input.framework,
    packId: pack?.packId ?? null,
    readinessScore,
    coveragePercent,
    status,
    redFlags,
    recommendations,
    controlCoverage,
    evidenceGaps,
    vendorCoverage: vendorCoverage.slice(0, MAX_VENDOR_ROWS),
    metrics: {
      activeVendors: activeVendors.length,
      assessedVendors,
      inProgressVendors,
      notAssessedVendors,
      criticalUnassessed,
      pendingDecisions,
      remediateOrRejected,
      overdueAssessments,
      overdueReviews,
      openRemediations: openRems.length,
      overdueRemediations,
      totalControls: controls.length,
      notAskedControls,
      metControls,
      partialControls,
      gapControls,
      vendorCoveragePercent,
      hygienePercent,
      scoreWeights: weights,
    },
    summary,
  };
}

/**
 * Compact facts for the optional AI notes: counts and control names only. No vendor
 * names, answer comments or contact data (red flags name vendors, so they stay out).
 */
export function readinessFactsForAi(report: ReadinessReport): string {
  const controlsMeasured = report.metrics.totalControls > report.metrics.notAskedControls;
  return JSON.stringify({
    framework: report.framework,
    readinessScore: report.readinessScore,
    // Unknown is sent as null so the notes never call it "0% coverage".
    coveragePercent: controlsMeasured ? report.coveragePercent : null,
    controlsMeasured,
    status: report.status,
    metrics: report.metrics,
    openControls: report.controlCoverage
      .filter((c) => c.status !== 'Met')
      .slice(0, 15)
      .map((c) => ({ control: c.name, category: c.category, status: c.status })),
  });
}

/** Firestore rejects undefined values; strip them recursively before a write. */
export function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => stripUndefined(v)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[k] = stripUndefined(v);
    }
    return out as T;
  }
  return value;
}
