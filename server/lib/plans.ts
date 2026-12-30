/**
 * SaaS plan catalog (server). Keep caps aligned with src/lib/plans.ts.
 * @see docs/ARCHITECTURE_FOUNDATION.md §4
 */

export type PlanId = 'starter' | 'professional' | 'business' | 'enterprise' | 'growth' | 'gov';

export type PlanDefinition = {
  id: PlanId;
  name: string;
  vendorCap: number;
  seatCap: number;
};

export const PLANS: Record<PlanId, PlanDefinition> = {
  starter: { id: 'starter', name: 'Starter', vendorCap: 100, seatCap: 3 },
  professional: { id: 'professional', name: 'Professional', vendorCap: 250, seatCap: 10 },
  business: { id: 'business', name: 'Business', vendorCap: 500, seatCap: 25 },
  enterprise: { id: 'enterprise', name: 'Enterprise', vendorCap: 1_000, seatCap: 100 },
  // No longer sold (Jan 2027). Kept so an org document that carries the id keeps its caps.
  growth: { id: 'growth', name: 'Growth', vendorCap: 150, seatCap: 10 },
  gov: { id: 'gov', name: 'Gov', vendorCap: 10_000, seatCap: 100 },
};

export const DEFAULT_PLAN_ID: PlanId = 'starter';

/**
 * Caps of a workspace that pays for nothing: what sign-up writes (firestore.rules
 * accepts exactly this shape) and what an ended subscription goes back to. Fixed
 * here on purpose, so they do not follow the paid Starter plan's caps.
 */
export const UNPAID_CAPS = { planId: DEFAULT_PLAN_ID, vendorCap: 25, seatCap: 3 } as const;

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
 * When Free begins, in epoch ms. On the local emulator stack (GUARDENTRA_LOCAL_DEMO=1)
 * every workspace counts as new, so the limit can be exercised on any date.
 * A hosted build cannot run with it: server/loadEnv.ts refuses to start with this flag outside the isolated local demo.
 */
export function freePlanStartsAtMs(): number {
  if (process.env.GUARDENTRA_LOCAL_DEMO === '1') return 0;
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
        ? UNPAID_CAPS.vendorCap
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

/** Env-backed Stripe price → plan map (server secrets / App Hosting env). */
export function buildServerStripePriceMap(
  env: NodeJS.ProcessEnv = process.env
): Partial<Record<string, PlanId>> {
  const map: Partial<Record<string, PlanId>> = {};
  const pairs: [string | undefined, PlanId][] = [
    [env.STRIPE_PRICE_STARTER_MONTHLY || env.VITE_STRIPE_PRICE_STARTER_MONTHLY, 'starter'],
    [env.STRIPE_PRICE_STARTER_ANNUAL || env.VITE_STRIPE_PRICE_STARTER_ANNUAL, 'starter'],
    [env.STRIPE_PRICE_PROFESSIONAL_MONTHLY || env.VITE_STRIPE_PRICE_PROFESSIONAL_MONTHLY, 'professional'],
    [env.STRIPE_PRICE_BUSINESS_MONTHLY || env.VITE_STRIPE_PRICE_BUSINESS_MONTHLY, 'business'],
    [env.STRIPE_PRICE_ENTERPRISE_MONTHLY || env.VITE_STRIPE_PRICE_ENTERPRISE_MONTHLY, 'enterprise'],
    [env.STRIPE_PRICE_GROWTH_MONTHLY || env.VITE_STRIPE_PRICE_GROWTH_MONTHLY, 'growth'],
    [env.STRIPE_PRICE_GROWTH_ANNUAL || env.VITE_STRIPE_PRICE_GROWTH_ANNUAL, 'growth'],
  ];
  for (const [priceId, planId] of pairs) {
    if (priceId) map[priceId] = planId;
  }
  return map;
}

/**
 * Prices a new checkout may be opened for: the plans sold today, monthly only.
 * The wider map above still resolves a retired price for a subscription that
 * already exists, but nobody can newly buy one.
 */
export function buildServerCheckoutPriceMap(
  env: NodeJS.ProcessEnv = process.env
): Partial<Record<string, PlanId>> {
  const map: Partial<Record<string, PlanId>> = {};
  for (const planId of ['starter', 'professional', 'business', 'enterprise'] as const) {
    const name = `STRIPE_PRICE_${planId.toUpperCase()}_MONTHLY`;
    const priceId = env[name] || env[`VITE_${name}`];
    if (priceId) map[priceId] = planId;
  }
  return map;
}

export function resolvePlanIdFromPriceId(
  priceId: string | null | undefined,
  priceMap: Partial<Record<string, PlanId>> = buildServerStripePriceMap()
): PlanId | null {
  if (!priceId) return null;
  return priceMap[priceId] || null;
}

/**
 * Checkout may open a session only for an exact server-catalog price.
 * An unknown price must not fall back to Starter: that fallback used to stamp
 * Starter into session metadata, and the webhook then activated it.
 */
export function catalogPlanIdForCheckoutPrice(
  priceId: unknown,
  priceMap: Partial<Record<string, PlanId>>,
): PlanId | null {
  if (typeof priceId !== 'string' || priceId.length === 0) return null;
  return resolvePlanIdFromPriceId(priceId, priceMap);
}

/**
 * A completed checkout activates the subscription price's plan only.
 * Session metadata is not a plan source.
 */
export function planIdForCompletedCheckout(
  subscriptionPriceId: string | null | undefined,
  priceMap: Partial<Record<string, PlanId>>,
): PlanId | null {
  return resolvePlanIdFromPriceId(subscriptionPriceId, priceMap);
}
