import { submittedTimeOf } from './vendor/submittedTime';
import { deriveAttentionItems, deriveReassessItems, type AttentionItem } from './dashboardAttention';
import { effectiveRiskLevel } from './vendor/risk';
import type { RiskLevel } from './vendor/types';
import { isBackWithVendorForRemediation } from './vendor/assessmentLifecycle';
import { assessmentDueDay } from './vendor/dueDate';

export const PIPELINE_ORDER = ['Not Started', 'Sent', 'In Progress', 'Under Review', 'Completed'] as const;
export const RISK_ORDER: RiskLevel[] = ['Critical', 'High', 'Medium', 'Low'];

export type OverviewCount<T extends string = string> = { label: T; count: number };

export type DashboardOverview = {
  attention: AttentionItem[];
  /** Answers are in and nobody has decided yet. */
  reviewCount: number;
  /** Open questionnaires past their due day. */
  overdueCount: number;
  /** Vendors whose next review date has arrived and who have no assessment under way. */
  reassessCount: number;
  /** Assessments by stored status, in workflow order; statuses with none are left out. */
  pipeline: OverviewCount[];
  pipelineTotal: number;
  /** Questionnaires that are with the vendor, first due first. */
  answering: AnsweringItem[];
  /** Vendors by risk level, highest first; vendors without a usable level are left out. */
  risk: OverviewCount<RiskLevel>[];
  /** Vendors the Vendors page lists (archived ones are left out there too). */
  activeVendorCount: number;
  /** Active vendors placed by how important they are and what the latest review found. */
  matrix: RiskMatrix;
};

/** "Not reviewed" comes first: on a narrow screen it is the column that must not be scrolled away. */
export const MATRIX_COLUMNS = ['Not reviewed', 'Critical', 'High', 'Medium', 'Low'] as const;
export type MatrixColumn = (typeof MATRIX_COLUMNS)[number];
export type RiskMatrix = {
  /** One row per criticality that has vendors, highest first; counts follow MATRIX_COLUMNS. */
  rows: { criticality: RiskLevel; counts: number[]; total: number }[];
  /** Critical or High vendors that have no recorded review result yet. */
  importantNotReviewed: number;
};

/**
 * Criticality (set when the vendor is added) against the residual risk a reviewer
 * recorded in the latest decision. A vendor with no recorded decision is "Not reviewed".
 * Stored labels only: nothing is scored or estimated here.
 */
export function deriveRiskMatrix(activeVendors: Row[]): RiskMatrix {
  const byCriticality = new Map<RiskLevel, number[]>();
  let importantNotReviewed = 0;
  for (const row of activeVendors) {
    const criticality = row.criticality as RiskLevel;
    if (!RISK_LEVELS.has(criticality as string)) continue;
    const residual = RISK_LEVELS.has(row.residualRiskLevel as string) ? (row.residualRiskLevel as MatrixColumn) : 'Not reviewed';
    const counts = byCriticality.get(criticality) ?? MATRIX_COLUMNS.map(() => 0);
    counts[MATRIX_COLUMNS.indexOf(residual)] += 1;
    byCriticality.set(criticality, counts);
    if (residual === 'Not reviewed' && (criticality === 'Critical' || criticality === 'High')) importantNotReviewed += 1;
  }
  return {
    rows: RISK_ORDER.filter((c) => byCriticality.has(c)).map((c) => {
      const counts = byCriticality.get(c)!;
      return { criticality: c, counts, total: counts.reduce((n, v) => n + v, 0) };
    }),
    importantNotReviewed,
  };
}

const NOT_WITH_VENDOR = new Set(['Not Started', 'Under Review', 'Completed']);

export type AnsweringItem = {
  id: string;
  vendorName: string;
  href: string;
  /** The stored share of answered questions, 0 to 100. */
  percent: number;
  dueDay: string | null;
};

/**
 * Questionnaires that are with the vendor, with the stored progress. "Not Started"
 * means the invitation was never sent, so those are not with the vendor. Rows sent
 * back after a "remediate" decision are left out: their progress is from the
 * first round and would read as finished.
 */
export function deriveAnsweringItems(assessments: Row[]): AnsweringItem[] {
  return assessments
    .filter((row) => !NOT_WITH_VENDOR.has(String(row.status)) && !isBackWithVendorForRemediation(row))
    .map((row) => {
      const progress = Number(row.progressPct ?? row.progress ?? 0);
      const vendorId = typeof row.vendorId === 'string' ? row.vendorId : '';
      return {
        id: row.id,
        vendorName: typeof row.vendorName === 'string' && row.vendorName.trim() ? row.vendorName.trim() : 'Vendor',
        href: vendorId ? `/assessments?vendorId=${encodeURIComponent(vendorId)}` : '/assessments',
        percent: Number.isFinite(progress) ? Math.min(100, Math.max(0, Math.round(progress))) : 0,
        dueDay: assessmentDueDay(row),
      };
    })
    .sort((a, b) => (a.dueDay ?? '9999').localeCompare(b.dueDay ?? '9999') || a.vendorName.localeCompare(b.vendorName));
}

