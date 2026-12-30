/**
 * Analytics for the Reports page and the executive report.
 *
 * Everything here is a count or a difference of stored dates on rows the signed-in
 * team can already read (vendors and assessments). Nothing is scored, estimated or
 * written by AI. A value that the stored rows cannot support is null, never 0.
 *
 * Dates used: sentAt (invitation sent), submittedSnapshot.submittedAt / completedAt
 * (vendor submitted), decidedAt (latest recorded decision). An assessment keeps
 * only its latest decision, so an earlier "send back" that was later replaced is
 * not counted twice.
 *
 * How a questionnaire is counted, so the numbers hold through a "sent back for
 * fixes" round and match the Dashboard and the weekly email:
 * - Answered: once, at the vendor's first submit. A later submit after a send-back
 *   replaces submittedSnapshot.submittedAt and keeps the earlier rounds in
 *   submittedSnapshot.earlierSubmissions; the first of those is the answer.
 *   Time to answer and "on time" are measured to that first submit.
 * - Decided: the stored decisionOutcome with its decidedAt, also while the vendor
 *   has since submitted again (the decision was made and stays made).
 *   Time to decide runs from the latest submit before the decision.
 * - Older rows have no submit time of the vendor's own, only completedAt, which a
 *   closing decision moves to the decision time. Such a row counts as answered
 *   only while completedAt is not the decision time, and is never timed.
 * - An empty assessment that was archived is stored as Completed and "rejected";
 *   nobody answered or decided it, so it is not counted at all.
 */
import { assessmentDueDay } from '../vendor/dueDate';
import { isBackWithVendorForRemediation } from '../vendor/assessmentLifecycle';
import { reviewDueState } from '../vendor/reviewDue';
import { MATRIX_COLUMNS, RISK_ORDER, deriveRiskMatrix, type RiskMatrix } from '../dashboardOverview';
import type { RiskLevel } from '../vendor/types';

type Row = Record<string, unknown> & {
  id: string;
  status?: unknown;
  archivedAt?: unknown;
  nextReviewAt?: unknown;
  dueDate?: unknown;
  dueAt?: unknown;
};

const DAY_MS = 86_400_000;

/** An empty assessment closed with a reason: stored as Completed with archivedAt. */
export function isArchivedAssessment(row: { status?: unknown; archivedAt?: unknown }): boolean {
  return row.status === 'Archived' || Boolean(row.archivedAt);
}
const RISK_LEVELS = new Set<string>(RISK_ORDER);

export const REPORT_PERIODS = [
  { id: '30d', label: 'Last 30 days', days: 30, months: 3 },
  { id: '90d', label: 'Last 90 days', days: 90, months: 6 },
  { id: '12m', label: 'Last 12 months', days: 365, months: 12 },
] as const;
export type ReportPeriodId = (typeof REPORT_PERIODS)[number]['id'];
export const DEFAULT_REPORT_PERIOD: ReportPeriodId = '90d';

export function reportPeriod(id: unknown) {
  return REPORT_PERIODS.find((p) => p.id === id) ?? REPORT_PERIODS.find((p) => p.id === DEFAULT_REPORT_PERIOD)!;
}

export const OUTCOME_ORDER = ['approved', 'conditional', 'remediate', 'rejected'] as const;
export type Outcome = (typeof OUTCOME_ORDER)[number];
export const OUTCOME_LABELS: Record<Outcome, string> = {
  approved: 'Approved',
  conditional: 'Approved with conditions',
  remediate: 'Sent back for fixes',
  rejected: 'Rejected',
};

/** A count in the chosen period beside the same count in the period just before it. */
export type PeriodCount = { now: number; before: number };

export type MonthPoint = {
  /** YYYY-MM (UTC). */
  month: string;
  /** "Oct 2026". */
  label: string;
  sent: number;
  submitted: number;
  decided: number;
};

