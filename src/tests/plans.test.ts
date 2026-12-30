import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PLAN_ID,
  DEFAULT_SEAT_CAP,
  DEFAULT_VENDOR_CAP,
  effectiveVendorEntitlement,
  getPlan,
  planCaps,
  PLANS,
  resolvePlanIdFromPriceId,
} from '../lib/plans';
import * as serverPlans from '../../server/lib/plans';
import { readFileSync } from 'node:fs';
import path from 'node:path';

describe('plans catalog', () => {
  it('sign-up caps stay at what firestore.rules accepts, whatever paid Starter allows', () => {
    expect(DEFAULT_PLAN_ID).toBe('starter');
    expect(DEFAULT_VENDOR_CAP).toBe(25);
    expect(DEFAULT_SEAT_CAP).toBe(3);
    const rules = readFileSync(path.resolve(__dirname, '../../firestore.rules'), 'utf8');
    expect(rules).toContain(`d.get('vendorCap', 25) == ${DEFAULT_VENDOR_CAP}`);
    expect(rules).toContain(`d.get('seatCap', 3) == ${DEFAULT_SEAT_CAP}`);
  });

  it('sold plans carry the vendor numbers of the December 2026 price sheet, same on the server', () => {
    expect([PLANS.starter, PLANS.professional, PLANS.business, PLANS.enterprise].map((p) => p.vendorCap)).toEqual([
      100, 250, 500, 1000,
    ]);
    for (const id of Object.keys(PLANS) as (keyof typeof PLANS)[]) {
      expect(serverPlans.planCaps(id)).toEqual(planCaps(id));
      expect(serverPlans.PLANS[id].name).toBe(PLANS[id].name);
    }
    expect(Object.keys(serverPlans.PLANS).sort()).toEqual(Object.keys(PLANS).sort());
    expect(serverPlans.UNPAID_CAPS).toEqual({ planId: 'starter', vendorCap: DEFAULT_VENDOR_CAP, seatCap: DEFAULT_SEAT_CAP });
    // A Starter document with no stored cap: 25 unless it is being paid for.
    for (const plans of [serverPlans, { effectiveVendorEntitlement }]) {
      expect(plans.effectiveVendorEntitlement({ planId: 'starter', subscriptionStatus: 'none', createdAtMs: 0, startsAtMs: 1 }).vendorCap).toBe(25);
      expect(plans.effectiveVendorEntitlement({ planId: 'starter', subscriptionStatus: 'active', createdAtMs: 0, startsAtMs: 1 }).vendorCap).toBe(100);
    }
    // A new checkout opens only for a plan sold today; a retired price still resolves for the webhook.
    const env = { STRIPE_PRICE_GROWTH_MONTHLY: 'p_g', STRIPE_PRICE_STARTER_ANNUAL: 'p_sa', STRIPE_PRICE_BUSINESS_MONTHLY: 'p_b' } as unknown as NodeJS.ProcessEnv;
    expect(serverPlans.buildServerCheckoutPriceMap(env)).toEqual({ p_b: 'business' });
    expect(serverPlans.buildServerStripePriceMap(env)).toMatchObject({ p_g: 'growth', p_sa: 'starter', p_b: 'business' });
    expect(serverPlans.isPlanId('constructor')).toBe(false);
    expect(getPlan('toString').id).toBe('starter');
  });

  it('plans that are no longer sold keep their stored caps', () => {
    expect(PLANS.growth.vendorCap).toBe(150);
    expect(PLANS.growth.seatCap).toBe(10);
  });

  it('getPlan falls back to Starter for unknown ids', () => {
    expect(getPlan('nope').id).toBe('starter');
    expect(planCaps('growth')).toEqual({
      planId: 'growth',
      vendorCap: 150,
      seatCap: 10,
    });
  });

  it('resolvePlanIdFromPriceId maps configured price ids', () => {
    const map = {
      price_starter_m: 'starter' as const,
      price_growth_a: 'growth' as const,
    };
    expect(resolvePlanIdFromPriceId('price_growth_a', map)).toBe('growth');
    expect(resolvePlanIdFromPriceId('price_unknown', map)).toBeNull();
  });
});
