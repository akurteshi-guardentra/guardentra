// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { VendorTable } from '../components/vendor/VendorTable';
import type { Vendor } from '../lib/vendor/types';
import type { SortDir, VendorSortKey } from '../lib/vendor/vendorListView';

// Tablets and small laptops (768 to 1179px) show the vendor cards, not the table.
// The cards must keep what the table header offered there: tick boxes, "select all"
// and sorting.
const vendors = [
  { id: 'v1', name: 'Acme', category: 'SaaS', ownerName: 'Alex Morgan' },
  { id: 'v2', name: 'Borealis', category: 'SaaS' },
] as unknown as Vendor[];

function renderCards(opts: { selected?: string[] | null; sort?: VendorSortKey | null; sortDir?: SortDir; withSort?: boolean } = {}) {
  const onToggleSelect = vi.fn();
  const onTogglePage = vi.fn();
  const onSort = vi.fn();
  render(
    <MemoryRouter>
      <VendorTable
        loading={false}
        pageRows={vendors}
        vendorsTotal={2}
        filteredCount={2}
        page={1}
        pageSize={25}
        totalPages={1}
        setPage={() => {}}
        menuVendorId={null}
        setMenuVendorId={() => {}}
        assessmentsByVendor={new Map()}
        onNavigate={() => {}}
        {...(opts.selected ? { selectedIds: new Set(opts.selected), onToggleSelect, onTogglePage } : {})}
        {...(opts.withSort === false ? {} : { onSort, sort: opts.sort ?? null, sortDir: opts.sortDir ?? 'asc' })}
      />
    </MemoryRouter>,
  );
  return { onToggleSelect, onTogglePage, onSort, cards: screen.getByTestId('vendor-cards') };
}

describe('vendor cards: selection and sorting without the table header', () => {
  it('shows no tick boxes and no bar when neither selection nor sorting is wired up', () => {
    const { cards } = renderCards({ selected: null, withSort: false });
    expect(within(cards).queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByTestId('vendor-cards-bar')).toBeNull();
  });

  it('ticks one card and reports it', () => {
    const { cards, onToggleSelect } = renderCards({ selected: ['v1'] });
    expect(within(cards).getByRole('checkbox', { name: 'Select Acme for bulk actions' })).toBeChecked();
    fireEvent.click(within(cards).getByRole('checkbox', { name: 'Select Borealis for bulk actions' }));
    expect(onToggleSelect).toHaveBeenCalledWith('v2');
  });

  it('selects the whole page from the bar and shows a part selection', () => {
    const { onTogglePage } = renderCards({ selected: ['v1'] });
    const all = within(screen.getByTestId('vendor-cards-bar')).getByRole('checkbox', {
      name: 'Select all vendor cards on this page',
    }) as HTMLInputElement;
    expect(all.checked).toBe(false);
    expect(all.indeterminate).toBe(true);
    fireEvent.click(all);
    expect(onTogglePage).toHaveBeenCalledWith(['v1', 'v2'], true);
  });

  it('sorts from the bar and changes the order', () => {
    const { onSort } = renderCards({ sort: 'risk', sortDir: 'desc' });
    const bar = within(screen.getByTestId('vendor-cards-bar'));
    const select = bar.getByRole('combobox', { name: 'Sort vendor cards by' }) as HTMLSelectElement;
    expect(select.value).toBe('risk');
    fireEvent.change(select, { target: { value: 'nextReview' } });
    expect(onSort).toHaveBeenCalledWith('nextReview');
    fireEvent.click(bar.getByRole('button', { name: /Order: descending/ }));
    expect(onSort).toHaveBeenLastCalledWith('risk');
  });

  it('names the owner on the card, where the owner column is not shown', () => {
    const { cards } = renderCards();
    expect(within(cards).getByText(/Owner: Alex Morgan/)).toBeTruthy();
  });
});
