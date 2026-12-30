/**
 * SaaS plan catalog — single source for plan caps and labels.
 * Sold from Jan 2027: Starter, Professional, Business, Enterprise. Growth and Gov
 * are no longer sold; their ids stay so a stored org document keeps its caps.
 * Keep in sync with server/lib/plans.ts (Stripe webhook applies the same caps).
 * @see docs/ARCHITECTURE_FOUNDATION.md §4
 */

export type PlanId = 'starter' | 'professional' | 'business' | 'enterprise' | 'growth' | 'gov';

export type PlanDefinition = {
  id: PlanId;
  name: string;
  vendorCap: number;
  seatCap: number;
  description: string;
};

export const PLANS: Record<PlanId, PlanDefinition> = {
  starter: {
    id: 'starter',
    name: 'Starter',
    vendorCap: 100,
    seatCap: 3,
    description: 'Vendor risk reviews for teams moving off spreadsheets.',
  },
  professional: {
    id: 'professional',
    name: 'Professional',
    vendorCap: 250,
    seatCap: 10,
    description: 'More vendors and more seats for a growing review program.',
  },
  business: {
    id: 'business',
    name: 'Business',
    vendorCap: 500,
    seatCap: 25,
    description: 'For teams that review vendors across several departments.',
  },
  enterprise: {
    id: 'enterprise',
    name: 'Enterprise',
    vendorCap: 1_000,
    seatCap: 100,
    description: 'High vendor volume with dedicated account support.',
  },
  growth: {
    id: 'growth',
    name: 'Growth',
    vendorCap: 150,
    seatCap: 10,
    description: 'More vendors and more seats.',
  },
  gov: {
    id: 'gov',
    name: 'Gov',
    vendorCap: 10_000,
    seatCap: 100,
    description: 'Higher volume and negotiated terms for larger or public-sector teams.',
  },
};

export const DEFAULT_PLAN_ID: PlanId = 'starter';
/**
 * Caps written on a new workspace's org document at sign-up. firestore.rules
 * accepts exactly these values (Starter shape, 25 vendors, 3 seats), so they are
 * fixed here and do not follow the paid Starter plan's cap. A new workspace is
 * on Free until a paid plan is applied, which then writes that plan's caps.
 */
export const DEFAULT_VENDOR_CAP = 25;
export const DEFAULT_SEAT_CAP = 3;

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(PLANS, value);
}

export function getPlan(planId: unknown): PlanDefinition {
  return isPlanId(planId) ? PLANS[planId] : PLANS[DEFAULT_PLAN_ID];
}

export function planCaps(planId: unknown): { vendorCap: number; seatCap: number; planId: PlanId } {
  const plan = getPlan(planId);
  return { planId: plan.id, vendorCap: plan.vendorCap, seatCap: plan.seatCap };
}

/**
 * Free plan (no payment, plan limits only).
 *
 * A workspace starts as a Starter org document (firestore.rules allows only that
 * shape at sign-up). Until a paid subscription is active it is on the Free plan:
 * the server holds its vendor count to FREE_PLAN.vendorCap. Seats stay at the
 * Starter seat cap, which the rules enforce from the org document.
 *
 * Workspaces created before FREE_PLAN_STARTS_AT keep the caps stored on their
 * org document, so nothing that exists today loses capacity.
 */
export const FREE_PLAN = { id: 'free', name: 'Free', vendorCap: 5 } as const;
/**
 * Deliberately a fixed time that is not before the production release of this
 * change: a workspace created earlier was shown Starter capacity and keeps it.
 * If the release moves past this time, move this constant with it (both copies).
 */
export const FREE_PLAN_STARTS_AT = '2026-12-23T00:00:00.000Z';

/**
 * When Free begins, in epoch ms. On the local emulator stack (VITE_USE_LOCAL_EMULATORS=1)
 * every workspace counts as new, so the limit can be exercised on any date.
 * A hosted build cannot run with it: src/lib/localEmulatorGuard.ts refuses this flag outside Vite dev.
 */
