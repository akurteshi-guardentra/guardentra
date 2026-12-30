import React from 'react';
import { Link } from 'react-router-dom';
import { PartnerPlanGrid, PlanGrid } from '../components/pricing/PlanGrid';
import { PublicFooter, PublicHeader } from '../components/public/PublicChrome';
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from '../lib/brand';
import { FREE_PLAN } from '../lib/plans';
import { usePageTitle } from '../lib/pageTitle';

const START_MAILTO = `${SUPPORT_MAILTO}?subject=${encodeURIComponent('Start a Guardentra plan')}`;
const PARTNER_MAILTO = `${SUPPORT_MAILTO}?subject=${encodeURIComponent('Guardentra partner program')}`;

const ACTION_CLASS =
  'inline-flex h-10 w-full items-center justify-center rounded-md px-4 text-sm font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text';

/**
 * Pricing for visitors who are not signed in. Static: no sign-in state and no
 * checkout. Free starts with sign-up; paid plans start by email until online
 * checkout is switched on.
 */
export function PublicPricing() {
  usePageTitle('Pricing');

  return (
    <div className="min-h-screen bg-background text-white selection:bg-blue-500/30">
      <PublicHeader />
      <main className="container mx-auto max-w-7xl px-6 pb-24 pt-10 md:pt-16">
        <div className="space-y-4 text-center">
          <h1 className="font-display text-4xl font-bold tracking-tight md:text-5xl">Published prices. No sales call to see them.</h1>
          <p className="mx-auto max-w-2xl text-lg leading-relaxed text-slate-300">
            Start free with up to {FREE_PLAN.vendorCap} vendors, then flat plans in US dollars, billed monthly. Every plan includes the
            vendor questionnaire portal and a recorded decision for each review.
          </p>
        </div>

        <PlanGrid
          freeAction={
            <Link to="/login?signup=1" className={`${ACTION_CLASS} border border-white/10 bg-white/5 hover:bg-white/10`}>
              Start free
            </Link>
          }
          renderAction={(plan) => (
            <a
              href={START_MAILTO}
              className={`${ACTION_CLASS} ${plan.popular ? 'bg-primary hover:bg-primary/90' : 'border border-white/10 bg-white/5 hover:bg-white/10'}`}
            >
              Email us to start
            </a>
          )}
        />

        <PartnerPlanGrid
          renderAction={() => (
            <a href={PARTNER_MAILTO} className={`${ACTION_CLASS} border border-white/10 bg-white/5 hover:bg-white/10`}>
              Talk to us
            </a>
          )}
        />

        <div className="mx-auto mt-12 max-w-2xl space-y-3 text-center text-sm text-slate-300">
          <p>
            Online checkout is coming soon. To start a plan today, email{' '}
            <a href={START_MAILTO} className="text-primary-text underline underline-offset-2 hover:text-white">
              {SUPPORT_EMAIL}
            </a>
            . Items marked planned are not available yet.
          </p>
          <p>
            Already have an account?{' '}
            <Link to="/login" className="text-primary-text underline underline-offset-2 hover:text-white">
              Sign in
            </Link>
          </p>
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
