import { deriveAttentionItems, type AttentionItem } from './dashboardAttention';
import { effectiveRiskLevel } from './vendor/risk';
import type { RiskLevel } from './vendor/types';

export const PIPELINE_ORDER = ['Not Started', 'Sent', 'In Progress', 'Under Review', 'Completed'] as const;
export const RISK_ORDER: RiskLevel[] = ['Critical', 'High', 'Medium', 'Low'];

export type OverviewCount<T extends string = string> = { label: T; count: number };

export type DashboardOverview = {
  attention: AttentionItem[];
  /** Answers are in and nobody has decided yet. */
  reviewCount: number;
  /** Open questionnaires past their due day. */
  overdueCount: number;
  /** Assessments by stored status, in workflow order; statuses with none are left out. */
  pipeline: OverviewCount[];
  pipelineTotal: number;
  /** Vendors by risk level, highest first; vendors without a usable level are left out. */
  risk: OverviewCount<RiskLevel>[];
  /** Vendors the Vendors page lists (archived ones are left out there too). */
  activeVendorCount: number;
};

type Row = Record<string, unknown> & { id: string };

const RISK_LEVELS = new Set<string>(RISK_ORDER);

/**
 * Everything the overview shows, derived from rows the signed-in team can already read.
 * No new reads and no estimates: every number is a count of stored rows.
 */
export function deriveDashboardOverview(assessments: Row[], vendors: Row[], today: string): DashboardOverview {
  const attention = deriveAttentionItems(assessments, today);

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
    pipeline,
    pipelineTotal: assessments.length,
    activeVendorCount: activeVendors.length,
    risk: RISK_ORDER.filter((l) => byRisk.has(l)).map((l) => ({ label: l, count: byRisk.get(l)! })),
  };
}

/** One sentence that says whether anything is waiting on the team. */
export function overviewHeadline(o: Pick<DashboardOverview, 'reviewCount' | 'overdueCount'>): {
  tone: 'clear' | 'action';
  text: string;
} {
  const parts: string[] = [];
  if (o.reviewCount > 0) parts.push(`${o.reviewCount} ${o.reviewCount === 1 ? 'assessment is' : 'assessments are'} ready for your review`);
  if (o.overdueCount > 0) parts.push(`${o.overdueCount} ${o.overdueCount === 1 ? 'questionnaire is' : 'questionnaires are'} overdue`);
  if (parts.length === 0) return { tone: 'clear', text: 'All clear. Nothing is waiting on you right now.' };
  return { tone: 'action', text: `${parts.join(' and ')}.` };
}
