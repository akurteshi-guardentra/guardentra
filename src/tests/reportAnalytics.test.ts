import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  highRiskTileCaption,
  deriveReportAnalytics,
  formatDays,
  median,
  recentMonths,
  reportHighlights,
} from '../lib/reports/analytics';
import { planIncludesReports, reportsAccess } from '../lib/reports/access';
import { FEATURES, isRouteEnabled } from '../lib/featureFlags';

const NOW = Date.parse('2026-12-30T12:00:00.000Z');
const day = (d: string) => `${d}T10:00:00.000Z`;

const vendors = [
  { id: 'v1', name: 'Alpha', category: 'SaaS', criticality: 'Critical', status: 'Active', residualRiskLevel: 'High', createdAt: day('2026-12-01'), nextReviewAt: day('2026-12-10') },
  { id: 'v2', name: 'Beta', category: 'SaaS', criticality: 'High', status: 'Active', createdAt: day('2026-09-20') },
  { id: 'v3', name: 'Gamma', category: 'Payroll', criticality: 'Low', status: 'Active', residualRiskLevel: 'Low', createdAt: day('2026-01-05') },
  { id: 'v4', name: 'Old', category: 'SaaS', criticality: 'Critical', status: 'Archived', residualRiskLevel: 'Critical', createdAt: day('2026-12-02') },
  { id: 'v5', name: 'Zeta', criticality: 'Medium', status: 'Active', residualRiskLevel: 'Critical', createdAt: day('2025-01-01') },
];

const assessments = [
  // Sent, answered in 4 days (on time) and approved 2 days later, all in the last 90 days.
  { id: 'a1', vendorId: 'v3', vendorName: 'Gamma', status: 'Completed', frameworks: ['soc2'], sentAt: day('2026-12-01'), dueAt: day('2026-12-15'), completedAt: day('2026-12-07'), submittedSnapshot: { submittedAt: day('2026-12-05') }, decisionOutcome: 'approved', decidedAt: day('2026-12-07'), portalOpen: false },
  // Answered late (after the due day), waiting for a decision.
  { id: 'a2', vendorId: 'v1', vendorName: 'Alpha', status: 'Under Review', frameworks: ['soc2', 'iso27001'], sentAt: day('2026-11-01'), dueAt: day('2026-11-10'), submittedSnapshot: { submittedAt: day('2026-11-21') }, portalOpen: false },
  // With the vendor and 10 days past the due day.
  { id: 'a3', vendorId: 'v2', vendorName: 'Beta', status: 'In Progress', frameworks: ['soc2'], sentAt: day('2026-12-05'), dueAt: day('2026-12-20'), portalOpen: true },
  // Sent back for fixes: with the vendor, the first due date no longer counts as late.
  { id: 'a4', vendorId: 'v5', vendorName: 'Zeta', status: 'In Progress', sentAt: day('2026-08-20'), dueAt: day('2026-09-01'), completedAt: day('2026-08-30'), decisionOutcome: 'remediate', decidedAt: day('2026-09-05'), portalOpen: true },
  // Never sent.
  { id: 'a5', vendorId: 'v2', vendorName: 'Beta', status: 'Not Started', dueAt: day('2026-12-01') },
  // Sent back for fixes and not touched by the vendor yet: stored as Under Review with the portal open.
  { id: 'a7', vendorId: 'v5', vendorName: 'Zeta', status: 'Under Review', sentAt: day('2025-11-01'), dueAt: day('2025-11-20'), submittedSnapshot: { submittedAt: day('2025-11-15') }, decisionOutcome: 'remediate', decidedAt: day('2025-11-25'), portalOpen: true },
  // An empty assessment that was archived: stored as Completed and "rejected", but nobody answered or decided it.
  { id: 'a8', vendorId: 'v3', vendorName: 'Gamma', status: 'Completed', sentAt: day('2026-12-01'), dueAt: day('2026-12-10'), completedAt: day('2026-12-20'), archivedAt: day('2026-12-20'), decisionOutcome: 'rejected', decidedAt: day('2026-12-20'), portalOpen: false },
  // An older row without the vendor's own submit time: the decision moved completedAt, so it is counted but not timed.
  { id: 'a9', vendorId: 'v3', vendorName: 'Gamma', status: 'Completed', sentAt: day('2026-10-10'), dueAt: day('2026-10-12'), completedAt: day('2026-11-28'), decisionOutcome: 'approved', decidedAt: day('2026-11-28'), portalOpen: false },
  // A decision outcome without a decision time is not a recorded decision.
  { id: 'a6', vendorId: 'v2', vendorName: 'Beta', status: 'Completed', sentAt: day('2026-12-02'), completedAt: day('2026-12-03'), decisionOutcome: 'rejected' },
];

