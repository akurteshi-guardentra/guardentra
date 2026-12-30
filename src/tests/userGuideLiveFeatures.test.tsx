// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { UserGuide } from '../components/UserGuide';
import { PARTNER_PLANS, PRICING_PLANS } from '../lib/pricingPlans';

// The quick guide (the ? button on every page) is the first thing a new customer
// reads, so it must describe only what they can use.
const FROZEN_MODULE_WORDS = [
  /risk management/i,
  /draftsman/i,
  /calendar/i,
  /connector/i,
  /executive report/i,
  /platform health/i,
  /command center/i,
  /incident/i,
  /trust vault/i,
  /value at risk/i,
];

describe('quick guide', () => {
  it('describes the live vendor review steps', () => {
    render(<UserGuide isOpen onClose={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'Quick guide' });
    for (const heading of ['1. Add your vendors', '5. Review and decide', 'Check audit readiness']) {
      expect(screen.getByRole('heading', { name: heading })).toBeTruthy();
    }
    expect(dialog.textContent).toContain('support@guardentra.com');
  });

  it('does not describe hidden modules', () => {
    render(<UserGuide isOpen onClose={() => {}} />);
    const text = screen.getByRole('dialog', { name: 'Quick guide' }).textContent ?? '';
    for (const word of FROZEN_MODULE_WORDS) expect(text).not.toMatch(word);
  });

  it('moves focus into the guide and closes on Escape', () => {
    const onClose = vi.fn();
    render(<UserGuide isOpen onClose={onClose} />);
    const dialog = screen.getByRole('dialog', { name: 'Quick guide' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement ?? dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders nothing when closed', () => {
    render(<UserGuide isOpen={false} onClose={() => {}} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('pricing page copy', () => {
  // Page, shared plan data and the public page: the same rules apply to all three.
  const source = ['../pages/Pricing.tsx', '../lib/pricingPlans.ts', '../pages/PublicPricing.tsx', '../components/pricing/PlanGrid.tsx']
    .map((file) => readFileSync(path.resolve(__dirname, file), 'utf8'))
    .join('\n');

  it('shows no developer configuration text to customers', () => {
    // The env names may be read in code, but never inside rendered text.
    expect(source).not.toMatch(/Stripe price IDs/);
    expect(source).not.toMatch(/<code[^>]*>\s*VITE_/);
    expect(source).not.toMatch(/Checkout unavailable/);
  });

  it('marks unbuilt features as planned and sells nothing else unbuilt (owner decision 19 Dec)', () => {
    for (const feature of [
      'Single sign-on',
      'API integrations',
      'Custom workflows',
      'White-label platform',
      'API',
    ]) {
      expect(source).toContain(`'${feature} (planned)'`);
      expect(source).not.toContain(`'${feature}'`);
    }
    expect(source).not.toMatch(/Priority email support|AI review assists/);
  });

  it('lists the partner report styles without "planned" because they are on in production (#537)', () => {
    for (const file of ['../../apphosting.prod.yaml', '../../apphosting.production.yaml']) {
      const yaml = readFileSync(path.resolve(__dirname, file), 'utf8');
      expect(yaml, file).toMatch(/variable: PARTNER_REPORT_BRANDING_ENABLED\n\s+value: "true"/);
    }
    for (const feature of ['Co-branded reports', 'White-label reporting']) {
      expect(source).toContain(`'${feature}'`);
      expect(source).not.toContain(`'${feature} (planned)'`);
    }
  });

  it('lists the Reports features without "planned" because they are on in production (#535)', () => {
    for (const file of ['../../apphosting.prod.yaml', '../../apphosting.production.yaml']) {
      const yaml = readFileSync(path.resolve(__dirname, file), 'utf8');
      expect(yaml, file).toMatch(/variable: VITE_FEATURE_EXECUTIVE_REPORTS\n\s+value: "true"/);
    }
    for (const feature of ['Advanced analytics', 'Executive reporting']) {
      expect(source).toContain(`'${feature}'`);
      expect(source).not.toContain(`'${feature} (planned)'`);
    }
  });

  it('lists custom questionnaires without "planned" because they are on in production (#528)', () => {
    for (const file of ['../../apphosting.prod.yaml', '../../apphosting.production.yaml']) {
      const yaml = readFileSync(path.resolve(__dirname, file), 'utf8');
      expect(yaml, file).toMatch(/variable: CUSTOM_QUESTIONNAIRES_ENABLED\r?\n\s+value: "true"\r?\n\s+availability:\r?\n\s+- RUNTIME/);
    }
    // The shared base file stays without it: staging and production each say so themselves.
    expect(readFileSync(path.resolve(__dirname, '../../apphosting.yaml'), 'utf8')).not.toContain('CUSTOM_QUESTIONNAIRES_ENABLED');
    expect(source).toContain("'Custom questionnaires'");
    expect(source).not.toContain("'Custom questionnaires (planned)'");
  });

  it('promises no annual saving (a year is 12 x the monthly price)', () => {
    expect(source).not.toMatch(/Save 20%|months free/);
    for (const plan of [...PRICING_PLANS, ...PARTNER_PLANS]) expect(plan.price.annual).toBe(plan.price.monthly * 12);
  });
});
