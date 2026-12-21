import { describe, expect, it } from 'vitest';
import {
  answerKind,
  inQuestionnaireOrder,
  questionNumbers,
  questionnaireOrder,
  summariseAnswersByCategory,
} from '../lib/vendor/reviewAnswerSummary';

describe('review answer summary', () => {
  it('classifies answers by the exact option strings the questionnaire stores', () => {
    expect(answerKind('Yes')).toBe('yes');
    expect(answerKind('No')).toBe('no');
    expect(answerKind('Partially')).toBe('partially');
    expect(answerKind('Not Applicable')).toBe('notApplicable');
    // Choice answers that only start with "No" are not a No.
    expect(answerKind('No SOC 2 report')).toBe('other');
    expect(answerKind('Not performed')).toBe('other');
    expect(answerKind('Quarterly')).toBe('other');
    // Not the stored spelling: counted as Other, as the exception rule would not flag it either.
    expect(answerKind('no')).toBe('other');
    expect(answerKind('YES')).toBe('other');
    expect(answerKind('N/A')).toBe('other');
    expect(answerKind(['None of the above'])).toBe('other');
    expect(answerKind(true)).toBe('other');
    expect(answerKind([])).toBe('unanswered');
    expect(answerKind('')).toBe('unanswered');
    expect(answerKind('   ')).toBe('unanswered');
    expect(answerKind(undefined)).toBe('unanswered');
  });

  const questions = [
    { id: 'd1', category: 'Data Protection' },
    { id: 'c1', category: 'Company Profile' },
    { id: 'x1' },
    { id: 'a1', category: 'Access Control' },
    { category: 'Access Control' },
  ];

  it('numbers questions in walking order and puts uncategorised ones last', () => {
    expect(Array.from(questionNumbers(questions).entries())).toEqual([['c1', 1], ['a1', 2], ['d1', 4], ['x1', 5]]);
  });

  it('every question lands in exactly one column', () => {
    const rows = summariseAnswersByCategory(questions, { d1: 'No', c1: 'Yes', x1: 'text' });
    expect(rows.map((r) => r.category)).toEqual(['Company Profile', 'Access Control', 'Data Protection', 'General']);
    for (const r of rows) {
      expect(r.yes + r.partially + r.no + r.notApplicable + r.other + r.unanswered).toBe(r.total);
    }
    expect(rows[1]).toMatchObject({ total: 2, unanswered: 2 });
    expect(summariseAnswersByCategory(questions, null).every((r) => r.unanswered === r.total)).toBe(true);
    expect(summariseAnswersByCategory([], {})).toEqual([]);
  });

  it('orders items by question number and keeps unknown ids at the end in their order', () => {
    const items = [{ id: 'zz' }, { id: 'd1' }, { id: 'yy' }, { id: 'c1' }];
    expect(inQuestionnaireOrder(items, questions).map((i) => i.id)).toEqual(['c1', 'd1', 'zz', 'yy']);
  });

  it('returns the question objects unchanged and numbers a repeated id once', () => {
    const noCategory = { id: 'x1' };
    const ordered = questionnaireOrder([noCategory, { id: 'c1', category: 'Company Profile' }]);
    expect(ordered[1]).toBe(noCategory);
    expect(ordered[1]).not.toHaveProperty('category');
    const dup = [{ id: 'c1', category: 'Company Profile' }, { id: 'c1', category: 'Company Profile' }, { id: 'a1', category: 'Access Control' }];
    expect(Array.from(questionNumbers(dup).entries())).toEqual([['c1', 1], ['a1', 3]]);
    expect(summariseAnswersByCategory(dup, { c1: 'Yes' })[0]).toMatchObject({ total: 2, yes: 2 });
  });
});
