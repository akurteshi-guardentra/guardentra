import { describe, expect, it } from 'vitest';
import { deriveDashboardOverview, overviewHeadline } from '../lib/dashboardOverview';

const TODAY = '2026-12-19';

describe('dashboard overview', () => {
  it('counts assessments by status in workflow order and groups unknown statuses', () => {
    const o = deriveDashboardOverview(
      [
        { id: 'a', status: 'Completed' },
        { id: 'b', status: 'Sent', dueDate: '2026-12-01' },
        { id: 'c', status: 'Under Review' },
        { id: 'd', status: 'Sent', dueDate: '2027-01-01' },
        { id: 'e', status: 'Archived-ish' },
        { id: 'f' },
      ],
      [],
      TODAY,
    );
    expect(o.pipeline).toEqual([
      { label: 'Sent', count: 3 },
      { label: 'Under Review', count: 1 },
      { label: 'Completed', count: 1 },
      { label: 'Other', count: 1 },
    ]);
    expect(o.pipelineTotal).toBe(6);
    expect(o.pipeline.reduce((n, p) => n + p.count, 0)).toBe(o.pipelineTotal);
    expect(o.reviewCount).toBe(1);
    expect(o.overdueCount).toBe(1);
  });

  it('counts vendors by risk level, highest first, and leaves out vendors without one', () => {
    const o = deriveDashboardOverview(
      [],
      [
        { id: 'v1', criticality: 'Low' },
        { id: 'v2', criticality: 'High' },
        { id: 'v3', criticality: 'High' },
        { id: 'v4' },
        { id: 'v5', criticality: 'banana' },
        { id: 'v6', criticality: 'Critical', status: 'Archived' },
      ],
      TODAY,
    );
    expect(o.risk).toEqual([
      { label: 'High', count: 2 },
      { label: 'Low', count: 1 },
    ]);
    // Archived vendors are hidden on the Vendors page, so they are not counted here either.
    expect(o.activeVendorCount).toBe(5);
  });

  it('says all clear only when nothing is waiting', () => {
    expect(overviewHeadline({ reviewCount: 0, overdueCount: 0 })).toEqual({
      tone: 'clear',
      text: 'All clear. Nothing is waiting on you right now.',
    });
    expect(overviewHeadline({ reviewCount: 1, overdueCount: 0 }).text).toBe('1 assessment is ready for your review.');
    expect(overviewHeadline({ reviewCount: 2, overdueCount: 1 })).toEqual({
      tone: 'action',
      text: '2 assessments are ready for your review and 1 questionnaire is overdue.',
    });
  });
});

describe('overview risk matrix and since-last-visit', () => {
  it('places active vendors by importance and latest recorded review result', async () => {
    const { deriveRiskMatrix, MATRIX_COLUMNS } = await import('../lib/dashboardOverview');
    const matrix = deriveRiskMatrix([
      { id: 'a', criticality: 'Critical' },
      { id: 'b', criticality: 'Critical', residualRiskLevel: 'Low' },
      { id: 'c', criticality: 'High', residualRiskLevel: 'High' },
      { id: 'd', criticality: 'Low', residualRiskLevel: 'made-up' },
      { id: 'e', criticality: 'unknown' },
    ]);
    const col = (name: (typeof MATRIX_COLUMNS)[number]) => MATRIX_COLUMNS.indexOf(name);
    expect(matrix.rows.map((r) => r.criticality)).toEqual(['Critical', 'High', 'Low']);
    expect(matrix.rows[0].counts[col('Not reviewed')]).toBe(1);
    expect(matrix.rows[0].counts[col('Low')]).toBe(1);
    expect(matrix.rows[0].total).toBe(2);
    expect(matrix.rows[1].counts[col('High')]).toBe(1);
    // An unusable stored level counts as not reviewed; an unusable criticality is left out.
    expect(matrix.rows[2].counts[col('Not reviewed')]).toBe(1);
    expect(matrix.importantNotReviewed).toBe(1);
  });

  it('counts submissions and decisions after the last visit only', async () => {
    const { deriveSinceLastVisit } = await import('../lib/dashboardOverview');
    const rows = [
      { id: '1', completedAt: '2026-12-20T09:00:00.000Z', submittedSnapshot: { submittedAt: '2026-12-20T09:00:00.000Z' } },
      { id: '2', completedAt: '2026-12-18T09:00:00.000Z', decidedAt: '2026-12-20T10:00:00.000Z' },
      { id: '3', completedAt: 'soon', submittedAt: '2026-12-20T11:00:00.000Z', decidedAt: 7 },
    ];
    expect(deriveSinceLastVisit(rows, '2026-12-19T00:00:00.000Z')).toEqual({ submitted: 1, decided: 1 });
    expect(deriveSinceLastVisit(rows, null)).toEqual({ submitted: 0, decided: 0 });
    expect(deriveSinceLastVisit(rows, 'not a time')).toEqual({ submitted: 0, decided: 0 });
  });
});

describe('questionnaires with vendors', () => {
  it('lists questionnaires that are with the vendor, first due first, with the stored progress', async () => {
    const { deriveAnsweringItems } = await import('../lib/dashboardOverview');
    const items = deriveAnsweringItems([
      { id: 'late', status: 'In Progress', vendorId: 'v 1', vendorName: 'Beta', progressPct: 40.4, dueDate: '2026-12-30' },
      { id: 'none', status: 'Sent', vendorName: ' ', progressPct: 'x' },
      { id: 'soon', status: 'Sent', vendorId: 'v2', vendorName: 'Alpha', progress: 140, dueDate: '2026-12-21' },
      { id: 'unsent', status: 'Not Started', vendorName: 'Never invited', progressPct: 0 },
      { id: 'review', status: 'Under Review', progressPct: 100 },
      { id: 'done', status: 'Completed', progressPct: 100 },
      { id: 'back', status: 'In Progress', progressPct: 100, decisionOutcome: 'remediate', portalOpen: true },
    ]);
    expect(items).toEqual([
      { id: 'soon', vendorName: 'Alpha', href: '/assessments?vendorId=v2', percent: 100, dueDay: '2026-12-21' },
      { id: 'late', vendorName: 'Beta', href: '/assessments?vendorId=v%201', percent: 40, dueDay: '2026-12-30' },
      { id: 'none', vendorName: 'Vendor', href: '/assessments', percent: 0, dueDay: null },
    ]);
  });
});
