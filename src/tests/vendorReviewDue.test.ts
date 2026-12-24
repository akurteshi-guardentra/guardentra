import { describe, expect, it } from 'vitest';
import {
  hasAssessmentUnderWay,
  reviewDaysPast,
  reviewDueState,
  startReviewHref,
} from '../lib/vendor/reviewDue';
import { deriveReassessItems, formatWaiting } from '../lib/dashboardAttention';
import { deriveDashboardOverview } from '../lib/dashboardOverview';
import {
  DEFAULT_VENDOR_LIST_VIEW,
  isQuickViewActive,
  parseVendorListView,
  toggleQuickView,
  vendorListViewToParams,
  VENDOR_QUICK_VIEWS,
} from '../lib/vendor/vendorListView';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW + days * DAY).toISOString();

describe('vendor review due (#431)', () => {
  it('is due from the moment the review date arrives', () => {
    expect(reviewDueState({ nextReviewAt: at(0) }, [], NOW)).toBe('due');
    expect(reviewDueState({ nextReviewAt: at(-400) }, undefined, NOW)).toBe('due');
    expect(reviewDueState({ nextReviewAt: new Date(NOW + 1).toISOString() }, [], NOW)).toBe('soon');
  });

  it('is coming up within 14 days and nothing before that', () => {
    expect(reviewDueState({ nextReviewAt: at(14) }, [], NOW)).toBe('soon');
    expect(reviewDueState({ nextReviewAt: at(15) }, [], NOW)).toBeNull();
  });

  it('is due again after a finished assessment, which is the case the list used to miss', () => {
    expect(reviewDueState({ nextReviewAt: at(-1) }, [{ status: 'Completed' }], NOW)).toBe('due');
  });

  it('is never due while an assessment is under way', () => {
    for (const status of ['Sent', 'In Progress', 'Due Soon', 'Overdue', 'Under Review', 'Not Started', undefined]) {
      expect(reviewDueState({ nextReviewAt: at(-30) }, [{ status: 'Completed' }, { status }], NOW)).toBeNull();
    }
    expect(hasAssessmentUnderWay([{ status: 'Completed' }])).toBe(false);
    expect(hasAssessmentUnderWay([])).toBe(false);
  });

  it('asks nothing of a vendor that left the register or has no usable date', () => {
    expect(reviewDueState({ nextReviewAt: at(-1), status: 'Archived' }, [], NOW)).toBeNull();
    expect(reviewDueState({ nextReviewAt: at(-1), status: 'Terminated' }, [], NOW)).toBeNull();
    expect(reviewDueState({ nextReviewAt: 'soon' }, [], NOW)).toBeNull();
    expect(reviewDueState({ nextReviewAt: 20261223 }, [], NOW)).toBeNull();
    expect(reviewDueState({}, [], NOW)).toBeNull();
  });

  it('counts whole days since the date arrived', () => {
    expect(reviewDaysPast(at(0), NOW)).toBe(0);
    expect(reviewDaysPast(at(-2.5), NOW)).toBe(2);
    expect(reviewDaysPast(at(1), NOW)).toBeNull();
    expect(reviewDaysPast(undefined, NOW)).toBeNull();
  });

  it('starts the review on the new-assessment step with the vendor chosen', () => {
    expect(startReviewHref('ven 1/x')).toBe('/assessments/new?vendorId=ven%201%2Fx');
  });
});

describe('overview: vendors to review again', () => {
  const vendors = [
    { id: 'v_new', name: 'Fresh Co', nextReviewAt: at(200) },
    { id: 'v_due', name: ' Acme Cloud ', nextReviewAt: at(-3) },
    { id: 'v_older', name: 'Borealis', nextReviewAt: at(-40) },
    { id: 'v_running', name: 'Running Co', nextReviewAt: at(-10) },
    { id: 'v_archived', name: 'Gone Co', nextReviewAt: at(-10), status: 'Archived' },
    { id: 'v_noname', nextReviewAt: at(0) },
  ];
  const assessments = [
    { id: 'a1', vendorId: 'v_due', status: 'Completed' },
    { id: 'a2', vendorId: 'v_running', status: 'Completed' },
    { id: 'a3', vendorId: 'v_running', status: 'Sent', dueDate: '2027-02-01' },
  ];

  it('lists due vendors, longest waiting first, with a start link', () => {
    const items = deriveReassessItems(vendors, assessments, NOW);
    expect(items.map((i) => i.vendorId)).toEqual(['v_older', 'v_due', 'v_noname']);
    expect(items[1]).toMatchObject({
      id: 'reassess_v_due',
      kind: 'reassess',
      vendorName: 'Acme Cloud',
      href: '/assessments/new?vendorId=v_due',
      action: 'Start review',
      waitingDays: 3,
    });
    expect(items[1].detail).toBe('Review due. The review date was Dec 20, 2026.');
    expect(items[2].vendorName).toBe('Vendor');
    expect(formatWaiting(items[1])).toBe('Due 3 days ago');
    expect(formatWaiting(items[2])).toBe('Due today');
  });

  it('comes after answers to review and late questionnaires, and leaves their counts alone', () => {
    const o = deriveDashboardOverview(
      [...assessments, { id: 'a4', vendorId: 'v_x', status: 'Under Review' }, { id: 'a5', vendorId: 'v_y', status: 'Sent', dueDate: '2026-12-01' }],
      vendors,
      '2026-12-23',
      NOW,
    );
    expect(o.attention.map((a) => a.kind)).toEqual(['review', 'overdue', 'reassess', 'reassess', 'reassess']);
    expect(o.reviewCount).toBe(1);
    expect(o.overdueCount).toBe(1);
    expect(o.reassessCount).toBe(3);
  });

  it('lists no due reviews when the rows may be incomplete', () => {
    const o = deriveDashboardOverview(assessments, vendors, '2026-12-23', NOW, false);
    expect(o.reassessCount).toBe(0);
    expect(o.attention).toEqual([]);
  });
});

