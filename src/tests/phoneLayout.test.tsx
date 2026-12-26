import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { PhoneTabBar } from '../components/PhoneTabBar';
import { VendorsFiltersBar } from '../components/vendor/VendorsFiltersBar';

afterEach(cleanup);

const Icon = () => <svg />;
const TABS = [
  { name: 'Vendors', href: '/vendors', icon: Icon },
  { name: 'Assessments', href: '/assessments', icon: Icon },
];
const currentTab = (pathname: string) => {
  render(<MemoryRouter><PhoneTabBar tabs={TABS} pathname={pathname} /></MemoryRouter>);
  return screen.getAllByRole('link').filter((l) => l.getAttribute('aria-current') === 'page').map((l) => l.textContent);
};

describe('phone bar with the main pages', () => {
  it('marks the page you are on, also on a page below it', () => {
    expect(currentTab('/assessments/new')).toEqual(['Assessments']);
  });
  it('marks nothing on a page that is not in the bar or only starts alike', () => {
    expect(currentTab('/vendors-archive')).toEqual([]);
  });
  it('is not shown without pages', () => {
    render(<MemoryRouter><PhoneTabBar tabs={[]} pathname="/vendors" /></MemoryRouter>);
    expect(screen.queryByRole('navigation')).toBeNull();
  });
});

describe('vendor filters on a phone', () => {
  const props = {
    search: '', setSearch: vi.fn(), riskFilter: 'all', setRiskFilter: vi.fn(), categoryFilter: 'all',
    setCategoryFilter: vi.fn(), statusFilter: 'all', setStatusFilter: vi.fn(), ownerFilter: 'all',
    setOwnerFilter: vi.fn(), showMoreFilters: false, setShowMoreFilters: vi.fn(), owners: [],
  };
  const show = (over: Record<string, unknown> = {}) =>
    render(<VendorsFiltersBar {...({ ...props, ...over } as unknown as React.ComponentProps<typeof VendorsFiltersBar>)} />);

  it('opens and closes with one button', () => {
    show();
    const toggle = screen.getByTestId('vendor-filters-toggle');
    expect(toggle.textContent).toBe('Filters');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });
  it('says how many filters are on while they are closed', () => {
    show({ riskFilter: 'Critical', ownerFilter: 'Unassigned' });
    expect(screen.getByTestId('vendor-filters-toggle').textContent).toBe('Filters (2)');
  });
});

describe('clearing vendor filters on a phone', () => {
  it('takes one tap once the filters are open, and is absent when none is on', () => {
    const clearFilters = vi.fn();
    const base = {
      search: '', setSearch: vi.fn(), riskFilter: 'Critical', setRiskFilter: vi.fn(), categoryFilter: 'all',
      setCategoryFilter: vi.fn(), statusFilter: 'all', setStatusFilter: vi.fn(), ownerFilter: 'all',
      setOwnerFilter: vi.fn(), showMoreFilters: false, setShowMoreFilters: vi.fn(), owners: [], clearFilters,
    } as unknown as React.ComponentProps<typeof VendorsFiltersBar>;
    const view = render(<VendorsFiltersBar {...base} />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(clearFilters).toHaveBeenCalledTimes(1);
    view.rerender(<VendorsFiltersBar {...base} riskFilter="all" />);
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });
});

describe('home screen icon', () => {
  const root = path.resolve(__dirname, '../..');
  const pngSize = (file: string) => {
    const b = fs.readFileSync(path.join(root, 'public', file));
    return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
  };
  it('lists only icons that exist at the stated size', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'public/manifest.webmanifest'), 'utf8'));
    expect(manifest.name).toBe('Guardentra');
    for (const icon of manifest.icons) expect(pngSize(icon.src)).toBe(icon.sizes);
  });
  it('links the manifest and the icons from the page', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const hrefs = [...html.matchAll(/<link rel="(?:icon|apple-touch-icon|manifest)" href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs).toHaveLength(4);
    for (const href of hrefs) expect(fs.existsSync(path.join(root, 'public', href))).toBe(true);
    expect(pngSize('icons/apple-touch-icon.png')).toBe('180x180');
  });
});
