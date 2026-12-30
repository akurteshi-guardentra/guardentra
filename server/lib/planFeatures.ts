/**
 * Server check for a feature that belongs to a paid plan.
 * The rule table is PLAN_FEATURES in server/lib/plans.ts; how to use this from a
 * route is in docs/PLAN_FEATURES.md.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { planAllowsFeature, type PlanFeature, type PlanFeatureDecision } from './plans.ts';

export class PlanFeatureError extends Error {
  readonly status = 403;
  readonly code = 'plan_feature_required';
  constructor(readonly decision: PlanFeatureDecision) {
    super(`${decision.label} is part of the ${decision.requiredPlanName} plan.`);
    this.name = 'PlanFeatureError';
  }
  /** The JSON a route answers with; the browser shows `error` and links to the plans. */
  body() {
    return {
      error: this.message,
      code: this.code,
      feature: this.decision.feature,
      requiredPlan: this.decision.requiredPlanId,
    };
  }
}

type OrgSnapshot = {
  exists: boolean;
  data(): Record<string, unknown> | undefined;
  createTime?: { toMillis(): number } | null;
};

/** The decision for an organization document the caller has already read. */
export function planFeatureForOrgSnapshot(orgSnap: OrgSnapshot, feature: PlanFeature): PlanFeatureDecision {
  const org = (orgSnap.exists && orgSnap.data()) || {};
  let createdAtMs: number | null = null;
  try {
    const ms = orgSnap.createTime?.toMillis();
    createdAtMs = typeof ms === 'number' && Number.isFinite(ms) ? ms : null;
  } catch {
    createdAtMs = null;
  }
  return planAllowsFeature(
    { planId: org.planId, vendorCap: org.vendorCap, subscriptionStatus: org.subscriptionStatus, createdAtMs },
    feature,
  );
}

/**
 * Reads the organization and throws PlanFeatureError when its plan does not
 * include the feature. `organizationId` must be the organization the request
 * acts in, taken from the server's own check of the caller, never from the body.
 */
export async function requirePlanFeature(
  db: Firestore,
  organizationId: string,
  feature: PlanFeature,
): Promise<PlanFeatureDecision> {
  const decision = planFeatureForOrgSnapshot(await db.collection('organizations').doc(organizationId).get(), feature);
  if (!decision.allowed) throw new PlanFeatureError(decision);
  return decision;
}
