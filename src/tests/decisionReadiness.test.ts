import { describe, expect, it } from 'vitest';
import { decisionReadiness, isDecisionReady } from '../lib/vendor/decisionReadiness';

const base = {
  vendorHasAnswered: true,
  outcome: 'approved' as const,
  notes: '',
  remediationOwner: '',
  remediationDueDate: '',
};

describe('decision readiness', () => {
  it('needs only vendor answers to approve or reject', () => {
    expect(decisionReadiness(base).map((i) => i.id)).toEqual(['answers', 'outcome']);
    expect(isDecisionReady(base)).toBe(true);
    expect(isDecisionReady({ ...base, outcome: 'rejected' })).toBe(true);
  });

  it('is not ready before the vendor has answered', () => {
    const items = decisionReadiness({ ...base, vendorHasAnswered: false });
    expect(items).toEqual([
      { id: 'answers', label: 'The vendor has answered', done: false },
      { id: 'outcome', label: 'Outcome chosen', done: true },
    ]);
    expect(isDecisionReady({ ...base, vendorHasAnswered: false })).toBe(false);
  });

  it('asks for notes, owner and due date on a conditional approval', () => {
    const input = { ...base, outcome: 'conditional' as const };
    expect(decisionReadiness(input).map((i) => [i.id, i.done])).toEqual([
      ['answers', true],
      ['outcome', true],
      ['notes', false],
      ['owner', false],
      ['dueDate', false],
    ]);
    expect(isDecisionReady(input)).toBe(false);
    expect(
      isDecisionReady({ ...input, notes: 'Fix MFA', remediationOwner: 'Dana', remediationDueDate: '2027-01-15' }),
    ).toBe(true);
  });

  it('is not ready until the reviewer picks an outcome', () => {
    const input = { ...base, outcome: null };
    expect(decisionReadiness(input)).toEqual([
      { id: 'answers', label: 'The vendor has answered', done: true },
      { id: 'outcome', label: 'Outcome chosen', done: false },
    ]);
    expect(isDecisionReady(input)).toBe(false);
  });

  it('treats blank notes and owner as missing and words remediation its own way', () => {
    const input = { ...base, outcome: 'remediate' as const, notes: '   ', remediationOwner: ' ', remediationDueDate: '2027-01-15' };
    const items = decisionReadiness(input);
    expect(items.find((i) => i.id === 'notes')).toEqual({ id: 'notes', label: 'Remediation notes written down', done: false });
    expect(items.find((i) => i.id === 'owner')?.done).toBe(false);
    expect(items.find((i) => i.id === 'dueDate')?.done).toBe(true);
  });
});
