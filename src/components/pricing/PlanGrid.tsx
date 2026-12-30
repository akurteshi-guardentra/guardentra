import React from 'react';
import { CheckCircle2, Clock } from 'lucide-react';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../ui/card';
import {
  FREE_PRICING_PLAN,
  PARTNER_ADD_ONS,
  PARTNER_PLANS,
  PRICING_ADD_ONS,
  PRICING_PLANS,
  formatPerVendor,
  formatPrice,
  type PartnerPlan,
  type PricingPlan,
} from '../../lib/pricingPlans';

/** A planned item is not in the plan yet, so it gets a clock and no tick. */
function FeatureList({ features }: { features: string[] }) {
  return (
    <ul className="space-y-3">
      {features.map((feature) => (
        <li key={feature} className="flex items-start gap-3 text-sm text-slate-300">
          {feature.endsWith('(planned)') ? (
            <Clock className="h-5 w-5 shrink-0 text-slate-400" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-5 w-5 shrink-0 text-primary-text" aria-hidden="true" />
          )}
          <span>{feature}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The plan cards, shared by the signed-in Pricing page and the public one.
 * Presentation only: the caller supplies each plan's button and what sits
 * under the Free plan (a note when signed in, a sign-up link when not).
 */
export function PlanGrid({
  renderAction,
  freeAction,
}: {
  freeAction: React.ReactNode;
  renderAction: (plan: PricingPlan) => React.ReactNode;
}) {
  return (
    <>
    <div className="mt-12 grid gap-6 md:grid-cols-2 xl:grid-cols-5">
      <div className="relative" data-testid="pricing-free-plan">
        <Card className="relative flex h-full flex-col overflow-hidden">
          <CardHeader>
            <CardTitle className="text-xl text-white">{FREE_PRICING_PLAN.name}</CardTitle>
            <CardDescription className="min-h-10 xl:min-h-15">{FREE_PRICING_PLAN.description}</CardDescription>
          </CardHeader>
          <CardContent className="flex-1">
            <div className="mb-6">
              <span className="text-4xl font-bold text-white">$0</span>
            </div>
            <FeatureList features={FREE_PRICING_PLAN.features} />
          </CardContent>
          <CardFooter>{freeAction}</CardFooter>
        </Card>
      </div>
      {PRICING_PLANS.map((plan) => {
        const popular = plan.popular;
        return (
          <div key={plan.id} className="relative">
            {popular && (
              <div className="absolute -top-4 left-0 right-0 z-10 flex justify-center">
                <span className="rounded-full bg-gradient-to-r from-blue-600 to-emerald-700 px-3 py-1 text-xs font-bold text-white shadow-[0_0_15px_rgba(37,99,235,0.5)]">
                  Recommended
                </span>
              </div>
            )}
            <Card
              className={`relative flex h-full flex-col overflow-hidden ${popular ? 'border-blue-500/50 bg-blue-950/20 shadow-[0_0_30px_rgba(37,99,235,0.15)]' : ''}`}
            >
              <CardHeader>
                <CardTitle className="text-xl text-white">{plan.name}</CardTitle>
                <CardDescription className="min-h-10 xl:min-h-15">{plan.description}</CardDescription>
              </CardHeader>
              <CardContent className="flex-1">
                <div className="mb-6">
                  {/* Wraps instead of being cut off when the card is narrow (signed-in page on a laptop). */}
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-4xl font-bold text-white xl:text-3xl">${formatPrice(plan.price.monthly)}</span>
                    <span className="text-slate-400">/month</span>
                  </div>
                  <p className="mt-2 text-xs text-slate-400">
                    ${formatPrice(plan.price.annual)} a year · {formatPerVendor(plan.perVendorMonthly)} per vendor a month
                  </p>
                </div>
                <FeatureList features={plan.features} />
              </CardContent>
              <CardFooter>{renderAction(plan)}</CardFooter>
            </Card>
          </div>
        );
      })}
    </div>
    <p className="mx-auto mt-8 max-w-3xl text-center text-sm text-slate-300" data-testid="pricing-terms">
      Prices in US dollars, billed monthly under an annual agreement. The per-vendor rate assumes the plan is fully
      used. {PRICING_ADD_ONS.extraVendors.count} more vendors: ${formatPrice(PRICING_ADD_ONS.extraVendors.monthly)} a
      month. Standard onboarding: ${formatPrice(PRICING_ADD_ONS.onboarding)}. Enterprise implementation from $
      {formatPrice(PRICING_ADD_ONS.enterpriseImplementationFrom)}.
    </p>
    </>
  );
}

/**
 * The partner (MSP) program cards. Presentation only, like PlanGrid: the caller
 * supplies each plan's button.
 */
export function PartnerPlanGrid({ renderAction }: { renderAction: (plan: PartnerPlan) => React.ReactNode }) {
  return (
    <section className="mt-20" aria-labelledby="partner-pricing-title" data-testid="pricing-partner-program">
      <div className="space-y-3 text-center">
        <h2 id="partner-pricing-title" className="font-display text-2xl font-bold tracking-tight text-white md:text-3xl">
          Partner program for managed service providers
        </h2>
        <p className="mx-auto max-w-2xl text-sm leading-relaxed text-slate-300">
          Wholesale prices. One pool of vendors that you share across your client organizations.
        </p>
      </div>
      <div className="mt-10 grid gap-6 md:grid-cols-2 xl:grid-cols-4">
        {PARTNER_PLANS.map((plan) => (
          <Card key={plan.id} className="relative flex h-full flex-col overflow-hidden">
            <CardHeader>
              <CardTitle className="text-xl text-white">{plan.name}</CardTitle>
            </CardHeader>
            <CardContent className="flex-1">
              <div className="mb-6">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-4xl font-bold text-white xl:text-3xl">${formatPrice(plan.price.monthly)}</span>
                  <span className="text-slate-400">/month</span>
                </div>
                <p className="mt-2 text-xs text-slate-400">${formatPrice(plan.price.annual)} a year</p>
              </div>
              <FeatureList features={plan.features} />
            </CardContent>
            <CardFooter>{renderAction(plan)}</CardFooter>
          </Card>
        ))}
      </div>
      <p className="mx-auto mt-8 max-w-3xl text-center text-sm text-slate-300">
        {PARTNER_ADD_ONS.extraPooledVendors.count} more pooled vendors: $
        {formatPrice(PARTNER_ADD_ONS.extraPooledVendors.monthly)} a month. Managed assessment services by quote.
      </p>
    </section>
  );
}