export type CategoryRisk = {
  category: string;
  /** Counts in MATRIX_COLUMNS order: Not reviewed, Critical, High, Medium, Low. */
  counts: number[];
  total: number;
};

export type VendorLine = {
  id: string;
  name: string;
  category: string;
  criticality: string;
  residual: string;
  /** YYYY-MM-DD or ''. */
  nextReview: string;
};

export type OpenLine = {
  id: string;
  vendorName: string;
  status: string;
  /** YYYY-MM-DD or ''. */
  dueDay: string;
  daysLate: number;
};

export type ReportAnalytics = {
  period: { id: ReportPeriodId; label: string; from: string; to: string };
  vendors: {
    active: number;
    /** Active vendors with a residual risk recorded by a reviewer. */
    reviewed: number;
    /** reviewed / active as a whole percentage; null with no active vendors. */
    coveragePct: number | null;
    /** Recorded residual risk Critical or High. */
    highResidual: number;
    /** Critical or High importance with no recorded review result. */
    importantNotReviewed: number;
    /**
     * Next review date has arrived and no assessment is under way (same rule as the Dashboard).
     * Null when the rows read may be incomplete: a missing open assessment would make a vendor look due.
     */
    reviewOverdue: number | null;
    added: PeriodCount;
  };
  flow: {
    sent: PeriodCount;
    submitted: PeriodCount;
    decided: PeriodCount;
    /** Median whole days from sent to submitted, for questionnaires submitted in the period. */
    medianDaysToAnswer: number | null;
    /** Median whole days from submitted to decision, for decisions recorded in the period. */
    medianDaysToDecision: number | null;
    /** Share submitted on or before the due day, of those submitted in the period that had one. */
    onTimePct: number | null;
    onTimeBase: number;
  };
  open: {
    /** With the vendor now (sent or in progress, including sent back for fixes). */
    withVendor: number;
    waitingForReview: number;
    overdue: number;
    /** Late questionnaires, most days late first. */
    lateList: OpenLine[];
  };
  months: MonthPoint[];
  outcomes: { outcome: Outcome; label: string; count: number }[];
  outcomeTotal: number;
  matrix: RiskMatrix;
  categories: CategoryRisk[];
  /** Vendors with a recorded Critical or High residual risk, Critical first. */
  highRiskVendors: VendorLine[];
  /** Assessments started in the period, by assessment pack id, most used first. */
  frameworks: { id: string; count: number }[];
};