describe('report analytics', () => {
  const a = deriveReportAnalytics(assessments, vendors, '90d', NOW);

  it('counts vendors from stored labels and leaves archived vendors out', () => {
    expect(a.vendors.active).toBe(4);
    expect(a.vendors.reviewed).toBe(3);
    expect(a.vendors.coveragePct).toBe(75);
    expect(a.vendors.highResidual).toBe(2);
    expect(a.vendors.importantNotReviewed).toBe(1);
    // Alpha's review date has passed, but its new assessment (a2) is already under way.
    expect(a.vendors.reviewOverdue).toBe(0);
    expect(a.vendors.added).toEqual({ now: 1, before: 1 });
    expect(a.highRiskVendors.map((v) => v.name)).toEqual(['Zeta', 'Alpha']);
    expect(a.categories[0]).toEqual({ category: 'SaaS', counts: [1, 0, 1, 0, 0], total: 2 });
    expect(a.categories.map((c) => c.category)).toContain('No category');
  });

  it('counts the period beside the period before it', () => {
    expect(a.period).toMatchObject({ from: '2026-10-01', to: '2026-12-30' });
    expect(a.flow.sent).toEqual({ now: 5, before: 1 });
    // a1, a2 and a6. a9 has no submit time left: its decision moved completedAt.
    expect(a.flow.submitted).toEqual({ now: 3, before: 1 });
    // a6 has an outcome but no decision time; a4 was decided in the period before.
    expect(a.flow.decided).toEqual({ now: 2, before: 1 });
    expect(a.outcomes.find((o) => o.outcome === 'approved')?.count).toBe(2);
    // The archived empty assessment (a8) is not a rejection.
    expect(a.outcomes.find((o) => o.outcome === 'rejected')?.count).toBe(0);
    expect(a.outcomeTotal).toBe(2);
  });

  it('measures time from stored dates only', () => {
    // Timed answers in the period: a1 = 4 days, a2 = 20 days. a6 and a9 have no submit time of the vendor's own.
    expect(a.flow.medianDaysToAnswer).toBe(12);
    expect(a.flow.medianDaysToDecision).toBe(2);
    // a1 on time, a2 late; a6 and a9 are not timed.
    expect(a.flow.onTimeBase).toBe(2);
    expect(a.flow.onTimePct).toBe(50);
  });

  it('lists what is open now', () => {
    expect(a.open.waitingForReview).toBe(1);
    // a3, and a4 and a7 which were sent back for fixes.
    expect(a.open.withVendor).toBe(3);
    // a3 is late; a4 is back with the vendor for fixes; a5 was never sent but is past its day.
    expect(a.open.lateList.map((l) => [l.id, l.daysLate])).toEqual([['a5', 29], ['a3', 10]]);
  });

  it('puts each date in its calendar month and counts packs of sent questionnaires', () => {
    expect(a.months.map((m) => m.month)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    expect(a.months[5]).toMatchObject({ label: 'Dec 2026', sent: 3, submitted: 2, decided: 1 });
    expect(a.months[4]).toMatchObject({ sent: 1, submitted: 1, decided: 1 });
    expect(a.months[1]).toMatchObject({ sent: 1, submitted: 1, decided: 0 });
    expect(a.frameworks).toEqual([{ id: 'soc2', count: 3 }, { id: 'iso27001', count: 1 }]);
  });

  it('gives null, not zero, when nothing can be measured', () => {
    const empty = deriveReportAnalytics([], [], '30d', NOW);
    expect(empty.vendors.coveragePct).toBeNull();
    expect(empty.flow.medianDaysToAnswer).toBeNull();
    expect(empty.flow.onTimePct).toBeNull();
    expect(reportHighlights(empty)).toEqual(['No vendors are in the register yet.']);
    expect(formatDays(null)).toBe('No data yet');
  });

  it('ignores dates in the future and unusable dates', () => {
    const odd = deriveReportAnalytics(
      [{ id: 'x', status: 'Sent', sentAt: day('2027-03-01') }, { id: 'y', status: 'Sent', sentAt: 'soon' }],
      [],
      '30d',
      NOW,
    );
    expect(odd.flow.sent).toEqual({ now: 0, before: 0 });
  });

  it('writes the summary from the counts', () => {
    const lines = reportHighlights(a);
    expect(lines[0]).toBe('3 of 4 active vendors have a recorded review result (75%).');
    expect(lines).toContain('2 vendors are rated Critical or High after review.');
    expect(lines).toContain('1 vendor of Critical or High importance has not been reviewed yet.');
    expect(lines).toContain('Last 90 days: 5 questionnaires sent, 3 answered, 2 decided.');
    expect(lines).toContain('2 open questionnaires are past the due date.');
  });

  describe('a "sent back for fixes" round', () => {
    const base = { vendorId: 'v3', vendorName: 'Gamma', sentAt: day('2026-12-01'), dueAt: day('2026-12-10') };
    const firstRound = { submittedAt: day('2026-12-04') };

    it('keeps the send-back decision after the vendor has submitted again', () => {
      const r = deriveReportAnalytics(
        [{ ...base, id: 'r1', status: 'Under Review', portalOpen: false, decisionOutcome: 'remediate', decidedAt: day('2026-12-06'), completedAt: day('2026-12-20'), submittedSnapshot: { submittedAt: day('2026-12-20'), earlierSubmissions: [firstRound] } }],
        [],
        '30d',
        NOW,
      );
      expect(r.flow.decided.now).toBe(1);
      expect(r.outcomes.find((o) => o.outcome === 'remediate')?.count).toBe(1);
      expect(r.months[r.months.length - 1].decided).toBe(1);
      // Answered once, at the first submit: 3 days, before the due day.
      expect(r.flow.submitted.now).toBe(1);
      expect(r.flow.medianDaysToAnswer).toBe(3);
      expect(r.flow.onTimePct).toBe(100);
      // The decision was about the first answers: 4 Dec to 6 Dec.
      expect(r.flow.medianDaysToDecision).toBe(2);
      expect(r.open).toMatchObject({ waitingForReview: 1, withVendor: 0, overdue: 0 });
    });

    it('times a later approval from the first answer and from the answers it was about', () => {
      const r = deriveReportAnalytics(
        [{ ...base, id: 'r2', status: 'Completed', portalOpen: false, decisionOutcome: 'approved', decidedAt: day('2026-12-22'), completedAt: day('2026-12-22'), submittedSnapshot: { submittedAt: day('2026-12-20'), earlierSubmissions: [firstRound] } }],
        [],
        '30d',
        NOW,
      );
      expect(r.flow.submitted.now).toBe(1);
      expect(r.flow.medianDaysToAnswer).toBe(3);
      expect(r.flow.onTimePct).toBe(100);
      expect(r.flow.medianDaysToDecision).toBe(2);
      expect(r.outcomes.find((o) => o.outcome === 'approved')?.count).toBe(1);
      expect(r.outcomes.find((o) => o.outcome === 'remediate')?.count).toBe(0);
    });

    it('does not count a decision on a questionnaire the vendor never submitted as an answer', () => {
      const r = deriveReportAnalytics(
        [{ ...base, id: 'r3', status: 'Completed', portalOpen: false, decisionOutcome: 'rejected', decidedAt: day('2026-12-15'), completedAt: day('2026-12-15') }],
        [],
        '30d',
        NOW,
      );
      expect(r.flow.submitted.now).toBe(0);
      expect(r.flow.decided.now).toBe(1);
      expect(r.flow.medianDaysToAnswer).toBeNull();
      expect(r.flow.medianDaysToDecision).toBeNull();
      expect(r.flow.onTimePct).toBeNull();
    });
  });

  it('does not count reviews that have come due when the rows read are incomplete', () => {
    const vendor = [{ id: 'd1', name: 'Due', status: 'Active', criticality: 'Low', nextReviewAt: day('2026-12-10') }];
    const cut = deriveReportAnalytics([], vendor, '30d', NOW, false);
    expect(cut.vendors.reviewOverdue).toBeNull();
    expect(reportHighlights(cut).join(' ')).not.toContain('due for a new review');
  });

  it('reads a stored timestamp as well as an ISO time', () => {
    const r = deriveReportAnalytics([], [{ id: 't1', name: 'Seeded', status: 'Active', createdAt: { toMillis: () => NOW - 86_400_000 } }], '30d', NOW);
    expect(r.vendors.added.now).toBe(1);
  });

  it('uses the Dashboard rule for a review that has come due', () => {
    const past = day('2026-12-10');
    const due = deriveReportAnalytics(
      [],
      [
        { id: 'd1', name: 'Due', status: 'Active', criticality: 'Low', nextReviewAt: past },
        { id: 'd2', name: 'Ended', status: 'Terminated', criticality: 'Low', nextReviewAt: past },
      ],
      '30d',
      NOW,
    );
    expect(due.vendors.reviewOverdue).toBe(1);
    expect(reportHighlights(due)).toContain('1 vendor is due for a new review.');
  });

  it('has small helpers that behave', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(formatDays(0)).toBe('Under a day');
    expect(formatDays(1)).toBe('1 day');
    expect(formatDays(2.5)).toBe('2.5 days');
    expect(recentMonths(Date.parse('2027-01-31T23:00:00Z'), 3).map((m) => m.label)).toEqual(['Nov 2026', 'Dec 2026', 'Jan 2027']);
  });
});

