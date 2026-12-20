import { describe, expect, it } from 'vitest';
import {
  firstUnansweredRequired,
  missingRequiredCount,
  orderPortalQuestions,
  portalReviewSummary,
} from '../lib/vendor/portalReview';

const q = (id: string, category: string, required = true) => ({ id, category, question: `Question ${id}`, required });

describe('vendor questionnaire review step', () => {
  const stored = [q('d1', 'Data Protection'), q('c1', 'Company Profile'), q('x1', 'Custom'), q('a1', 'Access Control'), q('c2', 'Company Profile', false)];
  const ordered = orderPortalQuestions(stored);

  it('orders by the standard categories, unknown categories last', () => {
    expect(ordered.map((x) => x.id)).toEqual(['c1', 'c2', 'a1', 'd1', 'x1']);
  });

  it('finds the first required question without an answer in walking order', () => {
    expect(firstUnansweredRequired(ordered, {})?.id).toBe('c1');
    expect(firstUnansweredRequired(ordered, { c1: 'Yes' })?.id).toBe('a1');
    // An empty multiple-choice answer is not an answer.
    expect(firstUnansweredRequired(ordered, { c1: 'Yes', a1: [] })?.id).toBe('a1');
  });

  it('skips optional questions: none left means the vendor can go to the review step', () => {
    expect(firstUnansweredRequired(ordered, { c1: 'Yes', a1: 'No', d1: 'Partially', x1: 'Yes' })).toBeNull();
  });

  it('summarises each category and lists only required questions as open', () => {
    const summary = portalReviewSummary(ordered, { c1: 'Yes', d1: 'No' });
    expect(summary.map((r) => [r.category, r.answered, r.total, r.missing.map((m) => m.id)])).toEqual([
      ['Company Profile', 1, 2, []],
      ['Access Control', 0, 1, ['a1']],
      ['Data Protection', 1, 1, []],
      ['Custom', 0, 1, ['x1']],
    ]);
    expect(missingRequiredCount(summary)).toBe(2);
  });

  it('handles an empty questionnaire', () => {
    expect(portalReviewSummary([], {})).toEqual([]);
    expect(firstUnansweredRequired([], {})).toBeNull();
  });
});
