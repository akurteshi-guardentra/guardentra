import React from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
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
    expect(screen.getByText('$149')).toBeInTheDocument();
    expect(screen.getByText('$399')).toBeInTheDocument();
    expect(screen.getByText(`Up to ${PLANS.starter.vendorCap} vendors`)).toBeInTheDocument();
    expect(screen.getByText(`Up to ${PLANS.growth.vendorCap} vendors`)).toBeInTheDocument();
  });

  it('switches to annual prices (10 x monthly)', () => {
    renderPage();
    fireEvent.click(screen.getByRole('switch', { name: 'Bill annually' }));
    expect(screen.getByText('$1,490')).toBeInTheDocument();
    expect(screen.getByText('$3,990')).toBeInTheDocument();
  });

  it('starts plans by email and never offers a checkout that is not switched on', () => {
    renderPage();
    const start = screen.getAllByRole('link', { name: 'Email us to start' });
    expect(start).toHaveLength(2);
    for (const link of start) expect(link.getAttribute('href')).toMatch(/^mailto:/);
    expect(screen.getByRole('link', { name: 'Contact sales' }).getAttribute('href')).toMatch(/^mailto:/);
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
