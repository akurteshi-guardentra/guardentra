import { FREE_PLAN, PLANS } from './plans';

// Caps/labels from src/lib/plans.ts (ARCHITECTURE_FOUNDATION.md §4).
export const PRICING_PLANS = [
  {
    id: 'starter' as const,
    name: PLANS.starter.name,
    description: PLANS.starter.description,
    price: { monthly: 149, annual: 1490 },
    features: [
      `Up to ${PLANS.starter.vendorCap} vendors`,
      `${PLANS.starter.seatCap} seats`,
      'Everything in Free',
      'Audit Lab',
      'Vendor register export (Markdown)',
    ],
    priceId: {
      monthly: import.meta.env.VITE_STRIPE_PRICE_STARTER_MONTHLY || '',
      annually: import.meta.env.VITE_STRIPE_PRICE_STARTER_ANNUAL || '',
    },
  },
  {
    id: 'growth' as const,
    name: PLANS.growth.name,
    description: PLANS.growth.description,
    price: { monthly: 399, annual: 3990 },
    popular: true,
    features: [
      `Up to ${PLANS.growth.vendorCap} vendors`,
      `${PLANS.growth.seatCap} seats`,
      'Everything in Starter',
      'Bulk vendor import (CSV)',
    ],
    priceId: {
      monthly: import.meta.env.VITE_STRIPE_PRICE_GROWTH_MONTHLY || '',
      annually: import.meta.env.VITE_STRIPE_PRICE_GROWTH_ANNUAL || '',
    },
  },
  {
    id: 'gov' as const,
    name: PLANS.gov.name,
    description: PLANS.gov.description,
    price: { monthly: 'Custom' as const, annual: 'Custom' as const },
    features: [
      'Higher/unlimited vendors',
      'SSO / SAML (planned)',
      'Dedicated staging environment (planned)',
      'BAA / DPA process (planned)',
      'Negotiated add-on modules',
    ],
    priceId: {
      monthly: 'contact_sales',
      annually: 'contact_sales',
    },
  },
];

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

export function formatPrice(value: number | 'Custom'): string {
  return typeof value === 'number' ? value.toLocaleString('en-US') : value;
}

export type PricingPlan = (typeof PRICING_PLANS)[number];
