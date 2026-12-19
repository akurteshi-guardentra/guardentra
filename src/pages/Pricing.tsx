import { PAGE_INTRO_CLASS, PAGE_TITLE_CLASS } from '../components/ui/typography';
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, AlertCircle } from 'lucide-react';
import { Button } from '@/src/components/ui/button';
import { useAuth } from '../lib/AuthContext';
import { authHeaders } from '../lib/authHeaders';
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from '../lib/brand';
import { PlanGrid } from '../components/pricing/PlanGrid';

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

      <PlanGrid
        isAnnual={isAnnual}
        freeAction={
          <p className="w-full rounded-md border border-white/10 bg-white/5 px-4 py-2 text-center text-sm text-slate-200">
            {hasActiveSubscription ? 'Included in every plan' : 'Every new workspace starts here'}
          </p>
        }
        renderAction={(plan) => {
          const priceId = isAnnual ? plan.priceId.annually : plan.priceId.monthly;
          const checkoutDisabled = plan.id !== 'gov' && hasActiveSubscription;
          return (
            <Button
              className={`w-full ${plan.popular ? 'bg-primary hover:bg-primary/90 text-white' : 'bg-white/5 hover:bg-white/10 text-white border border-white/10'} ${checkoutDisabled ? 'opacity-50 cursor-not-allowed' : ''}`}
              onClick={() => handleSubscribe(priceId)}
              disabled={loadingPlan === priceId || hasActiveSubscription}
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
        }}
      />
    </div>
  );
}
