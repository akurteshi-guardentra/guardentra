import { describe, expect, it } from 'vitest';
import {
  exceptionReasonLabel,
  exceptionReasonsLabel,
  groupExceptionsByQuestion,
  listAssessmentExceptions,
  summarizeDecisionFlags,
} from '../lib/vendor/assessmentExceptions';

const questions = [
  { id: 'q_1', category: 'Access Control', question: 'MFA for privileged accounts?', required: true },
  { id: 'q_2', category: 'Access Control', question: 'SSO enforced?', required: true },
  { id: 'q_3', category: 'Data Protection', question: 'Encryption at rest?', required: true },
  { id: 'q_4', category: 'Company Profile', question: 'Company legal name?', required: false },
];

describe('listAssessmentExceptions', () => {
  it('flags unanswered required questions', () => {
    const ex = listAssessmentExceptions({
      questions,
      answers: { q_2: 'Yes', q_3: 'Yes' },
    });
    expect(ex.some((e) => e.id === 'q_1' && e.reason === 'unanswered')).toBe(true);
    expect(ex.some((e) => e.id === 'q_4')).toBe(false);
  });

  it('flags No and Partially as negative exceptions', () => {
    const ex = listAssessmentExceptions({
      questions,
      answers: { q_1: 'No', q_2: 'Partially', q_3: 'Yes' },
    });
    expect(ex.filter((e) => e.reason === 'negative').map((e) => e.id).sort()).toEqual([
      'q_1',
      'q_2',
    ]);
  });

  it('flags missing evidence only when evidence map is provided', () => {
    const withoutMap = listAssessmentExceptions({
      questions: [questions[0]],
      answers: { q_1: 'Yes' },
    });
    expect(withoutMap.some((e) => e.reason === 'missing_evidence')).toBe(false);

    const withEmpty = listAssessmentExceptions({
      questions: [questions[0]],
      answers: { q_1: 'Yes' },
      evidenceByQuestion: { q_1: [] },
    });
    expect(withEmpty.some((e) => e.id === 'q_1' && e.reason === 'missing_evidence')).toBe(true);

    const withFile = listAssessmentExceptions({
      questions: [questions[0]],
      answers: { q_1: 'Yes' },
      evidenceByQuestion: {
        q_1: [{ fileName: 'policy.pdf', storagePath: 'portal/a/p.pdf' }],
      },
    });
    expect(withFile.some((e) => e.reason === 'missing_evidence')).toBe(true);

    const clean = listAssessmentExceptions({
      questions: [questions[0]],
      answers: { q_1: 'Yes' },
      evidenceByQuestion: {
        q_1: [{ fileName: 'policy.pdf', storagePath: 'portal/a/p.pdf' }],
      },
      evidenceTrustByStoragePath: {
        'portal/a/p.pdf': { state: 'clean', storagePath: 'portal/a/p.pdf', updatedAt: 't' },
      },
    });
    expect(clean.some((e) => e.reason === 'missing_evidence')).toBe(false);
  });

  it('sorts by category then id', () => {
    const ex = listAssessmentExceptions({
      questions,
      answers: { q_1: 'No', q_3: 'No' },
    });
    const cats = ex.map((e) => e.category);
    expect(cats[0]).toBe('Access Control');
    expect(cats[cats.length - 1]).toBe('Data Protection');
  });

  it('labels reasons for UI', () => {
    expect(exceptionReasonLabel('unanswered')).toMatch(/unanswered/i);
    expect(exceptionReasonLabel('negative')).toMatch(/partially/i);
    expect(exceptionReasonLabel('missing_evidence')).toMatch(/evidence/i);
  });
});

describe('groupExceptionsByQuestion (#124 finding 6)', () => {
  it('lists a Partially answer with no trusted evidence once, with both reasons', () => {
    const raw = listAssessmentExceptions({
      questions,
      answers: { q_1: 'Partially', q_2: 'Yes', q_3: 'Yes' },
      evidenceByQuestion: { q_2: [], q_3: [] },
      evidenceTrustByStoragePath: {},
    });
    expect(raw.filter((e) => e.id === 'q_1').map((e) => e.reason)).toEqual([
      'negative',
      'missing_evidence',
    ]);
    const grouped = groupExceptionsByQuestion(raw);
    const q1 = grouped.filter((e) => e.id === 'q_1');
    expect(q1).toHaveLength(1);
    expect(q1[0].reasons).toEqual(['negative', 'missing_evidence']);
    expect(exceptionReasonsLabel(q1[0].reasons)).toBe('No / Partially · Missing evidence');
    expect(new Set(grouped.map((e) => e.id)).size).toBe(grouped.length);
  });

  it('keeps the ungrouped list intact for the approval guard', () => {
    const raw = listAssessmentExceptions({
      questions,
      answers: { q_1: 'Partially', q_2: 'Yes', q_3: 'Yes' },
      evidenceByQuestion: {},
      evidenceTrustByStoragePath: {},
    });
    groupExceptionsByQuestion(raw);
    expect(raw.some((e) => e.reason === 'missing_evidence')).toBe(true);
  });
});

