// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssessmentTrackerTable, type AssessmentTrackerTableProps } from '../components/assessments/AssessmentTrackerTable';

// The cards are used below 1180px: phones, tablets and small laptops.
function stubViewport(phone: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: phone && query.includes('max-width: 1179px'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

const rows = [
  { id: 'a1', vendorId: 'v1', vendorName: 'Acme Hosting', status: 'Sent', frameworkName: 'SOC 2', progressPct: 40, questions: [{ id: 'q' }] },
  { id: 'a2', vendorId: 'v2', vendorName: 'Borealis Pay', status: 'Under Review', frameworkName: 'ISO 27001', progressPct: 100, questions: [{ id: 'q' }] },
] as unknown as AssessmentTrackerTableProps['filtered'];

function renderTable(overrides: Partial<AssessmentTrackerTableProps> = {}) {
  const props: AssessmentTrackerTableProps = {
    search: '',
    onSearchChange: () => {},
    vendorFilter: 'all',
    onVendorFilterChange: () => {},
    vendorOptions: [],
    onClearVendorFilter: () => {},
    loading: false,
    filtered: rows,
    assessmentsCount: rows.length,
    reminderState: {},
    isLocalAssessment: () => false,
    onOpenPortalLink: vi.fn(),
    onSendReminder: vi.fn(),
    onReview: vi.fn(),
    onCreateNew: vi.fn(),
    ...overrides,
  };
  render(
    <MemoryRouter>
      <AssessmentTrackerTable {...props} />
    </MemoryRouter>,
  );
  return props;
}

afterEach(() => vi.unstubAllGlobals());

describe('assessments list on a phone', () => {
  it('renders cards instead of the table, with the same actions', () => {
    stubViewport(true);
    const props = renderTable();
    expect(screen.queryByRole('table')).toBeNull();
    const cards = within(screen.getByTestId('assessment-cards')).getAllByRole('listitem');
    expect(cards).toHaveLength(2);

    fireEvent.click(within(cards[1]).getByRole('button', { name: /Review/ }));
    expect(props.onReview).toHaveBeenCalledWith(rows[1]);
    fireEvent.click(within(cards[0]).getByRole('button', { name: 'Send reminder to Acme Hosting' }));
    expect(props.onSendReminder).toHaveBeenCalledWith(rows[0]);
    // No reminder for answers that are already in.
    expect(within(cards[1]).queryByRole('button', { name: /Send reminder/ })).toBeNull();
  });

  it('shows the empty state as a card', () => {
    stubViewport(true);
    const props = renderTable({ filtered: [], assessmentsCount: 0 });
    fireEvent.click(screen.getByRole('button', { name: /New assessment/ }));
    expect(props.onCreateNew).toHaveBeenCalled();
  });

  it('keeps the table on wider screens', () => {
    stubViewport(false);
    renderTable();
    expect(screen.getByRole('table')).toBeTruthy();
    expect(screen.queryByTestId('assessment-cards')).toBeNull();
  });
});
