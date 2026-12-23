import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { LANDING_COMPARE, LANDING_COMPARE_MANUAL_LABEL, LANDING_COMPARE_PRODUCT_LABEL } from '../lib/landingCompare';
import { UNSUPPORTED_AUTHORITY_CLAIM_RE } from '../lib/vendor/safePackWording';

vi.mock('../lib/sessionRedirect', () => ({
  hasPersistedFirebaseSession: () => false,
  resolveSignedInRedirect: vi.fn(),
}));

import { Landing } from '../pages/Landing';

describe('homepage comparison: spreadsheets and email next to Guardentra', () => {
  it('renders one table row per step, with row and column headers', () => {
    render(
      <MemoryRouter>
        <Landing />
      </MemoryRouter>,
    );
    const section = screen.getByRole('region', { name: /The same review, without the spreadsheet/ });
    expect(section).toHaveAttribute('id', 'compare');
    const table = within(section).getByRole('table');
    expect(within(table).getByRole('columnheader', { name: LANDING_COMPARE_MANUAL_LABEL })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: LANDING_COMPARE_PRODUCT_LABEL })).toBeInTheDocument();
    for (const row of LANDING_COMPARE) {
      const header = within(table).getByRole('rowheader', { name: row.step });
      const tr = header.closest('tr')!;
      expect(tr).toHaveTextContent(row.manual);
      expect(tr).toHaveTextContent(row.guardentra);
    }
    expect(within(table).getAllByRole('rowheader')).toHaveLength(LANDING_COMPARE.length);
  });

  it('makes no authority, popularity, upload, automation or number claim and names no other product', () => {
    const source = readFileSync(path.resolve(__dirname, '../lib/landingCompare.ts'), 'utf8');
    const rendered = LANDING_COMPARE.map((r) => `${r.step} ${r.manual} ${r.guardentra}`).join(' ');
    for (const text of [source, rendered]) {
      expect(text).not.toMatch(UNSUPPORTED_AUTHORITY_CLAIM_RE);
      expect(text).not.toMatch(/Most Popular|trusted by|\+ evidence|upload|certif|guarantee|\bAI\b/i);
      expect(text).not.toMatch(/instant|real-time|continuous|audit-ready|compliant|encrypt|reminder|\bscor|detect/i);
      // "Automatic" appears once, in the promise that a person decides.
      expect(text.replaceAll('Nothing is approved automatically.', '')).not.toMatch(/automat/i);
      // No figures: a saving or a speed claim would need evidence we do not have.
      expect(text.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/faster|hours|minutes|%|save time/i);
    }
    expect(rendered).not.toMatch(/\d/);
    // The manual column describes a way of working, never a named product.
    for (const row of LANDING_COMPARE) expect(row.manual).not.toMatch(/\bExcel\b|Google|\bSheets\b|Outlook|Gmail|Vanta|OneTrust/i);
    // The one automation sentence is the promise that a person decides.
    expect(LANDING_COMPARE.find((r) => r.id === 'decide')!.guardentra).toContain('Nothing is approved automatically.');
  });

  it('has unique ids and real sentences on both sides', () => {
    expect(new Set(LANDING_COMPARE.map((r) => r.id)).size).toBe(LANDING_COMPARE.length);
    for (const row of LANDING_COMPARE) {
      expect(row.manual.trim().endsWith('.')).toBe(true);
      expect(row.guardentra.trim().endsWith('.')).toBe(true);
    }
  });
});