export function freePlanStartsAtMs(): number {
  if (import.meta.env?.VITE_USE_LOCAL_EMULATORS === '1') return 0;
  return Date.parse(FREE_PLAN_STARTS_AT);
}

/**
 * Stripe statuses that keep paid capacity. Anything else falls back to Free.
 * Narrower on purpose than the webhook's "inactive" list (server/routes/stripe.ts
 * keeps the plan id for `incomplete` and `paused`): a Starter subscription that is
 * not being paid gets Free capacity. Keep the two lists in mind together.
 */
export function isPaidSubscriptionStatus(status: unknown): boolean {
  return status === 'active' || status === 'trialing' || status === 'past_due';
}

export type VendorEntitlement = {
  /** 'free' or the stored plan id. */
  tier: 'free' | PlanId;
  name: string;
  vendorCap: number;
  free: boolean;
};

/**
 * The vendor limit that applies to an organization right now.
 *
 * `createdAtMs` is when the org document was created. An unknown creation time
 * keeps the stored caps: the limit is only ever lowered on positive evidence
 * that the workspace is new.
 */
export function effectiveVendorEntitlement(org: {
  planId?: unknown;
  vendorCap?: unknown;
  subscriptionStatus?: unknown;
  createdAtMs?: number | null;
  /** Defaults to freePlanStartsAtMs(); tests pass a fixed value. */
  startsAtMs?: number;
}): VendorEntitlement {
  const plan = getPlan(org.planId);
  const storedCap =
    typeof org.vendorCap === 'number' && Number.isFinite(org.vendorCap)
      ? org.vendorCap
      : // No stored cap: a Starter document that is not being paid for gets the sign-up cap,
        // never paid Starter capacity.
        plan.id === DEFAULT_PLAN_ID && !isPaidSubscriptionStatus(org.subscriptionStatus)
        ? DEFAULT_VENDOR_CAP
        : plan.vendorCap;
  const startsAt = typeof org.startsAtMs === 'number' ? org.startsAtMs : freePlanStartsAtMs();
  const isNew =
    typeof org.createdAtMs === 'number' &&
    Number.isFinite(org.createdAtMs) &&
    org.createdAtMs >= startsAt;
  const free =
    plan.id === DEFAULT_PLAN_ID && !isPaidSubscriptionStatus(org.subscriptionStatus) && isNew;
  if (free) {
    return {
      tier: 'free',
      name: FREE_PLAN.name,
      vendorCap: Math.min(storedCap, FREE_PLAN.vendorCap),
      free: true,
    };
  }
  return { tier: plan.id, name: plan.name, vendorCap: storedCap, free: false };
}

/**
 * Which plan a feature belongs to (price sheet, December 2026). One place, same
 * on server and browser: keep this block identical in server/lib/plans.ts and
 * src/lib/plans.ts (src/tests/planFeatures.test.ts compares them).
 *
 * `enforced: false` means every workspace has the feature today and keeps it:
 * the sheet puts it in a paid plan, but taking it away from Free or an existing
 * workspace needs the owner's yes first. A new paid feature starts with
 * `enforced: true`. How to use it: docs/PLAN_FEATURES.md.
 */
export type PlanTier = 'free' | PlanId;
export type SoldPlanId = 'starter' | 'professional' | 'business' | 'enterprise';

/** Growth and Gov are no longer sold; they rank with the plan that replaced them. */
export const PLAN_TIER_RANK: Record<PlanTier, number> = {
  free: 0,
  starter: 1,
  professional: 2,
  growth: 2,
  business: 3,
  enterprise: 4,
  gov: 4,
};

