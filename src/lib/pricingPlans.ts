import { FREE_PLAN, PLANS, type PlanId } from './plans';

/**
 * Price list (owner's sheet "Direct pricing" and "MSP partner program", December 2026).
 * US dollars, billed monthly under an annual agreement, so a year is 12 x the
 * monthly price. Vendor and seat numbers come from src/lib/plans.ts.
 *
 * A feature that is not in the product yet ends with "(planned)": the grid shows
 * it with a clock instead of a tick. Never list an unbuilt feature without it.
 */
type SoldPlanId = Extract<PlanId, 'starter' | 'professional' | 'business' | 'enterprise'>;

function directPlan(id: SoldPlanId, monthly: number, features: string[], popular = false) {
  const plan = PLANS[id];
  return {
    id,
    name: plan.name,
    description: plan.description,
    price: { monthly, annual: monthly * 12 },
    perVendorMonthly: monthly / plan.vendorCap,
    popular,
    features: [`Up to ${plan.vendorCap.toLocaleString('en-US')} vendors`, `${plan.seatCap} seats`, ...features],
    priceId: {
      monthly: (import.meta.env[`VITE_STRIPE_PRICE_${id.toUpperCase()}_MONTHLY`] as string | undefined) || '',
    },
  };
}

export const PRICING_PLANS = [
  directPlan('starter', 499, [
    'Everything in Free',
    'Vendor inventory',
    'Standard questionnaires',
    'Risk assessments and risk scoring',
    'Basic reporting',
  ]),
  directPlan(
    'professional',
    999,
    ['Everything in Starter', 'Remediation tracking', 'Automated reminders', 'Custom questionnaires (planned)'],
    true,
  ),
  directPlan('business', 1749, [
    'Everything in Professional',
    'Role-based access',
    'Priority support',
    'Advanced analytics (planned)',
    'Executive reporting (planned)',
  ]),
  directPlan('enterprise', 2999, [
    'Everything in Business',
    'Dedicated account support',
    'Single sign-on (planned)',
    'API integrations (planned)',
    'Custom workflows (planned)',
  ]),
];

/** Shown under the direct plans. */
export const PRICING_ADD_ONS = {
  extraVendors: { count: 100, monthly: 299 },
  onboarding: 500,
  enterpriseImplementationFrom: 2500,
};

// Free plan: no payment, plan limits only (src/lib/plans.ts FREE_PLAN).
export const FREE_PRICING_PLAN = {
  name: FREE_PLAN.name,
  description: 'Run your first vendor reviews. No card, no time limit.',
  features: [
    `Up to ${FREE_PLAN.vendorCap} vendors`,
    `${PLANS.starter.seatCap} seats`,
    'Every assessment pack (SOC 2, NIST CSF 2.0, HIPAA, PCI DSS 4.0 and more)',
    'Vendor questionnaire portal',
    'PDF vendor assessment report',
  ],
};

/**
 * Partner (MSP) program: one pool of vendors shared across the partner's client
 * organizations. Sold by email; the pool is agreed in the contract and is not
 * counted by the app.
 */
function partnerPlan(
  id: string,
  name: string,
  monthly: number,
  pooledVendors: number,
  clientOrganizations: number | 'Unlimited',
  features: string[],
) {
  return {
    id,
    name,
    price: { monthly, annual: monthly * 12 },
    features: [
      `${pooledVendors.toLocaleString('en-US')} pooled vendors`,
      `${clientOrganizations} client organizations`,
      ...features,
    ],
  };
}

export const PARTNER_PLANS = [
  partnerPlan('launch', 'Launch', 299, 100, 5, ['Multi-tenant dashboard', 'Partner support']),
  partnerPlan('growth', 'Growth', 699, 300, 15, ['Centralized risk management', 'Co-branded reports (planned)']),
  partnerPlan('scale', 'Scale', 1499, 750, 40, ['Priority partner support', 'White-label reporting (planned)']),
  partnerPlan('elite', 'Elite', 2499, 1500, 'Unlimited', [
    'Dedicated support',
    'White-label platform (planned)',
    'API (planned)',
  ]),
];

export const PARTNER_ADD_ONS = { extraPooledVendors: { count: 100, monthly: 149 } };

export function formatPrice(value: number): string {
  return value.toLocaleString('en-US');
}

/** "$4.99", "$4.00", "$3.50": the per-vendor rate at full use of the plan. */
export function formatPerVendor(value: number): string {
  return `$${value.toFixed(2)}`;
}

export type PricingPlan = (typeof PRICING_PLANS)[number];
export type PartnerPlan = (typeof PARTNER_PLANS)[number];
