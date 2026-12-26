import React from 'react';
import { CheckCircle2, Clock } from 'lucide-react';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../ui/card';
import { FREE_PRICING_PLAN, PRICING_PLANS, formatPrice, type PricingPlan } from '../../lib/pricingPlans';

/**
 * The plan cards, shared by the signed-in Pricing page and the public one.
 * Presentation only: the caller supplies each plan's button and what sits
 * under the Free plan (a note when signed in, a sign-up link when not).
 */
export function PlanGrid({
  isAnnual,
  renderAction,
  freeAction,
}: {
  isAnnual: boolean;
  freeAction: React.ReactNode;
  renderAction: (plan: PricingPlan) => React.ReactNode;
}) {
  return (
    <div className="mt-12 grid gap-8 md:grid-cols-2 xl:grid-cols-4">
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
            <ul className="space-y-3">
              {FREE_PRICING_PLAN.features.map((feature) => (
                <li key={feature} className="flex items-start gap-3 text-sm text-slate-300">
                  <CheckCircle2 className="h-5 w-5 shrink-0 text-primary-text" aria-hidden="true" />
                  <span>{feature}</span>
                </li>
              ))}
            </ul>
          </CardContent>
          <CardFooter>{freeAction}</CardFooter>
        </Card>
      </div>
      {PRICING_PLANS.map((plan) => {
        const popular = 'popular' in plan && plan.popular;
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
                  <span className="text-4xl font-bold text-white">
                    {typeof plan.price.monthly === 'number' ? '$' : ''}
                    {formatPrice(isAnnual ? plan.price.annual : plan.price.monthly)}
                  </span>
                  {typeof plan.price.monthly === 'number' && (
                    <span className="ml-2 text-slate-400">/{isAnnual ? 'year' : 'month'}</span>
                  )}
                </div>
                <ul className="space-y-3">
                  {plan.features.map((feature) => (
                    <li key={feature} className="flex items-start gap-3 text-sm text-slate-300">
                      {/* A planned item is not in the plan yet, so it gets no tick. */}
                      {feature.endsWith('(planned)') ? (
                        <Clock className="h-5 w-5 shrink-0 text-slate-400" aria-hidden="true" />
                      ) : (
                        <CheckCircle2 className="h-5 w-5 shrink-0 text-primary-text" aria-hidden="true" />
                      )}
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
              <CardFooter>{renderAction(plan)}</CardFooter>
            </Card>
          </div>
        );
      })}
    </div>
  );
}