describe('summarizeDecisionFlags (#436 B4)', () => {
  const clean = (path: string) => ({ [path]: { state: 'clean' as const, storagePath: path, updatedAt: 't' } });
  const bad = (path: string) => ({ [path]: { state: 'quarantined' as const, storagePath: path, updatedAt: 't' } });
  const file = (path: string) => ({ fileName: 'f.pdf', storagePath: path });

  function summary(input: {
    answers: Record<string, string>;
    evidenceByQuestion?: Record<string, unknown>;
    trust?: Record<string, { state: 'clean' | 'quarantined'; storagePath: string; updatedAt: string }>;
  }) {
    // The decision API reads an absent evidence map as "no files".
    const exceptions = listAssessmentExceptions({
      questions,
      answers: input.answers,
      evidenceByQuestion: (input.evidenceByQuestion ?? {}) as Record<string, unknown[]>,
      evidenceTrustByStoragePath: input.trust,
    });
    return summarizeDecisionFlags({
      exceptions,
      questions,
      evidenceByQuestion: input.evidenceByQuestion,
      evidenceTrustByStoragePath: input.trust,
    });
  }

  it('counts a question with two flags once and keeps "no file" apart', () => {
    expect(summary({ answers: { q_1: 'No', q_2: 'Partially', q_3: 'Yes' } })).toEqual({
      flaggedQuestionCount: 2,
      noFileQuestionCount: 3,
      flagCounts: { negative: 2, no_file: 3 },
    });
  });

  it('all Yes with no files flags nothing', () => {
    expect(summary({ answers: { q_1: 'Yes', q_2: 'Yes', q_3: 'Yes' } })).toEqual({
      flaggedQuestionCount: 0,
      noFileQuestionCount: 3,
      flagCounts: { no_file: 3 },
    });
  });

  it('all Yes with clean files flags nothing at all', () => {
    expect(
      summary({
        answers: { q_1: 'Yes', q_2: 'Yes', q_3: 'Yes' },
        evidenceByQuestion: { q_1: [file('p/1')], q_2: [file('p/2')], q_3: [file('p/3')] },
        trust: { ...clean('p/1'), ...clean('p/2'), ...clean('p/3') },
      }),
    ).toEqual({ flaggedQuestionCount: 0, noFileQuestionCount: 0, flagCounts: {} });
  });

  it('counts a blocked file next to a clean one, and one on an optional question', () => {
    expect(
      summary({
        answers: { q_1: 'Yes', q_2: 'Yes', q_3: 'Yes', q_4: 'Acme' },
        evidenceByQuestion: {
          q_1: [file('p/1'), file('p/1bad')],
          q_2: [file('p/2')],
          q_3: [file('p/3')],
          q_4: [file('p/4bad')],
        },
        trust: { ...clean('p/1'), ...bad('p/1bad'), ...clean('p/2'), ...clean('p/3'), ...bad('p/4bad') },
      }),
    ).toEqual({ flaggedQuestionCount: 2, noFileQuestionCount: 0, flagCounts: { untrusted_file: 2 } });
  });

  it('counts a required question whose only file is blocked once, with its negative answer', () => {
    expect(
      summary({
        answers: { q_1: 'No', q_2: 'Yes', q_3: 'Yes' },
        evidenceByQuestion: { q_1: [file('p/1bad')], q_2: [file('p/2')], q_3: [file('p/3')] },
        trust: { ...bad('p/1bad'), ...clean('p/2'), ...clean('p/3') },
      }),
    ).toEqual({ flaggedQuestionCount: 1, noFileQuestionCount: 0, flagCounts: { negative: 1, untrusted_file: 1 } });
  });

  it('counts an unanswered required question and a blocked file left on a removed question', () => {
    expect(
      summary({
        answers: { q_2: 'Yes', q_3: 'Yes' },
        evidenceByQuestion: { q_2: [file('p/2')], q_3: [file('p/3')], q_gone: [file('p/gone')] },
        trust: { ...clean('p/2'), ...clean('p/3'), ...bad('p/gone') },
      }),
    ).toEqual({
      flaggedQuestionCount: 1,
      noFileQuestionCount: 0,
      flagCounts: { unanswered: 1, unlinked_untrusted_file: 1 },
    });
  });
});
