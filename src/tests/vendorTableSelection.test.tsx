import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { VendorTable } from '../components/vendor/VendorTable';
import type { Vendor } from '../lib/vendor/types';

const vendors = [
  { id: 'v1', name: 'Acme', category: 'SaaS' },
  { id: 'v2', name: 'Borealis', category: 'SaaS' },
] as unknown as Vendor[];

function renderTable(selected: string[] | null) {
  const onToggleSelect = vi.fn();
  const onTogglePage = vi.fn();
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
        {...(selected
          ? { selectedIds: new Set(selected), onToggleSelect, onTogglePage }
          : {})}
      />
    </MemoryRouter>,
  );
  return { onToggleSelect, onTogglePage, table: screen.getByRole('table') };
}

describe('vendor table row selection', () => {
  it('shows no checkboxes unless selection is wired up', () => {
    const { table } = renderTable(null);
    expect(within(table).queryAllByRole('checkbox')).toHaveLength(0);
  });

  it('reports a single row and marks the header as partly selected', () => {
    const { table, onToggleSelect } = renderTable(['v1']);
    const all = within(table).getByRole('checkbox', { name: 'Select all vendors on this page' }) as HTMLInputElement;
    expect(all.checked).toBe(false);
    expect(all.indeterminate).toBe(true);
    expect(within(table).getByRole('checkbox', { name: 'Select Acme' })).toBeChecked();
    fireEvent.click(within(table).getByRole('checkbox', { name: 'Select Borealis' }));
    expect(onToggleSelect).toHaveBeenCalledWith('v2');
  });

  it('selects and clears the whole page from the header box', () => {
    const none = renderTable([]);
    fireEvent.click(within(none.table).getByRole('checkbox', { name: 'Select all vendors on this page' }));
    expect(none.onTogglePage).toHaveBeenCalledWith(['v1', 'v2'], true);
  });
});
