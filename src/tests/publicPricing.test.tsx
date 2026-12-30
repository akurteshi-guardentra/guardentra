import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PublicPricing } from '../pages/PublicPricing';
import { FREE_PLAN, PLANS } from '../lib/plans';
import { UNSUPPORTED_AUTHORITY_CLAIM_RE } from '../lib/vendor/safePackWording';

function renderPage() {
  return render(
    <MemoryRouter>
      <PublicPricing />
    </MemoryRouter>,
  );
}

describe('public pricing page', () => {
  it('shows the monthly prices and plan limits without signing in', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Published prices');
    const free = screen.getByTestId('pricing-free-plan');
    expect(free).toHaveTextContent('$0');
    expect(free).toHaveTextContent(`Up to ${FREE_PLAN.vendorCap} vendors`);
    // The header button and the Free plan card both open sign-up.
    const startFree = screen.getAllByRole('link', { name: 'Start free' });
    expect(startFree).toHaveLength(2);
    for (const link of startFree) expect(link).toHaveAttribute('href', '/login?signup=1');
    // The header never opens an email program: a demo request stays on the home page.
    expect(screen.queryByRole('link', { name: 'Request a demo' })).toBeNull();
    // Phone visitors get a Pricing link in the header (the main links are hidden below lg).
    expect(screen.getAllByRole('link', { name: 'Pricing' }).length).toBeGreaterThanOrEqual(2);
    // Direct prices of the December 2026 sheet, with the year and the per-vendor rate.
    for (const price of ['$499', '$999', '$1,749', '$2,999']) expect(screen.getByText(price)).toBeInTheDocument();
    for (const line of [
      '$5,988 a year · $4.99 per vendor a month',
      '$11,988 a year · $4.00 per vendor a month',
      '$20,988 a year · $3.50 per vendor a month',
      '$35,988 a year · $3.00 per vendor a month',
    ]) {
      expect(screen.getByText(line)).toBeInTheDocument();
    }
    expect([PLANS.starter, PLANS.professional, PLANS.business, PLANS.enterprise].map((p) => p.vendorCap)).toEqual([100, 250, 500, 1000]);
    expect(screen.getByText('Up to 100 vendors')).toBeInTheDocument();
    expect(screen.getByText('Up to 250 vendors')).toBeInTheDocument();
    expect(screen.getByText('Up to 500 vendors')).toBeInTheDocument();
    expect(screen.getByText('Up to 1,000 vendors')).toBeInTheDocument();
    expect(screen.getByTestId('pricing-terms')).toHaveTextContent(
      'billed monthly under an annual agreement. The per-vendor rate assumes the plan is fully used. 100 more vendors: $299 a month. Standard onboarding: $500. Enterprise implementation from $2,500.',
    );
    // No billing switch: there is no annual discount to switch to.
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByText(/months free/i)).toBeNull();
  });

  it('shows the partner program with its wholesale prices', () => {
    renderPage();
    const partner = screen.getByTestId('pricing-partner-program');
    for (const [price, year, pool, clients] of [
      ['$299', '$3,588 a year', '100 pooled vendors', '5 client organizations'],
      ['$699', '$8,388 a year', '300 pooled vendors', '15 client organizations'],
      ['$1,499', '$17,988 a year', '750 pooled vendors', '40 client organizations'],
      ['$2,499', '$29,988 a year', '1,500 pooled vendors', 'Unlimited client organizations'],
    ]) {
      for (const text of [price, year, pool, clients]) expect(within(partner).getByText(text)).toBeInTheDocument();
    }
    expect(partner).toHaveTextContent('100 more pooled vendors: $149 a month.');
    const talk = within(partner).getAllByRole('link', { name: 'Talk to us' });
    expect(talk).toHaveLength(4);
    for (const link of talk) expect(link.getAttribute('href')).toMatch(/^mailto:/);
  });

  it('starts plans by email and never offers a checkout that is not switched on', () => {
    renderPage();
    const start = screen.getAllByRole('link', { name: 'Email us to start' });
    expect(start).toHaveLength(4);
    for (const link of start) expect(link.getAttribute('href')).toMatch(/^mailto:/);
    expect(screen.queryByRole('button', { name: /subscribe/i })).toBeNull();
    for (const link of screen.getAllByRole('link', { name: 'Sign in' })) expect(link).toHaveAttribute('href', '/login');
  });

  it('makes no popularity, authority or evidence-upload claim on public pages', () => {
    renderPage();
    expect(screen.queryByText(/most popular/i)).toBeNull();
    for (const file of ['../pages/PublicPricing.tsx', '../pages/Landing.tsx', '../components/public/PublicChrome.tsx', '../components/pricing/PlanGrid.tsx', '../lib/pricingPlans.ts']) {
      const source = readFileSync(path.resolve(__dirname, file), 'utf8');
      expect(source).not.toMatch(UNSUPPORTED_AUTHORITY_CLAIM_RE);
      expect(source).not.toMatch(/Most Popular|trusted by|\+ evidence/i);
    }
  });

  it('keeps Firebase out of the public page (no auth context import)', () => {
    for (const file of ['../pages/PublicPricing.tsx', '../components/pricing/PlanGrid.tsx', '../components/public/PublicChrome.tsx', '../lib/pricingPlans.ts', '../lib/plans.ts', '../lib/brand.ts', '../lib/pageTitle.ts', '../pages/PublicNotFound.tsx', '../lib/appRoutes.ts']) {
      const source = readFileSync(path.resolve(__dirname, file), 'utf8');
      expect(source).not.toMatch(/from ['"][^'"]*(AuthContext|firebase)[^'"]*['"]/);
    }
  });
});