export const PLAN_FEATURES = {
  // Built, in every workspace today. Not held back by plan (see above).
  remediationTracking: { minPlan: 'professional', enforced: false, label: 'Remediation tracking' },
  automatedReminders: { minPlan: 'professional', enforced: false, label: 'Automated reminders' },
  roleBasedAccess: { minPlan: 'business', enforced: false, label: 'Role-based access' },
  // Planned on the price page. Each is held to its plan from its first release.
  customQuestionnaires: { minPlan: 'professional', enforced: true, label: 'Custom questionnaires' },
  advancedAnalytics: { minPlan: 'business', enforced: true, label: 'Advanced analytics' },
  executiveReporting: { minPlan: 'business', enforced: true, label: 'Executive reporting' },
  singleSignOn: { minPlan: 'enterprise', enforced: true, label: 'Single sign-on' },
  apiIntegrations: { minPlan: 'enterprise', enforced: true, label: 'API integrations' },
  customWorkflows: { minPlan: 'enterprise', enforced: true, label: 'Custom workflows' },
} as const satisfies Record<string, { minPlan: SoldPlanId; enforced: boolean; label: string }>;

export type PlanFeature = keyof typeof PLAN_FEATURES;

export function isPlanFeature(value: unknown): value is PlanFeature {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(PLAN_FEATURES, value);
}

export type PlanFeatureDecision = {
  allowed: boolean;
  feature: PlanFeature;
  label: string;
  /** The workspace's tier right now: 'free' or its plan id. */
  tier: PlanTier;
  /** The cheapest plan that includes the feature, by id and by name. */
  requiredPlanId: SoldPlanId;
  requiredPlanName: string;
};

/**
 * May this workspace use the feature? Takes the same org fields as
 * effectiveVendorEntitlement, so Free is decided the same way as for vendors.
 * A workspace on a plan by contract, without Stripe, needs subscriptionStatus
 * 'active' on its organization document as well as the plan id.
 */
export function planAllowsFeature(
  org: Parameters<typeof effectiveVendorEntitlement>[0],
  feature: PlanFeature,
): PlanFeatureDecision {
  const rule = PLAN_FEATURES[feature];
  const tier = effectiveVendorEntitlement(org).tier;
  // A plan counts for a paid feature only while it is being paid for. The plan id
  // alone is not enough: an incomplete or paused subscription keeps its plan id.
  const rank = isPaidSubscriptionStatus(org.subscriptionStatus) ? PLAN_TIER_RANK[tier] : 0;
  return {
    allowed: !rule.enforced || rank >= PLAN_TIER_RANK[rule.minPlan],
    feature,
    label: rule.label,
    tier,
    requiredPlanId: rule.minPlan,
    requiredPlanName: PLANS[rule.minPlan].name,
  };
}

/**
 * Partner (MSP) program plans: one pool of vendors shared by the partner's client
 * organizations, and how many clients the partner may connect. `null` = no limit.
 * A partner's plan is a server-only record (server/lib/partner/partnerPlan.ts).
 */
export type PartnerPlanId = 'launch' | 'growth' | 'scale' | 'elite';
export type PartnerPlanDefinition = {
  id: PartnerPlanId;
  name: string;
  pooledVendors: number;
  clientOrganizations: number | null;
};

export const PARTNER_PLANS: Record<PartnerPlanId, PartnerPlanDefinition> = {
  launch: { id: 'launch', name: 'Launch', pooledVendors: 100, clientOrganizations: 5 },
  growth: { id: 'growth', name: 'Growth', pooledVendors: 300, clientOrganizations: 15 },
  scale: { id: 'scale', name: 'Scale', pooledVendors: 750, clientOrganizations: 40 },
  elite: { id: 'elite', name: 'Elite', pooledVendors: 1_500, clientOrganizations: null },
};

export function isPartnerPlanId(value: unknown): value is PartnerPlanId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(PARTNER_PLANS, value);
}

/**
 * Paid extras of the partner program, decided by the partner's program plan and
 * not by an organization's direct plan. No plan record = not included.
 */
