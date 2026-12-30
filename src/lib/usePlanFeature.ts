import { useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from './AuthContext';
import {
  effectiveVendorEntitlement,
  isPaidSubscriptionStatus,
  planAllowsFeature,
  type PlanFeature,
  type PlanFeatureDecision,
  type PlanTier,
} from './plans';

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

/**
 * Which card on the price page is the workspace's own plan: 'free', a plan id, or
 * null when it is not known or the plan is chosen but not paid (nothing is marked then).
 * Display only.
 */
export function currentPlanCard(data: Record<string, unknown> | null | undefined): PlanTier | null {
  if (!data) return null;
  const raw = data.createdAt;
  const parsed = typeof raw === 'string' ? Date.parse(raw) : NaN;
  const tier = effectiveVendorEntitlement({
    planId: data.planId,
    vendorCap: data.vendorCap,
    subscriptionStatus: data.subscriptionStatus,
    createdAtMs: Number.isFinite(parsed) ? parsed : null,
  }).tier;
  if (tier === 'free') return 'free';
  return isPaidSubscriptionStatus(data.subscriptionStatus) ? tier : null;
}

/** The signed-in person's own plan card for the price page; null while loading or unknown. */
export function useCurrentPlanCard(): PlanTier | null {
  const { profile } = useAuth();
  const orgId = profile?.organizationId;
  const [card, setCard] = useState<PlanTier | null>(null);

  useEffect(() => {
    let cancelled = false;
    setCard(null);
    if (!orgId) return;
    void getDoc(doc(db, 'organizations', orgId))
      .then((snap) => {
        if (!cancelled) setCard(currentPlanCard(snap.data()));
      })
      .catch(() => {
        // Unknown plan: mark nothing.
      });
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  return card;
}
