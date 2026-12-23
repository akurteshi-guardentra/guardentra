import { RISK_LEVELS, VENDOR_CATEGORIES } from './constants';
/**
 * The vendor list's view: search, filters and sort order. Kept in the page address
 * so a view survives a reload and can be shared as a link. Display only: it never
 * changes what the signed-in person is allowed to read.
 */
export const VENDOR_SORT_KEYS = ['name', 'risk', 'assessment', 'owner', 'nextReview'] as const;
export type VendorSortKey = (typeof VENDOR_SORT_KEYS)[number];
export type SortDir = 'asc' | 'desc';

export type VendorListView = {
  search: string;
  risk: string;
  category: string;
  status: string;
  owner: string;
  /** 'due' keeps only vendors whose next review date has arrived and who have no assessment under way. */
  review: 'all' | 'due';
  /** null keeps the list's own order (newest first). */
  sort: VendorSortKey | null;
  dir: SortDir;
};

export const DEFAULT_VENDOR_LIST_VIEW: VendorListView = {
  search: '',
  risk: 'all',
  category: 'all',
  status: 'all',
  owner: 'all',
  review: 'all',
  sort: null,
  dir: 'asc',
};

const MAX_VALUE_LENGTH = 120;
const clean = (value: string | null, fallback: string) => {
  const v = (value ?? '').trim();
  return v && v.length <= MAX_VALUE_LENGTH ? v : fallback;
};

export function parseVendorListView(params: URLSearchParams): VendorListView {
  const sort = params.get('sort');
  return {
    search: clean(params.get('q'), ''),
    risk: known(clean(params.get('risk'), 'all'), RISK_LEVELS),
    category: known(clean(params.get('category'), 'all'), VENDOR_CATEGORIES),
    status: known(clean(params.get('status'), 'all'), VENDOR_STATUS_FILTERS),
    owner: clean(params.get('owner'), 'all'),
    review: params.get('review') === 'due' ? 'due' : 'all',
    sort: (VENDOR_SORT_KEYS as readonly string[]).includes(sort ?? '') ? (sort as VendorSortKey) : null,
    dir: params.get('dir') === 'desc' ? 'desc' : 'asc',
  };
}

/** Only what differs from the default goes into the address, so a plain list keeps a plain address. */
export function vendorListViewToParams(view: VendorListView): URLSearchParams {
  const params = new URLSearchParams();
  if (view.search.trim()) params.set('q', view.search.trim());
  if (view.risk !== 'all') params.set('risk', view.risk);
  if (view.category !== 'all') params.set('category', view.category);
  if (view.status !== 'all') params.set('status', view.status);
  if (view.owner !== 'all') params.set('owner', view.owner);
  if (view.review === 'due') params.set('review', 'due');
  if (view.sort) {
    params.set('sort', view.sort);
    if (view.dir === 'desc') params.set('dir', 'desc');
  }
  return params;
}

/** Pressing a column: first press sorts ascending, second descending, third returns to the list's own order. */
export function nextSort(current: Pick<VendorListView, 'sort' | 'dir'>, key: VendorSortKey): Pick<VendorListView, 'sort' | 'dir'> {
  if (current.sort !== key) return { sort: key, dir: 'asc' };
  if (current.dir === 'asc') return { sort: key, dir: 'desc' };
  return { sort: null, dir: 'asc' };
}

const RISK_RANK: Record<string, number> = { Critical: 0, High: 1, Medium: 2, Low: 3 };
// Every value deriveAssessmentStatus can return, in workflow order.
const STATUS_RANK: Record<string, number> = {
  'Not Started': 0,
  Sent: 1,
  'In Progress': 2,
  'Due Soon': 3,
  Overdue: 4,
  'Under Review': 5,
  Completed: 6,
};

/** Filter values the list knows. Anything else in the address is ignored. */
export const VENDOR_STATUS_FILTERS = ['Not Started', 'Sent', 'In Progress', 'Under Review', 'Due Soon', 'Overdue', 'Completed'] as const;
const known = (value: string, allowed: readonly string[]) => (allowed.includes(value) ? value : 'all');

export type VendorSortRow = {
  name: string;
  ownerName?: string;
  nextReviewAt?: string;
};

/**
 * Sorted copy of `rows`. Risk and assessment stage come from the caller because they
 * are derived values. Rows without a value always go last, in either direction, and
 * ties keep the incoming order.
 */
export function sortVendorRows<T extends VendorSortRow>(
  rows: T[],
  sort: VendorSortKey | null,
  dir: SortDir,
  derive: { risk: (row: T) => string; status: (row: T) => string },
): T[] {
  if (!sort) return rows;
  const text = (v: string | undefined) => (v && v.trim() ? v.trim().toLocaleLowerCase('en-US') : null);
  const valueOf = (row: T): string | number | null => {
    switch (sort) {
      case 'name':
        return text(row.name);
      case 'owner':
        return text(row.ownerName);
      case 'risk':
        return RISK_RANK[derive.risk(row)] ?? null;
      case 'assessment':
        return STATUS_RANK[derive.status(row)] ?? null;
      case 'nextReview': {
        const t = row.nextReviewAt ? Date.parse(row.nextReviewAt) : NaN;
        return Number.isFinite(t) ? t : null;
      }
    }
  };
  const sign = dir === 'desc' ? -1 : 1;
  return rows
    .map((row, index) => ({ row, index, value: valueOf(row) }))
    .sort((a, b) => {
      if (a.value === null && b.value === null) return a.index - b.index;
      if (a.value === null) return 1;
      if (b.value === null) return -1;
      const cmp =
        typeof a.value === 'number' && typeof b.value === 'number'
          ? a.value - b.value
          : String(a.value).localeCompare(String(b.value), 'en-US');
      return cmp !== 0 ? cmp * sign : a.index - b.index;
    })
    .map((entry) => entry.row);
}

/** One-press views for the questions a risk team asks most. Each sets existing filters only. */
// 'review-again' is about the vendor's next review date; the two after it are about a
// questionnaire that is out with the vendor, which is why they say so (#431).
export type VendorQuickFilters = Partial<Pick<VendorListView, 'risk' | 'status' | 'review'>>;

export const VENDOR_QUICK_VIEWS: { id: string; label: string; filters: VendorQuickFilters }[] = [
  { id: 'review-again', label: 'Time to review again', filters: { review: 'due' } },
  { id: 'overdue', label: 'Questionnaire overdue', filters: { status: 'Overdue' } },
  { id: 'due-soon', label: 'Questionnaire due soon', filters: { status: 'Due Soon' } },
  { id: 'under-review', label: 'Answers to review', filters: { status: 'Under Review' } },
  { id: 'critical', label: 'Critical risk', filters: { risk: 'Critical' } },
  { id: 'high', label: 'High risk', filters: { risk: 'High' } },
];

export function isQuickViewActive(view: VendorListView, filters: VendorQuickFilters): boolean {
  return (Object.keys(filters) as (keyof typeof filters)[]).every((key) => view[key] === filters[key]);
}

/** Pressing an active quick view turns its filters off again; other filters and the sort order stay. */
export function toggleQuickView(view: VendorListView, filters: VendorQuickFilters): VendorListView {
  if (isQuickViewActive(view, filters)) {
    const cleared: VendorListView = { ...view };
    for (const key of Object.keys(filters) as (keyof VendorQuickFilters)[]) {
      if (key === 'review') cleared.review = 'all';
      else cleared[key] = 'all';
    }
    return cleared;
  }
  return { ...view, ...filters };
}
