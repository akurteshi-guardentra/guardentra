/**
 * SaaS plan catalog — single source for Starter / Growth / Gov caps and labels.
 * Keep in sync with server/lib/plans.ts (Stripe webhook applies the same caps).
 * @see docs/ARCHITECTURE_FOUNDATION.md §4
 */

export type PlanId = 'starter' | 'growth' | 'gov';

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
    vendorCap: 25,
    seatCap: 3,
    description: 'Vendor risk reviews for teams moving off spreadsheets.',
  },
  growth: {
    id: 'growth',
    name: 'Growth',
    vendorCap: 150,
    seatCap: 10,
    description: 'More vendors, more assessment packs, more seats.',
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
export const DEFAULT_VENDOR_CAP = PLANS.starter.vendorCap;
export const DEFAULT_SEAT_CAP = PLANS.starter.seatCap;

export function isPlanId(value: unknown): value is PlanId {
  return value === 'starter' || value === 'growth' || value === 'gov';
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
    [import.meta.env.VITE_STRIPE_PRICE_GROWTH_MONTHLY, 'growth'],
    [import.meta.env.VITE_STRIPE_PRICE_GROWTH_ANNUAL, 'growth'],
  ];
  for (const [priceId, planId] of pairs) {
    if (priceId) map[priceId] = planId;
  }
  return map;
}
