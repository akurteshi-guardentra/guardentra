import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VENDOR_LIST_VIEW,
  nextSort,
  parseVendorListView,
  sortVendorRows,
  vendorListViewToParams,
  isQuickViewActive,
  toggleQuickView,
  VENDOR_QUICK_VIEWS,
} from '../lib/vendor/vendorListView';

const rows = [
  { id: 'a', name: 'zeta', ownerName: 'Mia', nextReviewAt: '2027-03-01', risk: 'Low', status: 'Completed' },
  { id: 'b', name: 'Acme', ownerName: '', nextReviewAt: '', risk: 'Critical', status: 'Sent' },
  { id: 'c', name: 'Borealis', ownerName: 'Ali', nextReviewAt: '2027-01-15', risk: 'High', status: 'Under Review' },
  { id: 'd', name: 'acme two', nextReviewAt: 'soon', risk: 'unknown', status: 'Other' },
];
const derive = { risk: (r: (typeof rows)[number]) => r.risk, status: (r: (typeof rows)[number]) => r.status };
const ids = (list: typeof rows) => list.map((r) => r.id).join('');

describe('vendor list sorting', () => {
  it('keeps the incoming order when no column is chosen', () => {
    expect(sortVendorRows(rows, null, 'asc', derive)).toBe(rows);
  });

  it('sorts names without regard to capital letters', () => {
    expect(ids(sortVendorRows(rows, 'name', 'asc', derive))).toBe('bdca');
    expect(ids(sortVendorRows(rows, 'name', 'desc', derive))).toBe('acdb');
  });

  it('sorts risk highest first and stage in workflow order, unknown values last', () => {
    expect(ids(sortVendorRows(rows, 'risk', 'asc', derive))).toBe('bcad');
    expect(ids(sortVendorRows(rows, 'assessment', 'asc', derive))).toBe('bcad');
  });

  it('ranks due soon and overdue between in progress and under review', () => {
    const staged = ['Completed', 'Overdue', 'Not Started', 'Under Review', 'Due Soon', 'In Progress', 'Sent'].map(
      (status, i) => ({ id: String(i), name: status, risk: 'Low', status }),
    );
    const order = sortVendorRows(staged, 'assessment', 'asc', {
      risk: (r) => r.risk,
      status: (r) => r.status,
    }).map((r) => r.status);
    expect(order).toEqual(['Not Started', 'Sent', 'In Progress', 'Due Soon', 'Overdue', 'Under Review', 'Completed']);
  });

  it('ignores filter values it does not know in the address', () => {
    const view = parseVendorListView(new URLSearchParams('risk=bogus&category=Nope&status=Weird&owner=Mia'));
    expect(view).toMatchObject({ risk: 'all', category: 'all', status: 'all', owner: 'Mia' });
    const ok = parseVendorListView(new URLSearchParams('risk=High&category=SaaS&status=Overdue'));
    expect(ok).toMatchObject({ risk: 'High', category: 'SaaS', status: 'Overdue' });
  });

  it('puts rows without a value last in both directions', () => {
    expect(ids(sortVendorRows(rows, 'nextReview', 'asc', derive))).toBe('cabd');
    expect(ids(sortVendorRows(rows, 'nextReview', 'desc', derive))).toBe('acbd');
    expect(ids(sortVendorRows(rows, 'owner', 'asc', derive))).toBe('cabd');
  });

  it('does not change the list it was given', () => {
    const before = ids(rows);
    sortVendorRows(rows, 'name', 'desc', derive);
    expect(ids(rows)).toBe(before);
  });

  it('cycles a column: ascending, descending, back to the list order', () => {
    const one = nextSort({ sort: null, dir: 'asc' }, 'risk');
    const two = nextSort(one, 'risk');
    const three = nextSort(two, 'risk');
    expect([one, two, three]).toEqual([
      { sort: 'risk', dir: 'asc' },
      { sort: 'risk', dir: 'desc' },
      { sort: null, dir: 'asc' },
    ]);
    expect(nextSort(two, 'name')).toEqual({ sort: 'name', dir: 'asc' });
  });
});

describe('vendor list view in the address', () => {
  it('round-trips a view and keeps a plain list address empty', () => {
    expect(vendorListViewToParams(DEFAULT_VENDOR_LIST_VIEW).toString()).toBe('');
    const view = { search: ' acme ', risk: 'High', category: 'all', status: 'Under Review', owner: 'Ali', review: 'all' as const, sort: 'nextReview' as const, dir: 'desc' as const };
    const params = vendorListViewToParams(view);
    expect(params.toString()).toBe('q=acme&risk=High&status=Under+Review&owner=Ali&sort=nextReview&dir=desc');
    expect(parseVendorListView(params)).toEqual({ ...view, search: 'acme' });
  });

  it('ignores unknown sort columns and oversized values', () => {
    const parsed = parseVendorListView(new URLSearchParams(`sort=password&dir=sideways&risk=${'x'.repeat(500)}`));
    expect(parsed).toEqual(DEFAULT_VENDOR_LIST_VIEW);
  });
});

describe('vendor quick views', () => {
  it('turns its filters on, then off again, and leaves the rest of the view alone', () => {
    const overdue = VENDOR_QUICK_VIEWS.find((q) => q.id === 'overdue')!;
    const start = { ...DEFAULT_VENDOR_LIST_VIEW, search: 'acme', risk: 'High', sort: 'name' as const };
    const on = toggleQuickView(start, overdue.filters);
    expect(on).toEqual({ ...start, status: 'Overdue' });
    expect(isQuickViewActive(on, overdue.filters)).toBe(true);
    expect(toggleQuickView(on, overdue.filters)).toEqual(start);
  });

  it('only uses filter values the list already understands', () => {
    for (const quick of VENDOR_QUICK_VIEWS) {
      for (const [key, value] of Object.entries(quick.filters)) {
        if (key === 'risk') expect(['Critical', 'High', 'Medium', 'Low']).toContain(value);
        if (key === 'status') expect(['Overdue', 'Due Soon', 'Under Review']).toContain(value);
      }
    }
  });
});