function timeOf(value: unknown): number | null {
  // ISO strings from the app; a Firestore Timestamp on older seeded rows.
  const stamp = value as { toMillis?: unknown } | null;
  if (stamp && typeof stamp === 'object' && typeof stamp.toMillis === 'function') {
    const ms = Number(stamp.toMillis());
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Every time the vendor submitted, oldest first, from the frozen snapshot and the
 * rounds it replaced. Empty for a row that has no submit time of the vendor's own.
 */
export function submitTimesOf(row: Record<string, unknown>): number[] {
  const snapshot = row.submittedSnapshot as { submittedAt?: unknown; earlierSubmissions?: unknown } | null | undefined;
  if (!snapshot || typeof snapshot !== 'object') return [];
  const earlier = Array.isArray(snapshot.earlierSubmissions) ? snapshot.earlierSubmissions : [];
  return [...earlier.map((e) => timeOf((e as { submittedAt?: unknown } | null)?.submittedAt)), timeOf(snapshot.submittedAt)]
    .filter((ms): ms is number => ms !== null)
    .sort((a, b) => a - b);
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function wholeDays(fromMs: number, toMs: number): number {
  return Math.max(0, Math.round((toMs - fromMs) / DAY_MS));
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function monthKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 7);
}

/** The last `count` calendar months ending with the month of `nowMs` (UTC), oldest first. */
export function recentMonths(nowMs: number, count: number): { month: string; label: string }[] {
  const now = new Date(nowMs);
  const out: { month: string; label: string }[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push({ month: d.toISOString().slice(0, 7), label: `${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCFullYear()}` });
  }
  return out;
}

export function deriveReportAnalytics(
  assessments: Row[],
  vendors: Row[],
  periodId: ReportPeriodId,
  nowMs: number = Date.now(),
  /** False when a read hit its row limit. */
  complete: boolean = true,
): ReportAnalytics {
  const period = reportPeriod(periodId);
  const from = nowMs - period.days * DAY_MS;
  const before = from - period.days * DAY_MS;
  const today = new Date(nowMs).toISOString().slice(0, 10);

  const count = (): PeriodCount => ({ now: 0, before: 0 });
  const bump = (c: PeriodCount, ms: number | null) => {
    if (ms === null || ms > nowMs) return false;
    if (ms >= from) {
      c.now += 1;
      return true;
    }
    if (ms >= before) c.before += 1;
    return false;
  };

  const months = recentMonths(nowMs, period.months).map((m) => ({ ...m, sent: 0, submitted: 0, decided: 0 }));
  const monthIndex = new Map(months.map((m, i) => [m.month, i]));
  const addMonth = (ms: number | null, key: 'sent' | 'submitted' | 'decided') => {
    if (ms === null || ms > nowMs) return;
    const i = monthIndex.get(monthKey(ms));
    if (i !== undefined) months[i][key] += 1;
  };

  const sent = count();
  const submitted = count();
  const decided = count();
  const answerDays: number[] = [];
  const decisionDays: number[] = [];
  let onTime = 0;
  let onTimeBase = 0;
  const outcomeCounts = new Map<Outcome, number>();
  const frameworkCounts = new Map<string, number>();
  let withVendor = 0;
  let waitingForReview = 0;
  const lateList: OpenLine[] = [];

  const liveAssessments = assessments.filter((row) => !isArchivedAssessment(row));
  const byVendorId = new Map<string, Row[]>();
  for (const row of liveAssessments) {
    if (typeof row.vendorId !== 'string' || !row.vendorId) continue;
    const list = byVendorId.get(row.vendorId);
    if (list) list.push(row);
    else byVendorId.set(row.vendorId, [row]);
  }

  for (const row of liveAssessments) {
    const sentMs = timeOf(row.sentAt);
    const submits = submitTimesOf(row);
    const storedOutcome = OUTCOME_ORDER.includes(row.decisionOutcome as Outcome) ? (row.decisionOutcome as Outcome) : null;
    const decidedMs = storedOutcome ? timeOf(row.decidedAt) : null;
    const outcome = decidedMs === null ? null : storedOutcome;
    // The answer is the vendor's first submit. Without one, completedAt is the
    // submit time only while a decision has not moved it.
    const completedMs = timeOf(row.completedAt);
    const submittedMs = submits.length ? submits[0] : completedMs !== null && completedMs !== decidedMs ? completedMs : null;
    const timed = submits.length > 0;
    const dueDay = assessmentDueDay(row);
    const status = text(row.status, 'Sent');

    addMonth(sentMs, 'sent');
    addMonth(submittedMs, 'submitted');
    addMonth(decidedMs, 'decided');

    if (bump(sent, sentMs)) {
      const ids = Array.isArray(row.frameworks) ? (row.frameworks as unknown[]) : [];
      for (const id of ids) {
        if (typeof id === 'string' && id) frameworkCounts.set(id, (frameworkCounts.get(id) || 0) + 1);
      }
    }
    if (bump(submitted, submittedMs) && timed) {
      if (sentMs !== null && sentMs <= (submittedMs as number)) answerDays.push(wholeDays(sentMs, submittedMs as number));
      if (dueDay) {
        onTimeBase += 1;
        if (new Date(submittedMs as number).toISOString().slice(0, 10) <= dueDay) onTime += 1;
      }
    }
    if (bump(decided, decidedMs)) {
      outcomeCounts.set(outcome as Outcome, (outcomeCounts.get(outcome as Outcome) || 0) + 1);
      // From the answers the decision was about: the latest submit before it.
      const basis = submits.filter((ms) => ms <= (decidedMs as number)).pop();
      if (basis !== undefined) decisionDays.push(wholeDays(basis, decidedMs as number));
    }

    if (status === 'Completed') continue;
    // "Sent back for fixes" keeps the status Under Review until the vendor edits again,
    // but the questionnaire is with the vendor and its first due date no longer applies.
    if (isBackWithVendorForRemediation(row as never)) {
      withVendor += 1;
      continue;
    }
    if (status === 'Under Review') {
      waitingForReview += 1;
      continue;
    }
    if (status !== 'Not Started') withVendor += 1;
    if (dueDay && dueDay < today) {
      lateList.push({
        id: row.id,
        vendorName: text(row.vendorName, 'Vendor'),
        status,
        dueDay,
        daysLate: wholeDays(Date.parse(`${dueDay}T00:00:00.000Z`), Date.parse(`${today}T00:00:00.000Z`)),
      });
    }
  }
  lateList.sort((a, b) => b.daysLate - a.daysLate || a.vendorName.localeCompare(b.vendorName));

  const activeVendors = vendors.filter((v) => v.status !== 'Archived');
  const added = count();
  let reviewed = 0;
  let highResidual = 0;
  let reviewOverdue = 0;
  const byCategory = new Map<string, number[]>();
  const highRiskVendors: VendorLine[] = [];
  for (const v of activeVendors) {
    bump(added, timeOf(v.createdAt));
    const residual = RISK_LEVELS.has(v.residualRiskLevel as string) ? (v.residualRiskLevel as RiskLevel) : null;
    if (residual) reviewed += 1;
    // The same rule as the Dashboard and the reminder: not for a vendor that has
    // ended, and not while a new assessment is already under way.
    if (complete && reviewDueState(v, byVendorId.get(v.id), nowMs) === 'due') reviewOverdue += 1;
    const category = text(v.category, 'No category');
    const counts = byCategory.get(category) ?? MATRIX_COLUMNS.map(() => 0);
    counts[MATRIX_COLUMNS.indexOf(residual ?? 'Not reviewed')] += 1;
    byCategory.set(category, counts);
    if (residual === 'Critical' || residual === 'High') {
      highResidual += 1;
      highRiskVendors.push({
        id: v.id,
        name: text(v.name, 'Vendor'),
        category,
        criticality: text(v.criticality, '-'),
        residual,
        nextReview: text(v.nextReviewAt).slice(0, 10),
      });
    }
  }
  highRiskVendors.sort(
    (a, b) =>
      RISK_ORDER.indexOf(a.residual as RiskLevel) - RISK_ORDER.indexOf(b.residual as RiskLevel) ||
      a.name.localeCompare(b.name),
  );
  const matrix = deriveRiskMatrix(activeVendors as never);
  const outcomes = OUTCOME_ORDER.map((outcome) => ({
    outcome,
    label: OUTCOME_LABELS[outcome],
    count: outcomeCounts.get(outcome) || 0,
  }));

  return {
    period: {
      id: period.id,
      label: period.label,
      from: new Date(from).toISOString().slice(0, 10),
      to: today,
    },
    vendors: {
      active: activeVendors.length,
      reviewed,
      coveragePct: activeVendors.length ? Math.round((reviewed / activeVendors.length) * 100) : null,
      highResidual,
      importantNotReviewed: matrix.importantNotReviewed,
      reviewOverdue: complete ? reviewOverdue : null,
      added,
    },
    flow: {
      sent,
      submitted,
      decided,
      medianDaysToAnswer: median(answerDays),
      medianDaysToDecision: median(decisionDays),
      onTimePct: onTimeBase ? Math.round((onTime / onTimeBase) * 100) : null,
      onTimeBase,
    },
    open: { withVendor, waitingForReview, overdue: lateList.length, lateList },
    months,
    outcomes,
    outcomeTotal: outcomes.reduce((n, o) => n + o.count, 0),
    matrix,
    categories: [...byCategory.entries()]
      .map(([category, counts]) => ({ category, counts, total: counts.reduce((n, c) => n + c, 0) }))
      .sort((a, b) => b.total - a.total || a.category.localeCompare(b.category)),
    highRiskVendors,
    frameworks: [...frameworkCounts.entries()]
      .map(([id, c]) => ({ id, count: c }))
      .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id)),
  };
}