export type SinceLastVisit = { submitted: number; decided: number };

/**
 * What changed since the reader last opened the overview: questionnaires vendors
 * submitted and decisions recorded, by their stored times. `since` is an ISO time;
 * an unusable value gives zeros so a first visit shows nothing.
 */
export function deriveSinceLastVisit(assessments: Row[], since: string | null): SinceLastVisit {
  const from = since ? Date.parse(since) : NaN;
  if (!Number.isFinite(from)) return { submitted: 0, decided: 0 };
  const after = (value: unknown) => typeof value === 'string' && Date.parse(value) > from;
  let submitted = 0;
  let decided = 0;
  for (const row of assessments) {
    if (after(submittedTimeOf(row))) submitted += 1;
    if (after(row.decidedAt)) decided += 1;
  }
  return { submitted, decided };
}

type Row = Record<string, unknown> & {
  id: string;
  decisionOutcome?: unknown;
  portalOpen?: unknown;
  dueDate?: unknown;
  dueAt?: unknown;
};

const RISK_LEVELS = new Set<string>(RISK_ORDER);

/**
 * Everything the overview shows, derived from rows the signed-in team can already read.
 * No new reads and no estimates: every number is a count of stored rows.
 */
export function deriveDashboardOverview(
  assessments: Row[],
  vendors: Row[],
  today: string,
  nowMs: number = Date.now(),
  /** False when the rows may be incomplete: a missing open assessment would make a vendor look due. */
  complete: boolean = true,
): DashboardOverview {
  // Answers to review and late questionnaires first; periodic reviews that have come due after them.
  const attention = [
    ...deriveAttentionItems(assessments, today),
    ...(complete ? deriveReassessItems(vendors, assessments, nowMs) : []),
  ];

  const byStatus = new Map<string, number>();
  for (const row of assessments) {
    const status = typeof row.status === 'string' && row.status.trim() ? row.status.trim() : 'Sent';
    byStatus.set(status, (byStatus.get(status) || 0) + 1);
  }
  const known = new Set<string>(PIPELINE_ORDER);
  const pipeline: OverviewCount[] = PIPELINE_ORDER.filter((s) => byStatus.has(s)).map((s) => ({
    label: s,
    count: byStatus.get(s)!,
  }));
  let other = 0;
  for (const [status, count] of byStatus) if (!known.has(status)) other += count;
  if (other > 0) pipeline.push({ label: 'Other', count: other });

  const byRisk = new Map<RiskLevel, number>();
  const activeVendors = vendors.filter((row) => row.status !== 'Archived');
  for (const row of activeVendors) {
    const level = effectiveRiskLevel(row as never);
    if (!RISK_LEVELS.has(level)) continue;
    byRisk.set(level, (byRisk.get(level) || 0) + 1);
  }

  return {
    attention,
    reviewCount: attention.filter((a) => a.kind === 'review').length,
    overdueCount: attention.filter((a) => a.kind === 'overdue').length,
    reassessCount: attention.filter((a) => a.kind === 'reassess').length,
    pipeline,
    pipelineTotal: assessments.length,
    answering: deriveAnsweringItems(assessments),
    activeVendorCount: activeVendors.length,
    risk: RISK_ORDER.filter((l) => byRisk.has(l)).map((l) => ({ label: l, count: byRisk.get(l)! })),
    matrix: deriveRiskMatrix(activeVendors),
  };
}

/** One sentence that says whether anything is waiting on the team. */
export function overviewHeadline(
  o: Pick<DashboardOverview, 'reviewCount' | 'overdueCount'> & Partial<Pick<DashboardOverview, 'reassessCount'>>,
): {
  tone: 'clear' | 'action';
  text: string;
} {
  const parts: string[] = [];
  if (o.reviewCount > 0) parts.push(`${o.reviewCount} ${o.reviewCount === 1 ? 'assessment is' : 'assessments are'} ready for your review`);
  if (o.overdueCount > 0) parts.push(`${o.overdueCount} ${o.overdueCount === 1 ? 'questionnaire is' : 'questionnaires are'} overdue`);
  const reassess = o.reassessCount ?? 0;
  if (reassess > 0) parts.push(`${reassess} ${reassess === 1 ? 'vendor is' : 'vendors are'} due for a new review`);
  if (parts.length === 0) return { tone: 'clear', text: 'All clear. Nothing is waiting on you right now.' };
  const last = parts.pop()!;
  return { tone: 'action', text: `${parts.length ? `${parts.join(', ')} and ` : ''}${last}.` };
}
