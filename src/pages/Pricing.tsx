import { PAGE_INTRO_CLASS, PAGE_TITLE_CLASS } from '../components/ui/typography';
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, Sparkles, Loader2, AlertCircle } from 'lucide-react';
import { Button } from '@/src/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle, CardFooter } from '@/src/components/ui/card';
import { useAuth } from '../lib/AuthContext';
import { authHeaders } from '../lib/authHeaders';
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from '../lib/brand';
import { FREE_PLAN, PLANS } from '../lib/plans';

// Caps/labels from src/lib/plans.ts (ARCHITECTURE_FOUNDATION.md §4).
const plans = [
  {
    id: 'starter' as const,
    name: PLANS.starter.name,
    description: PLANS.starter.description,
    price: { monthly: 149, annual: 1490 },
    features: [
      `Up to ${PLANS.starter.vendorCap} vendors`,
      `${PLANS.starter.seatCap} seats`,
      'Vendor questionnaire portal + evidence',
      'Audit Lab (1 assessment pack)',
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
      'Multi-pack questionnaires + bulk CSV',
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
const freePlanFeatures = [
  `Up to ${FREE_PLAN.vendorCap} vendors`,
  `${PLANS.starter.seatCap} seats`,
  'Every assessment pack (SOC 2, NIST CSF 2.0, HIPAA, PCI DSS 4.0 and more)',
  'Vendor questionnaire portal',
  'PDF vendor assessment report',
];

function formatPrice(value: number | 'Custom'): string {
  return typeof value === 'number' ? value.toLocaleString('en-US') : value;
}

export function Pricing() {
  const { t } = useTranslation();
  const { user, profile } = useAuth();
  const [isAnnual, setIsAnnual] = useState(true);
  const [loadingPlan, setLoadingPlan] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const hasActiveSubscription = profile?.subscriptionStatus === 'active';
  const stripeConfigured = Boolean(
    import.meta.env.VITE_STRIPE_PRICE_STARTER_MONTHLY &&
      import.meta.env.VITE_STRIPE_PRICE_STARTER_ANNUAL &&
      import.meta.env.VITE_STRIPE_PRICE_GROWTH_MONTHLY &&
      import.meta.env.VITE_STRIPE_PRICE_GROWTH_ANNUAL
  );

  const handleSubscribe = async (priceId: string) => {
    if (priceId === 'contact_sales') {
      window.location.href = SUPPORT_MAILTO;
      return;
    }
    if (!priceId || !stripeConfigured) {
      // Online checkout is not switched on yet: start the plan by email instead.
      window.location.href = `${SUPPORT_MAILTO}?subject=${encodeURIComponent('Start a Guardentra plan')}`;
      return;
    }

    setError(null);
    setLoadingPlan(priceId);
    try {
      const response = await fetch('/api/stripe/create-checkout-session', {
        method: 'POST',
        headers: await authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ priceId, userId: user?.uid, email: user?.email }),
      });
      const data = await response.json();
      if (!response.ok || !data.url) {
        throw new Error(data.error || 'Could not start checkout.');
      }
      window.location.href = data.url;
    } catch (ex: any) {
      setError(ex?.message || 'Could not start checkout.');
      setLoadingPlan(null);
    }
  };

  return (
    <div className="relative mx-auto h-full max-w-7xl space-y-8">
      {error && (
        <div className="fixed top-24 right-6 z-50 p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs font-semibold shadow-2xl backdrop-blur-md flex items-center gap-2 max-w-sm">
          <AlertCircle className="h-4 w-4 text-rose-400 shrink-0" />
          {error}
        </div>
      )}

      <div className="text-center space-y-4">
        <h1 className={PAGE_TITLE_CLASS}>{t('pricing.title')}</h1>
        <p className={`${PAGE_INTRO_CLASS} mx-auto max-w-2xl`}>
          {t('pricing.subtitle')}
        </p>
        {!stripeConfigured && (
          <p className="mx-auto max-w-xl rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3 text-sm text-slate-300">
            Online checkout is coming soon. To start or change a plan today, email{' '}
            <a href={SUPPORT_MAILTO} className="text-primary-text underline-offset-2 hover:underline">
              {SUPPORT_EMAIL}
            </a>
            .
          </p>
        )}

        <div className="flex items-center justify-center gap-3 mt-8">
          <span className={`text-sm ${!isAnnual ? 'text-white' : 'text-slate-400'}`}>{t('pricing.monthly')}</span>
          <button
            type="button"
            role="switch"
            aria-checked={isAnnual}
            aria-label="Bill annually"
            onClick={() => setIsAnnual(!isAnnual)}
            className="relative inline-flex h-6 w-11 items-center rounded-full bg-primary/20 border border-primary/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text"
          >
            <span className={`inline-block h-4 w-4 transform rounded-full bg-primary transition-transform ${isAnnual ? 'translate-x-6' : 'translate-x-1'}`} />
          </button>
          <span className={`text-sm ${isAnnual ? 'text-white' : 'text-slate-400'}`}>{t('pricing.annually')}</span>
          <span className="ml-2 inline-flex items-center rounded-full bg-emerald-500/10 px-2 py-1 text-xs font-medium text-emerald-400 ring-1 ring-inset ring-emerald-500/20">
            2 months free
          </span>
        </div>
      </div>

      <div className="mt-12 grid gap-8 md:grid-cols-2 xl:grid-cols-4">
        <div className="relative" data-testid="pricing-free-plan">
          <Card className="relative flex h-full flex-col overflow-hidden">
            <CardHeader>
              <CardTitle className="text-xl text-white">{FREE_PLAN.name}</CardTitle>
              <CardDescription className="h-10">
                Run your first vendor reviews. No card, no time limit.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex-1">
              <div className="mb-6">
                <span className="text-4xl font-bold text-white">$0</span>
              </div>
              <ul className="space-y-3">
                {freePlanFeatures.map((feature) => (
                  <li key={feature} className="flex items-start gap-3 text-sm text-slate-300">
                    <CheckCircle2 className="h-5 w-5 shrink-0 text-primary-text" />
                    <span>{feature}</span>
                  </li>
                ))}
              </ul>
            </CardContent>
            <CardFooter>
              <p className="w-full rounded-md border border-white/10 bg-white/5 px-4 py-2 text-center text-sm text-slate-200">
                {hasActiveSubscription ? 'Included in every plan' : 'Every new workspace starts here'}
              </p>
            </CardFooter>
          </Card>
        </div>
        {plans.map((plan) => (
          <div key={plan.id} className="relative">
            {plan.popular && (
              <div className="absolute -top-4 left-0 right-0 flex justify-center z-10">
                <span className="bg-gradient-to-r from-blue-500 to-emerald-500 text-white text-xs font-bold px-3 py-1 rounded-full flex items-center gap-1 shadow-[0_0_15px_rgba(37,99,235,0.5)]">
                  <Sparkles className="h-3 w-3" /> Most Popular
                </span>
              </div>
            )}
            <Card className={`h-full flex flex-col relative overflow-hidden ${plan.popular ? 'border-blue-500/50 shadow-[0_0_30px_rgba(37,99,235,0.15)] bg-blue-950/20' : ''}`}>
              {plan.popular && (
                <div className="absolute top-0 right-0 w-32 h-32 bg-blue-500/10 rounded-full blur-3xl -mr-16 -mt-16 pointer-events-none" />
              )}
              <CardHeader>
                <CardTitle className="text-xl text-white">{plan.name}</CardTitle>
                <CardDescription className="h-10">{plan.description}</CardDescription>
              </CardHeader>
              <CardContent className="flex-1">
                <div className="mb-6">
                  <span className="text-4xl font-bold text-white">
                    {typeof plan.price.monthly === 'number' ? '$' : ''}
                    {formatPrice(isAnnual ? plan.price.annual : plan.price.monthly)}
                  </span>
                  {typeof plan.price.monthly === 'number' && (
                    <span className="text-slate-400 ml-2">/{isAnnual ? 'year' : 'month'}</span>
                  )}
                </div>
                <ul className="space-y-3">
                  {plan.features.map((feature, i) => (
                    <li key={i} className="flex items-start gap-3 text-sm text-slate-300">
                      <CheckCircle2 className="h-5 w-5 text-primary-text shrink-0" />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
              <CardFooter>
                {(() => {
                  const priceId = isAnnual ? plan.priceId.annually : plan.priceId.monthly;
                  const checkoutDisabled =
                    plan.id !== 'gov' &&
                    hasActiveSubscription;
                  return (
                    <Button
                      className={`w-full ${plan.popular ? 'bg-primary hover:bg-primary/90 text-white' : 'bg-white/5 hover:bg-white/10 text-white border border-white/10'} ${checkoutDisabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                      onClick={() => handleSubscribe(priceId)}
                      disabled={
                        loadingPlan === priceId ||
                        hasActiveSubscription
                      }
                    >
                      {loadingPlan === priceId ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : hasActiveSubscription ? (
                        t('pricing.current_plan')
                      ) : plan.id === 'gov' ? (
                        'Contact sales'
                      ) : !stripeConfigured || !priceId ? (
                        'Email us to start'
                      ) : (
                        t('pricing.subscribe')
                      )}
                    </Button>
                  );
                })()}
              </CardFooter>
            </Card>
          </div>
        ))}
      </div>
    </div>
  );
}
