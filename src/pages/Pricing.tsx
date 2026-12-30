import { PAGE_INTRO_CLASS, PAGE_TITLE_CLASS } from '../components/ui/typography';
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, AlertCircle } from 'lucide-react';
import { Button } from '@/src/components/ui/button';
import { useAuth } from '../lib/AuthContext';
import { authHeaders } from '../lib/authHeaders';
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from '../lib/brand';
import { PartnerPlanGrid, PlanGrid } from '../components/pricing/PlanGrid';
import { useCurrentPlanCard } from '../lib/usePlanFeature';
import { isPaidSubscriptionStatus } from '../lib/plans';

export function Pricing() {
  const { t } = useTranslation();
  const { user, profile } = useAuth();
  const [loadingPlan, setLoadingPlan] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Trial and overdue count as subscribed too: no second checkout from this page.
  const hasActiveSubscription = isPaidSubscriptionStatus(profile?.subscriptionStatus);
  // The workspace's own plan, so its card says so instead of offering to start it again.
  const currentCard = useCurrentPlanCard();
  const stripeConfigured = Boolean(
    import.meta.env.VITE_STRIPE_PRICE_STARTER_MONTHLY &&
      import.meta.env.VITE_STRIPE_PRICE_PROFESSIONAL_MONTHLY &&
      import.meta.env.VITE_STRIPE_PRICE_BUSINESS_MONTHLY &&
      import.meta.env.VITE_STRIPE_PRICE_ENTERPRISE_MONTHLY
  );

  const handleSubscribe = async (priceId: string, subject = 'Start a Guardentra plan') => {
    if (!priceId || !stripeConfigured) {
      // Online checkout is not switched on yet: start the plan by email instead.
      window.location.href = `${SUPPORT_MAILTO}?subject=${encodeURIComponent(subject)}`;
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

      </div>

      <PlanGrid
        freeAction={
          <p className="w-full rounded-md border border-white/10 bg-white/5 px-4 py-2 text-center text-sm text-slate-200">
            {currentCard === 'free'
              ? 'Your current plan'
              : hasActiveSubscription || currentCard
                ? 'Included in every plan'
                : 'Every new workspace starts here'}
          </p>
        }
        renderAction={(plan) => {
          const priceId = plan.priceId.monthly;
          // A workspace whose own plan is known changes plan by email; the old "Current Plan"
          // label on every card would contradict the one card that is marked.
          const ownPlanKnown = currentCard !== null && currentCard !== 'free';
          const checkoutDisabled = hasActiveSubscription && !ownPlanKnown;
          if (currentCard === plan.id) {
            return (
              <p
                className="w-full rounded-md border border-emerald-400/30 bg-emerald-500/10 px-4 py-2 text-center text-sm font-medium text-emerald-200"
                data-testid="pricing-current-plan"
              >
                Your current plan
              </p>
            );
          }
          return (
            <Button
              className={`w-full ${plan.popular ? 'bg-primary hover:bg-primary/90 text-white' : 'bg-white/5 hover:bg-white/10 text-white border border-white/10'} ${checkoutDisabled ? 'opacity-50 cursor-not-allowed' : ''}`}
              onClick={() => (ownPlanKnown ? handleSubscribe('', 'Change my Guardentra plan') : handleSubscribe(priceId))}
              disabled={(Boolean(priceId) && loadingPlan === priceId) || checkoutDisabled}
            >
              {priceId && loadingPlan === priceId ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : ownPlanKnown ? (
                'Email us to change plan'
              ) : hasActiveSubscription ? (
                t('pricing.current_plan')
              ) : !stripeConfigured || !priceId ? (
                'Email us to start'
              ) : (
                t('pricing.subscribe')
              )}
            </Button>
          );
        }}
      />

      <PartnerPlanGrid
        renderAction={() => (
          <a
            href={`${SUPPORT_MAILTO}?subject=${encodeURIComponent('Guardentra partner program')}`}
            className="inline-flex h-10 w-full items-center justify-center rounded-md border border-white/10 bg-white/5 px-4 text-sm font-medium text-white hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text"
          >
            Talk to us
          </a>
        )}
      />
    </div>
  );
}
