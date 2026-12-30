import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { LANDING_FAQ } from '../lib/landingFaq';
import { FREE_PLAN, PLANS } from '../lib/plans';
import { FREE_PRICING_PLAN, PRICING_PLANS } from '../lib/pricingPlans';
import { SUPPORT_EMAIL } from '../lib/brand';
import { UNSUPPORTED_AUTHORITY_CLAIM_RE } from '../lib/vendor/safePackWording';

vi.mock('../lib/sessionRedirect', () => ({
  hasPersistedFirebaseSession: () => false,
  resolveSignedInRedirect: vi.fn(),
}));

import { Landing } from '../pages/Landing';

const answerOf = (id: string) => LANDING_FAQ.find((item) => item.id === id)!.answer;

describe('homepage questions and answers', () => {
  it('shows every question in a section the header can link to, closed until opened', () => {
    render(
      <MemoryRouter>
        <Landing />
      </MemoryRouter>,
    );
    const section = screen.getByRole('region', { name: 'Questions and answers' });
    expect(section).toHaveAttribute('id', 'faq');
    for (const item of LANDING_FAQ) {
      const summary = within(section).getByText(item.question);
      const details = summary.closest('details')!;
      expect(details).not.toHaveAttribute('open');
      expect(details).toHaveTextContent(item.answer);
    }
    expect(within(section).getAllByRole('group')).toHaveLength(LANDING_FAQ.length);
    // The public header links to the section.
    expect(screen.getByRole('link', { name: 'Questions' })).toHaveAttribute('href', '/#faq');
  });

  it('takes every number from the plan constants', () => {
    const price = (id: string) => PRICING_PLANS.find((p) => p.id === id)!.price.monthly;
    expect(answerOf('card')).toContain(`up to ${FREE_PLAN.vendorCap} vendors`);
    expect(answerOf('team')).toContain(`Free and Starter include ${PLANS.starter.seatCap} seats each and Professional ${PLANS.professional.seatCap}`);
    // Free keeps the Starter seat cap (plans.ts); if that changes, this answer must change.
    expect(FREE_PRICING_PLAN.features.join(' ')).toContain(`${PLANS.starter.seatCap} seats`);
    expect(answerOf('paid')).toContain(`Starter is $${price('starter')} a month and Professional is $${price('professional')} a month`);
    expect(answerOf('paid')).toContain(SUPPORT_EMAIL);
    // No other digits may be written by hand into an answer.
    const allowed = [FREE_PLAN.vendorCap, PLANS.starter.seatCap, PLANS.professional.seatCap, price('starter'), price('professional')].map(String);
    for (const item of LANDING_FAQ) {
      for (const n of item.answer.match(/\d[\d,.]*\d|\d/g) || []) {
        expect(allowed, `${item.id}: ${n}`).toContain(n.replace(/[,.]$/, ''));
      }
    }
  });

  it('makes no authority, popularity, upload or automation claim', () => {
    const source = readFileSync(path.resolve(__dirname, '../lib/landingFaq.ts'), 'utf8');
    expect(source).not.toMatch(UNSUPPORTED_AUTHORITY_CLAIM_RE);
    expect(source).not.toMatch(/Most Popular|trusted by|\+ evidence|upload|certif(?!y compliance)|guarantee|AI\b/i);
    // The rendered text too, with the interpolated parts filled in.
    const rendered = LANDING_FAQ.map((i) => `${i.question} ${i.answer}`).join(' ');
    expect(rendered).not.toMatch(UNSUPPORTED_AUTHORITY_CLAIM_RE);
    expect(rendered).not.toMatch(/Most Popular|trusted by|\+ evidence|upload|certif(?!y compliance)|guarantee|\bAI\b/i);
    expect(answerOf('packs')).toContain('they do not certify compliance');
    expect(answerOf('decision')).toContain('Nothing is approved automatically');
  });

  it('keeps Firebase out of the homepage data', () => {
    const source = readFileSync(path.resolve(__dirname, '../lib/landingFaq.ts'), 'utf8');
    expect(source).not.toMatch(/from ['"][^'"]*(AuthContext|firebase)[^'"]*['"]/);
  });

  it('has unique ids and non-empty text', () => {
    expect(new Set(LANDING_FAQ.map((i) => i.id)).size).toBe(LANDING_FAQ.length);
    for (const item of LANDING_FAQ) {
      expect(item.question.trim().endsWith('?')).toBe(true);
      expect(item.answer.trim().length).toBeGreaterThan(20);
    }
  });
});