describe('who gets reports', () => {
  it('is the Business plan and above, while it is being paid for', () => {
    expect(planIncludesReports({ planId: 'business', subscriptionStatus: 'active' }, false)).toBe(true);
    expect(planIncludesReports({ planId: 'enterprise', subscriptionStatus: 'trialing' }, false)).toBe(true);
    expect(planIncludesReports({ planId: 'business', subscriptionStatus: 'canceled' }, false)).toBe(false);
    expect(planIncludesReports({ planId: 'professional', subscriptionStatus: 'active' }, false)).toBe(false);
    expect(planIncludesReports({ planId: 'starter' }, false)).toBe(false);
    expect(planIncludesReports(null, false)).toBe(false);
    // The older top plan ranks with Enterprise in the shared plan table.
    expect(planIncludesReports({ planId: 'gov', subscriptionStatus: 'active' }, false)).toBe(true);
  });

  it('decides from the shared plan table, one row for the page and one for the PDF', () => {
    const small = reportsAccess({ planId: 'professional', subscriptionStatus: 'active' }, false);
    expect(small.analytics).toMatchObject({ allowed: false, feature: 'advancedAnalytics', requiredPlanName: 'Business' });
    expect(small.report).toMatchObject({ allowed: false, feature: 'executiveReporting', requiredPlanName: 'Business' });
    const business = reportsAccess({ planId: 'business', subscriptionStatus: 'past_due' }, false);
    expect(business.analytics.allowed).toBe(true);
    expect(business.report.allowed).toBe(true);
    const staging = reportsAccess({ planId: 'starter' }, true);
    expect(staging.analytics.allowed).toBe(true);
    expect(staging.report.allowed).toBe(true);
  });

  it('is everyone where the all-plans switch is on', () => {
    expect(planIncludesReports({ planId: 'starter' }, true)).toBe(true);
  });
});

