import React from 'react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { VendorTable, rowMenuPlacement } from '../components/vendor/VendorTable';
import type { Vendor } from '../lib/vendor/types';

const vendors = [
  { id: 'v1', name: 'Acme', category: 'SaaS' },
  { id: 'v2', name: 'Borealis', category: 'SaaS' },
] as unknown as Vendor[];

function Harness() {
  const [menuVendorId, setMenuVendorId] = React.useState<string | null>(null);
  return (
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
        menuVendorId={menuVendorId}
        setMenuVendorId={setMenuVendorId}
        assessmentsByVendor={new Map()}
        onNavigate={() => {}}
      />
    </MemoryRouter>
  );
}

describe('vendor table row menu', () => {
  // jsdom lays nothing out, so every box is 0 x 0 and would read as a hidden button.
  beforeAll(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 100, bottom: 124, left: 1276, right: 1300, width: 24, height: 24, x: 1276, y: 100, toJSON: () => ({}),
    } as DOMRect);
  });
  afterAll(() => vi.restoreAllMocks());

  it('opens under its button when there is room below', () => {
    expect(rowMenuPlacement({ top: 100, bottom: 124, right: 1300 }, 1366, 768)).toEqual({
      position: 'fixed',
      right: 66,
      top: 128,
    });
  });

  it('opens above its button on a row near the bottom of the screen', () => {
    expect(rowMenuPlacement({ top: 700, bottom: 724, right: 1300 }, 1366, 768)).toEqual({
      position: 'fixed',
      right: 66,
      bottom: 72,
    });
  });

  it('never sits closer than 8 px to the right edge', () => {
    expect(rowMenuPlacement({ top: 100, bottom: 124, right: 1366 }, 1366, 768).right).toBe(8);
  });

  it('draws the open menu outside the scrolling table so the table cannot cut it off', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Borealis' }));
    const item = screen.getByRole('button', { name: 'Impact assessment' });
    expect(screen.getByRole('table').contains(item)).toBe(false);
    expect(item.parentElement?.style.position).toBe('fixed');
  });

  it('closes on a press or tap outside the menu and on Escape, and stays open while the page scrolls', () => {
    render(<Harness />);
    const open = () => fireEvent.click(screen.getByRole('button', { name: 'More actions for Acme' }));
    open();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('button', { name: 'Impact assessment' })).toBeNull();
    open();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Impact assessment' })).toBeNull();
    open();
    fireEvent.scroll(window);
    expect(screen.getByRole('button', { name: 'Impact assessment' })).toBeInTheDocument();
  });

  it('stays open while a menu item is pressed, and the same button closes it again', () => {
    render(<Harness />);
    const button = screen.getByRole('button', { name: 'More actions for Acme' });
    fireEvent.click(button);
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Impact assessment' }));
    expect(screen.getByRole('button', { name: 'Impact assessment' })).toBeInTheDocument();
    fireEvent.pointerDown(button);
    fireEvent.click(button);
    expect(screen.queryByRole('button', { name: 'Impact assessment' })).toBeNull();
  });

  it('moves focus into the menu, and Escape or Tab hands it back to the button', () => {
    render(<Harness />);
    const button = screen.getByRole('button', { name: 'More actions for Acme' });
    fireEvent.click(button);
    const first = screen.getByRole('button', { name: 'Impact assessment' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Impact assessment' }), { key: 'Tab' });
    expect(screen.queryByRole('button', { name: 'Impact assessment' })).toBeNull();
    expect(document.activeElement).toBe(button);
  });
});
