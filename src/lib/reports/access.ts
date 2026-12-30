/**
 * Who gets the Reports page (analytics and the executive report).
 *
 * The price list sells "Advanced analytics" and "Executive reporting" from the
 * Business plan up. The decision comes from the shared plan table (PLAN_FEATURES in
 * src/lib/plans.ts, see docs/PLAN_FEATURES.md); this file keeps no plan list of its
 * own. The page already holds the workspace's organization document, so it decides
 * from that with planFeatureFromOrgData instead of reading the document a second
 * time through usePlanFeature.
 *
 * This decides what the page shows, nothing more: every number on it is counted
 * in the browser from the workspace's own vendors and assessments, which the
 * team can read on any plan, and nothing is written. It is not a security
 * boundary and has no server route to guard.
 */
import { FEATURES } from '../featureFlags';
import type { PlanFeatureDecision } from '../plans';
import { planFeatureFromOrgData } from '../usePlanFeature';

export type ReportsAccess = {
  /** The page with its numbers ("Advanced analytics"). */
  analytics: PlanFeatureDecision;
  /** The PDF report for management ("Executive reporting"). */
  report: PlanFeatureDecision;
};

/**
 * `allPlans` shows the page to every workspace. Only the local look check sets it
 * (scripts/run-look-check.mjs), to picture the page; no hosted environment does.
 */
export function reportsAccess(
  org: Record<string, unknown> | null | undefined,
  allPlans: boolean = FEATURES.reportsAllPlans,
): ReportsAccess {
  const analytics = planFeatureFromOrgData(org, 'advancedAnalytics');
  const report = planFeatureFromOrgData(org, 'executiveReporting');
  if (!allPlans) return { analytics, report };
  return { analytics: { ...analytics, allowed: true }, report: { ...report, allowed: true } };
}

/** Does the workspace see the Reports page at all? */
export function planIncludesReports(
  org: Record<string, unknown> | null | undefined,
  allPlans: boolean = FEATURES.reportsAllPlans,
): boolean {
  return reportsAccess(org, allPlans).analytics.allowed;
}