describe('the Reports switch', () => {
  it('is off unless an environment turns it on, so the address shows "Coming later"', () => {
    expect(FEATURES.executiveReports).toBe(false);
    expect(FEATURES.reportsAllPlans).toBe(false);
    expect(isRouteEnabled('/executive-reports')).toBe(false);
  });

  it('never shows Reports to every plan in a hosted environment: the plan decides there', () => {
    const root = path.resolve(__dirname, '../..');
    const hosted = readdirSync(root).filter((name) => /^apphosting.*\.ya?ml$/.test(name));
    expect(hosted).toEqual(expect.arrayContaining(['apphosting.staging.yaml', 'apphosting.prod.yaml', 'apphosting.production.yaml']));
    for (const name of hosted) {
      // A comment may name the switch; a variable entry may not.
      expect(readFileSync(path.join(root, name), 'utf8'), name).not.toMatch(/variable:\s*["']?VITE_FEATURE_REPORTS_ALL_PLANS/);
    }
  });
});

describe('the line under the "Critical or High after review" tile', () => {
  const vendors = (over: Partial<ReturnType<typeof deriveReportAnalytics>['vendors']>) => ({
    ...deriveReportAnalytics([], [], '30d', Date.UTC(2026, 11, 30)).vendors,
    ...over,
  });

  it('never says everything is reviewed while a vendor is still waiting', () => {
    const line = highRiskTileCaption(vendors({ active: 3, reviewed: 1, importantNotReviewed: 0 }));
    expect(line).toBe('Of 1 reviewed vendor. 2 not reviewed yet');
    expect(line).not.toMatch(/every|all/i);
  });

  it('names important vendors that are not reviewed first', () => {
    expect(highRiskTileCaption(vendors({ active: 5, reviewed: 2, importantNotReviewed: 1 }))).toBe(
      '1 vendor of Critical or High importance not reviewed yet',
    );
    expect(highRiskTileCaption(vendors({ active: 5, reviewed: 2, importantNotReviewed: 2 }))).toBe(
      '2 vendors of Critical or High importance not reviewed yet',
    );
  });

  it('says all are reviewed only when all are, with the number', () => {
    expect(highRiskTileCaption(vendors({ active: 4, reviewed: 4 }))).toBe('All 4 active vendors are reviewed');
    expect(highRiskTileCaption(vendors({ active: 1, reviewed: 1 }))).toBe('The 1 active vendor is reviewed');
    expect(highRiskTileCaption(vendors({ active: 0, reviewed: 0 }))).toBe('No active vendors yet');
  });
});
