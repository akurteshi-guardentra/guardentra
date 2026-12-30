import { useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from './AuthContext';
import { planAllowsFeature, type PlanFeature, type PlanFeatureDecision } from './plans';

/**
 * Does the signed-in person's own workspace include a paid feature?
 * Display only: the server decides again with requirePlanFeature
 * (server/lib/planFeatures.ts). While loading, `decision` is null: show nothing
 * rather than a feature the plan may not include. See docs/PLAN_FEATURES.md.
 */
export function usePlanFeature(feature: PlanFeature): { loading: boolean; decision: PlanFeatureDecision | null } {
  const { profile } = useAuth();
  const orgId = profile?.organizationId;
  const [decision, setDecision] = useState<PlanFeatureDecision | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setDecision(null);
    if (!orgId) {
      setLoading(false);
      return;
    }
    void getDoc(doc(db, 'organizations', orgId))
      .then((snap) => {
        if (cancelled) return;
        setDecision(planFeatureFromOrgData(snap.data(), feature));
      })
      .catch(() => {
        // Unknown plan: leave the decision empty; the server still refuses what the plan lacks.
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [orgId, feature]);

  return { loading, decision };
}

/** The decision from an org document as the browser reads it (createdAt is an ISO string). */
export function planFeatureFromOrgData(
  data: Record<string, unknown> | null | undefined,
  feature: PlanFeature,
): PlanFeatureDecision {
  const raw = data?.createdAt;
  const parsed = typeof raw === 'string' ? Date.parse(raw) : NaN;
  return planAllowsFeature(
    {
      planId: data?.planId,
      vendorCap: data?.vendorCap,
      subscriptionStatus: data?.subscriptionStatus,
      createdAtMs: Number.isFinite(parsed) ? parsed : null,
    },
    feature,
  );
}