/** "3 days", "1 day", "under a day"; null when there is nothing to measure. */
export function formatDays(value: number | null): string {
  if (value === null) return 'No data yet';
  if (value < 1) return 'Under a day';
  const rounded = Number.isInteger(value) ? value : Math.round(value * 10) / 10;
  return `${rounded} ${rounded === 1 ? 'day' : 'days'}`;
}

/** "4 in the 90 days before": the comparison line under a period count. */
export function formatBefore(count: PeriodCount, days: number): string {
  return `${count.before} in the ${days} days before`;
}

/**
 * Plain sentences for the top of the executive report, most important first.
 * Fixed wording filled with stored counts: no model writes these.
 */
export function reportHighlights(a: ReportAnalytics): string[] {
  const out: string[] = [];
  const v = a.vendors;
  if (v.active === 0) return ['No vendors are in the register yet.'];
  out.push(
    `${v.reviewed} of ${v.active} active ${v.active === 1 ? 'vendor has' : 'vendors have'} a recorded review result (${v.coveragePct}%).`,
  );
  if (v.highResidual > 0) {
    out.push(
      `${v.highResidual} ${v.highResidual === 1 ? 'vendor is' : 'vendors are'} rated Critical or High after review.`,
    );
  } else if (v.reviewed > 0) {
    out.push('No reviewed vendor is rated Critical or High.');
  }
  if (v.importantNotReviewed > 0) {
    out.push(
      `${v.importantNotReviewed} ${v.importantNotReviewed === 1 ? 'vendor' : 'vendors'} of Critical or High importance ${v.importantNotReviewed === 1 ? 'has' : 'have'} not been reviewed yet.`,
    );
  }
  out.push(
    `${a.period.label}: ${a.flow.sent.now} ${a.flow.sent.now === 1 ? 'questionnaire' : 'questionnaires'} sent, ${a.flow.submitted.now} answered, ${a.flow.decided.now} decided.`,
  );
  if (a.open.overdue > 0) {
    out.push(`${a.open.overdue} open ${a.open.overdue === 1 ? 'questionnaire is' : 'questionnaires are'} past the due date.`);
  }
  if (a.open.waitingForReview > 0) {
    out.push(
      `${a.open.waitingForReview} answered ${a.open.waitingForReview === 1 ? 'questionnaire is' : 'questionnaires are'} waiting for a decision.`,
    );
  }
  if (v.reviewOverdue !== null && v.reviewOverdue > 0) {
    out.push(`${v.reviewOverdue} ${v.reviewOverdue === 1 ? 'vendor is' : 'vendors are'} due for a new review.`);
  }
  return out;
}

/**
 * The line under the "Critical or High after review" tile. It never says that everything is
 * reviewed while a vendor is still waiting: it names how many are reviewed and how many are not.
 */
export function highRiskTileCaption(v: ReportAnalytics['vendors']): string {
  const plural = (n: number) => (n === 1 ? 'vendor' : 'vendors');
  if (v.importantNotReviewed > 0) {
    return `${v.importantNotReviewed} ${plural(v.importantNotReviewed)} of Critical or High importance not reviewed yet`;
  }
  if (v.active === 0) return 'No active vendors yet';
  const waiting = v.active - v.reviewed;
  if (waiting > 0) return `Of ${v.reviewed} reviewed ${plural(v.reviewed)}. ${waiting} not reviewed yet`;
  return v.active === 1 ? 'The 1 active vendor is reviewed' : `All ${v.active} active vendors are reviewed`;
}