describe('assessment stage and review date are separate', () => {
  it('does not call a vendor with no questionnaire out overdue because its review date passed', async () => {
    const { deriveAssessmentStatus } = await import('../components/vendor/vendorsHelpers');
    const vendor = { id: 'v', name: 'V', nextReviewAt: at(-30) } as never;
    expect(deriveAssessmentStatus(vendor, [])).toBe('Not Started');
    expect(reviewDueState({ nextReviewAt: at(-30) }, [], NOW)).toBe('due');
  });
});

describe('vendor list: time to review again', () => {
  it('keeps the review filter in the page address and ignores other values', () => {
    expect(parseVendorListView(new URLSearchParams('review=due')).review).toBe('due');
    expect(parseVendorListView(new URLSearchParams('review=everything')).review).toBe('all');
    expect(parseVendorListView(new URLSearchParams('')).review).toBe('all');
    expect(vendorListViewToParams({ ...DEFAULT_VENDOR_LIST_VIEW, review: 'due' }).toString()).toBe('review=due');
    expect(vendorListViewToParams(DEFAULT_VENDOR_LIST_VIEW).toString()).toBe('');
  });

  it('has a quick view that turns the filter on and off without touching the others', () => {
    const quick = VENDOR_QUICK_VIEWS.find((q) => q.id === 'review-again')!;
    expect(quick.filters).toEqual({ review: 'due' });
    const start = { ...DEFAULT_VENDOR_LIST_VIEW, risk: 'High', search: 'acme' };
    const on = toggleQuickView(start, quick.filters);
    expect(on).toEqual({ ...start, review: 'due' });
    expect(isQuickViewActive(on, quick.filters)).toBe(true);
    expect(toggleQuickView(on, quick.filters)).toEqual(start);
  });
});

describe('overview headline with vendors to review again', () => {
  it('never says all clear while a review is due', async () => {
    const { overviewHeadline } = await import('../lib/dashboardOverview');
    expect(overviewHeadline({ reviewCount: 0, overdueCount: 0, reassessCount: 1 })).toEqual({
      tone: 'action',
      text: '1 vendor is due for a new review.',
    });
    expect(overviewHeadline({ reviewCount: 2, overdueCount: 1, reassessCount: 3 }).text).toBe(
      '2 assessments are ready for your review, 1 questionnaire is overdue and 3 vendors are due for a new review.',
    );
  });
});

describe('new-assessment step: which frameworks a vendor starts with', () => {
  it('uses the stored set, checked like the address parameter', async () => {
    const { startingFrameworksForVendor } = await import('../lib/vendor/fastTrackTriage');
    expect(startingFrameworksForVendor({ presetCount: 0, touched: false, stored: ['iso27001', 'hipaa'] })).toEqual(['iso27001', 'hipaa']);
    expect(
      startingFrameworksForVendor({ presetCount: 0, touched: false, stored: ['iso27001', 'made_up', 7, 'iso27001', 'custom'] }),
    ).toEqual(['iso27001']);
  });

  it('falls back to the defaults for a vendor with nothing stored, so another vendor\'s set does not stay', async () => {
    const { startingFrameworksForVendor, DEFAULT_WIZARD_FRAMEWORKS } = await import('../lib/vendor/fastTrackTriage');
    for (const stored of [undefined, null, [], ['made_up'], 'iso27001']) {
      expect(startingFrameworksForVendor({ presetCount: 0, touched: false, stored })).toEqual([...DEFAULT_WIZARD_FRAMEWORKS]);
    }
  });

  it('leaves the selection alone when the address named frameworks or the person already chose', async () => {
    const { startingFrameworksForVendor } = await import('../lib/vendor/fastTrackTriage');
    expect(startingFrameworksForVendor({ presetCount: 2, touched: false, stored: ['iso27001'] })).toBeNull();
    expect(startingFrameworksForVendor({ presetCount: 0, touched: true, stored: ['iso27001'] })).toBeNull();
  });
});