export const PARTNER_PLAN_RANK: Record<PartnerPlanId, number> = { launch: 1, growth: 2, scale: 3, elite: 4 };

export const PARTNER_PLAN_FEATURES = {
  cobrandedReports: { minPlan: 'growth', label: 'Co-branded reports' },
  whiteLabelReports: { minPlan: 'scale', label: 'White-label reporting' },
  whiteLabelPlatform: { minPlan: 'elite', label: 'White-label platform' },
  partnerApi: { minPlan: 'elite', label: 'API' },
} as const satisfies Record<string, { minPlan: PartnerPlanId; label: string }>;

export type PartnerPlanFeature = keyof typeof PARTNER_PLAN_FEATURES;

export function isPartnerPlanFeature(value: unknown): value is PartnerPlanFeature {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(PARTNER_PLAN_FEATURES, value);
}

export type PartnerPlanFeatureDecision = {
  allowed: boolean;
  feature: PartnerPlanFeature;
  label: string;
  /** The partner's active plan, or null when it has none. */
  planId: PartnerPlanId | null;
  requiredPlanId: PartnerPlanId;
  requiredPlanName: string;
};

/** `planId` is the partner's ACTIVE program plan, or null/unknown when it has none. */
export function partnerPlanAllowsFeature(planId: unknown, feature: PartnerPlanFeature): PartnerPlanFeatureDecision {
  const rule = PARTNER_PLAN_FEATURES[feature];
  const held = isPartnerPlanId(planId) ? planId : null;
  return {
    allowed: held !== null && PARTNER_PLAN_RANK[held] >= PARTNER_PLAN_RANK[rule.minPlan],
    feature,
    label: rule.label,
    planId: held,
    requiredPlanId: rule.minPlan,
    requiredPlanName: PARTNER_PLANS[rule.minPlan].name,
  };
}

/**
 * Browser view of the same limit, from the org document the client can read.
 * Display only: the server decides from the document's own create time.
 */
export function vendorEntitlementFromOrgData(
  data: Record<string, unknown> | null | undefined,
): VendorEntitlement {
  const raw = data?.createdAt;
  const parsed = typeof raw === 'string' ? Date.parse(raw) : NaN;
  return effectiveVendorEntitlement({
    planId: data?.planId,
    vendorCap: data?.vendorCap,
    subscriptionStatus: data?.subscriptionStatus,
    createdAtMs: Number.isFinite(parsed) ? parsed : null,
  });
}

/** Map a Stripe Price ID (from env-backed catalog) to a plan. */
export function resolvePlanIdFromPriceId(
  priceId: string | null | undefined,
  priceMap: Partial<Record<string, PlanId>>
): PlanId | null {
  if (!priceId) return null;
  return priceMap[priceId] || null;
}

export function buildViteStripePriceMap(): Partial<Record<string, PlanId>> {
  const map: Partial<Record<string, PlanId>> = {};
  const pairs: [string | undefined, PlanId][] = [
    [import.meta.env.VITE_STRIPE_PRICE_STARTER_MONTHLY, 'starter'],
    [import.meta.env.VITE_STRIPE_PRICE_STARTER_ANNUAL, 'starter'],
    [import.meta.env.VITE_STRIPE_PRICE_PROFESSIONAL_MONTHLY, 'professional'],
    [import.meta.env.VITE_STRIPE_PRICE_BUSINESS_MONTHLY, 'business'],
    [import.meta.env.VITE_STRIPE_PRICE_ENTERPRISE_MONTHLY, 'enterprise'],
    [import.meta.env.VITE_STRIPE_PRICE_GROWTH_MONTHLY, 'growth'],
    [import.meta.env.VITE_STRIPE_PRICE_GROWTH_ANNUAL, 'growth'],
  ];
  for (const [priceId, planId] of pairs) {
    if (priceId) map[priceId] = planId;
  }
  return map;
}
