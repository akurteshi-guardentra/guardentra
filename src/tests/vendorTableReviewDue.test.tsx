import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { VendorTable } from '../components/vendor/VendorTable';
import type { Vendor } from '../lib/vendor/types';

const DAY = 86_400_000;
const vendors = [
  { id: 'v_due', name: 'Acme', category: 'SaaS', nextReviewAt: new Date(Date.now() - 3 * DAY).toISOString() },
  { id: 'v_running', name: 'Borealis', category: 'SaaS', nextReviewAt: new Date(Date.now() - 3 * DAY).toISOString() },
  { id: 'v_later', name: 'Cumulus', category: 'SaaS', nextReviewAt: new Date(Date.now() + 200 * DAY).toISOString() },
] as unknown as Vendor[];

function renderTable(assessmentsKnown: boolean | undefined) {
  render(
    <MemoryRouter>
      <VendorTable
        loading={false}
        pageRows={vendors}
        vendorsTotal={3}
        filteredCount={3}
        page={1}
        pageSize={25}
        totalPages={1}
        setPage={() => {}}
        menuVendorId={null}
        setMenuVendorId={() => {}}
        assessmentsByVendor={new Map([['v_running', [{ status: 'Completed' }, { status: 'Sent' }]]])}
        onNavigate={() => {}}
        {...(assessmentsKnown === undefined ? {} : { assessmentsKnown })}
      />
    </MemoryRouter>,
  );
  const row = (name: string) => screen.getByRole('button', { name }).closest('tr')!;
  return { row };
}

describe('vendor table: review due (#431)', () => {
  it('marks a vendor whose review date has arrived and offers Start review instead of Assess', () => {
    const { row } = renderTable(undefined);
    const due = row('Acme');
    expect(due.getAttribute('data-review-state')).toBe('due');
    expect(within(due).getByText('Review due')).toBeTruthy();
    const start = within(due).getByRole('link', { name: 'Start the review of Acme' });
    expect(start.getAttribute('href')).toBe('/assessments/new?vendorId=v_due');
    expect(within(due).queryByRole('link', { name: 'Assess Acme' })).toBeNull();
  });

  it('leaves a vendor alone while an assessment is under way or the date is far off', () => {
    const { row } = renderTable(true);
    for (const name of ['Borealis', 'Cumulus']) {
      expect(row(name).getAttribute('data-review-state')).toBe('none');
      expect(within(row(name)).queryByText('Review due')).toBeNull();
      expect(within(row(name)).getByRole('link', { name: `Assess ${name}` })).toBeTruthy();
    }
  });

  it('marks nothing while assessments are loading or could not be read', () => {
    const { row } = renderTable(false);
    const due = row('Acme');
    expect(due.getAttribute('data-review-state')).toBe('none');
    expect(within(due).queryByText('Review due')).toBeNull();
    expect(within(due).queryByRole('link', { name: 'Start the review of Acme' })).toBeNull();
    expect(within(due).getByRole('link', { name: 'Assess Acme' })).toBeTruthy();
  });
});
