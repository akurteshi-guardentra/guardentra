import { describe, expect, it } from 'vitest';
import {
  answerKind,
  inQuestionnaireOrder,
  questionNumbers,
  summariseAnswersByCategory,
} from '../lib/vendor/reviewAnswerSummary';

describe('review answer summary', () => {
  it('classifies answers', () => {
    expect(answerKind('Yes')).toBe('yes');
    expect(answerKind(' no ')).toBe('no');
    expect(answerKind('Partially')).toBe('partially');
    expect(answerKind('Not Applicable')).toBe('notApplicable');
    expect(answerKind('Quarterly')).toBe('other');
    expect(answerKind(['SOC 2'])).toBe('other');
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
    expect(rows.map((r) => r.category)).toEqual(['Company Profile', 'Access Control', 'Data Protection', 'Other']);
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
});
