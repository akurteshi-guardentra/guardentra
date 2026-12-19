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
