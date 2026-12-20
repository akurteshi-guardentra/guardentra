import { describe, expect, it } from 'vitest';
import {
  checkApproval,
  exceptionsForReviewDisplay,
  listAssessmentExceptions,
} from '../lib/vendor/assessmentExceptions';

const questions = [
  { id: 'q1', question: 'MFA enforced?', category: 'Access', required: true },
  { id: 'q2', question: 'Backups tested?', category: 'Resilience', required: true },
  { id: 'q3', question: 'Pen test in the last year?', category: 'Testing', required: true },
  { id: 'q4', question: 'Incident plan?', category: 'Response', required: true },
];
const answers = { q1: 'Yes', q2: 'No', q3: 'Yes' };

describe('exceptions shown to the reviewer', () => {
  const all = listAssessmentExceptions({
    questions,
    answers,
    evidenceByQuestion: { q3: [{ storagePath: 'x', scanStatus: 'quarantined' }] },
  });

  it('starts from a list that flags every answered question for evidence', () => {
    expect(all.filter((e) => e.reason === 'missing_evidence').map((e) => e.id).sort()).toEqual(['q1', 'q2', 'q3']);
  });

  it('with uploads off, leaves out questions that simply have no file', () => {
    const shown = exceptionsForReviewDisplay(all, 'off');
    expect(shown.map((e) => `${e.id}:${e.reason}`).sort()).toEqual([
      'q2:negative',
      'q3:missing_evidence',
      'q4:unanswered',
    ]);
    // The file that exists but is not trusted is still listed.
    expect(shown.find((e) => e.id === 'q3')?.evidenceStatus).not.toBe('none');
  });

  it('keeps the full list while uploads are on or not yet known', () => {
    expect(exceptionsForReviewDisplay(all, 'on')).toBe(all);
    expect(exceptionsForReviewDisplay(all, 'unknown')).toBe(all);
  });

  it('does not change what the approval guard sees', () => {
    const input = {
      questions,
      evidenceByQuestion: { q3: [{ storagePath: 'x', scanStatus: 'quarantined' }] },
      uploads: 'off' as const,
    };
    const full = checkApproval({ ...input, exceptions: all });
    expect(full.block).not.toBeNull();
    // Shown list is for display; the page must keep passing `all` to the guard.
    expect(exceptionsForReviewDisplay(all, 'off').length).toBeLessThan(all.length);
  });
});
