import { describe, expect, it } from 'vitest';
import { deriveAttentionItems } from '../lib/dashboardAttention';

const TODAY = '2026-12-19';

describe('dashboard "needs your attention" list', () => {
  it('lists answers waiting for review first, then overdue questionnaires oldest first', () => {
    const items = deriveAttentionItems(
      [
        { id: 'late-new', status: 'Sent', vendorId: 'v1', vendorName: 'Acme', dueDate: '2026-12-18' },
        { id: 'review', status: 'Under Review', vendorId: 'v2', vendorName: 'Borealis' },
        { id: 'late-old', status: 'In Progress', vendorId: 'v3', vendorName: 'Cobalt', dueAt: '2026-11-01T10:00:00.000Z' },
      ],
      TODAY,
    );
    expect(items.map((i) => i.id)).toEqual(['review', 'late-old', 'late-new']);
    expect(items[0]).toMatchObject({ kind: 'review', href: '/assessments?vendorId=v2' });
    expect(items[1].detail).toContain('Nov 1, 2026');
  });

  it('leaves out work that is not waiting on anyone', () => {
    const items = deriveAttentionItems(
      [
        { id: 'done', status: 'Completed', vendorId: 'v1', vendorName: 'Acme', dueDate: '2026-01-01' },
        { id: 'due-today', status: 'Sent', vendorId: 'v2', vendorName: 'Borealis', dueDate: TODAY },
        { id: 'future', status: 'Sent', vendorId: 'v3', vendorName: 'Cobalt', dueDate: '2027-01-10' },
        { id: 'no-due', status: 'In Progress', vendorId: 'v4', vendorName: 'Delta' },
        { id: 'bad-due', status: 'Sent', vendorId: 'v5', vendorName: 'Echo', dueDate: 'soon' },
      ],
      TODAY,
    );
    expect(items).toEqual([]);
  });

  it('lists a past-due assessment that was never started, as the tracker does', () => {
    const items = deriveAttentionItems(
      [{ id: 'unsent', status: 'Not Started', vendorId: 'v1', vendorName: 'Acme', dueDate: '2026-12-01' }],
      TODAY,
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'overdue' });
    expect(items[0].detail).toContain('not started');
  });

  it('does not call a remediation follow-up ready for review', () => {
    const items = deriveAttentionItems(
      [
        { id: 'fix', status: 'Under Review', decisionOutcome: 'remediate', vendorId: 'v1', vendorName: 'Acme', dueDate: '2026-12-01' },
        { id: 'new', status: 'Under Review', vendorId: 'v2', vendorName: 'Borealis' },
      ],
      TODAY,
    );
    expect(items.map((i) => i.id)).toEqual(['new']);
  });

  it('is safe with missing or odd fields and encodes the vendor id', () => {
    const items = deriveAttentionItems(
      [
        { id: 'a', status: 'Under Review' },
        { id: 'b', status: 'Under Review', vendorId: 'v 1&x', vendorName: '  ' },
        { id: 'c', vendorId: 'v9', dueDate: '2026-12-01' },
      ],
      TODAY,
    );
    expect(items[0]).toMatchObject({ vendorName: 'Vendor', href: '/assessments' });
    expect(items[1].href).toBe('/assessments?vendorId=v%201%26x');
    // No status stored means "Sent", the same default the tracker uses.
    expect(items[2]).toMatchObject({ id: 'c', kind: 'overdue' });
  });
});

describe('work queue waiting time and action', () => {
  it('says how long answers have waited and how late a questionnaire is', async () => {
    const { deriveAttentionItems, formatWaiting } = await import('../lib/dashboardAttention');
    const items = deriveAttentionItems(
      [
        { id: 'r3', status: 'Under Review', vendorId: 'v1', vendorName: 'Acme', completedAt: '2026-12-16T22:10:00.000Z', submittedSnapshot: { submittedAt: '2026-12-16T22:10:00.000Z' } },
        { id: 'r0', status: 'Under Review', vendorId: 'v2', vendorName: 'Borealis', completedAt: '2026-12-19T01:00:00.000Z' },
        { id: 'r?', status: 'Under Review', vendorId: 'v3', vendorName: 'Cobalt' },
        { id: 'late', status: 'Sent', vendorId: 'v4', vendorName: 'Delta', dueDate: '2026-12-18' },
      ],
      '2026-12-19',
    );
    const by = Object.fromEntries(items.map((i) => [i.id, i]));
    expect(by.r3).toMatchObject({ action: 'Review answers', waitingDays: 3 });
    expect(formatWaiting(by.r3)).toBe('Waiting 3 days');
    expect(formatWaiting(by.r0)).toBe('Came in today');
    expect(formatWaiting(by['r?'])).toBeNull();
    expect(by.late).toMatchObject({ action: 'Open questionnaire', waitingDays: 1 });
    expect(formatWaiting(by.late)).toBe('1 day late');
  });
});
