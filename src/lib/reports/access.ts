/**
 * Who gets the Reports page (analytics and the executive report).
 *
 * The price list (December 2026 sheet) sells "Advanced analytics" and
 * "Executive reporting" from the Business plan up. A workspace on a smaller plan
 * sees what the page holds and how to get it.
 *
 * This decides what the page shows, nothing more: every number on it is counted
 * in the browser from the workspace's own vendors and assessments, which the
 * team can read on any plan. It is not a security boundary and needs no rule.
 */
import { FEATURES } from '../featureFlags';
import { isPaidSubscriptionStatus } from '../plans';

/** Plan ids whose price includes reports. `gov` is the legacy top plan. */
export const REPORT_PLAN_IDS: readonly string[] = ['business', 'enterprise', 'gov'];
export const REPORT_PLAN_NAME = 'Business';

export function planIncludesReports(
  org: { planId?: unknown; subscriptionStatus?: unknown } | null | undefined,
  allPlans: boolean = FEATURES.reportsAllPlans,
): boolean {
  if (allPlans) return true;
  if (!org) return false;
  return (
    typeof org.planId === 'string' &&
    REPORT_PLAN_IDS.includes(org.planId) &&
    isPaidSubscriptionStatus(org.subscriptionStatus)
  );
}
