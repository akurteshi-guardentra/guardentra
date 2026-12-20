import { describe, expect, it } from 'vitest';
import {
  buildPreviousAnswerSuggestions,
  MAX_SUGGESTED_COMMENT,
  vendorAnswerReuseEnabled,
} from '../../server/lib/portalPreviousAnswers';

const q = (id: string, controlKey: string, question: string, type = 'yesno', options?: string[]) =>
  ({ id, controlKey, question, type, ...(options ? { options } : {}) });

const QUESTIONS = [
  q('q1', 'policy', 'Do you maintain a security policy?', 'choice', ['Yes', 'No', 'Partial']),
  q('q2', 'owner', 'Is there a security owner?', 'text'),
  q('q3', 'mfa', 'Is MFA enforced?', 'multi', ['Staff', 'Admins']),
];

function current(over: Record<string, unknown> = {}) {
  return {
    id: 'now',
    data: {
      organizationId: 'org1', vendorId: 'v1', portalOpen: true, allowAnswerReuse: true,
      status: 'Sent', questions: QUESTIONS, ...over,
    },
  };
}
function earlier(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    data: {
      organizationId: 'org1', vendorId: 'v1', status: 'Completed', completedAt: '2026-06-01T10:00:00.000Z',
      questions: QUESTIONS,
      answers: { q1: 'Yes', q2: 'The CISO', q3: ['Staff', 'Admins'] },
      comments: { q1: 'Reviewed yearly' },
      ...over,
    },
  };
}
const build = (c = current(), e = [earlier('old')], enabled = true) =>
  buildPreviousAnswerSuggestions({ current: c, earlier: e, enabled });

describe('vendor answer reuse: previous answer suggestions', () => {
  it('offers the vendor its own earlier answers and comments for the same questions', () => {
    expect(build()).toEqual({
      sourceSubmittedAt: '2026-06-01T10:00:00.000Z',
      suggestions: {
        q1: { answer: 'Yes', comment: 'Reviewed yearly' },
        q2: { answer: 'The CISO' },
        q3: { answer: ['Staff', 'Admins'] },
      },
    });
  });

  it('offers nothing when the server switch is off', () => {
    expect(build(current(), [earlier('old')], false).suggestions).toEqual({});
  });

  it('offers nothing unless the requesting organization opted in for this assessment', () => {
    expect(build(current({ allowAnswerReuse: undefined })).suggestions).toEqual({});
    expect(build(current({ allowAnswerReuse: 'true' })).suggestions).toEqual({});
    expect(build(current({ allowAnswerReuse: false })).suggestions).toEqual({});
  });

  it('offers nothing once the assessment is no longer open for the vendor', () => {
    expect(build(current({ portalOpen: false })).suggestions).toEqual({});
  });

  it('never uses another organization, another vendor, or the open assessment itself', () => {
    expect(build(current(), [earlier('old', { organizationId: 'org2' })]).suggestions).toEqual({});
    expect(build(current(), [earlier('old', { vendorId: 'v2' })]).suggestions).toEqual({});
    expect(build(current(), [earlier('now')]).suggestions).toEqual({});
    expect(build(current({ organizationId: '' })).suggestions).toEqual({});
    expect(build(current({ vendorId: undefined })).suggestions).toEqual({});
  });

  it('never uses a questionnaire the vendor did not submit', () => {
    expect(build(current(), [earlier('old', { status: 'Sent', completedAt: undefined })]).suggestions).toEqual({});
    expect(build(current(), [earlier('old', { status: 'In Progress', completedAt: null })]).suggestions).toEqual({});
  });

  it('uses the most recently submitted questionnaire only', () => {
    const result = build(current(), [
      earlier('older', { completedAt: '2025-01-01T00:00:00.000Z', answers: { q1: 'No' } }),
      earlier('newer', { completedAt: '2026-09-01T00:00:00.000Z', answers: { q1: 'Partial' } }),
    ]);
    expect(result.sourceSubmittedAt).toBe('2026-09-01T00:00:00.000Z');
    expect(result.suggestions).toEqual({ q1: { answer: 'Partial', comment: 'Reviewed yearly' } });
  });

  it('skips a question whose wording or answer type changed', () => {
    const changed = [
      q('q1', 'policy', 'Do you maintain a WRITTEN security policy?', 'choice', ['Yes', 'No', 'Partial']),
      q('q2', 'owner', 'Is there a security owner?', 'yesno'),
      QUESTIONS[2],
    ];
    expect(Object.keys(build(current({ questions: changed })).suggestions)).toEqual(['q3']);
  });

  it('skips an old answer that is no longer one of the options', () => {
    const narrowed = [q('q1', 'policy', 'Do you maintain a security policy?', 'choice', ['Yes', 'No']), QUESTIONS[2]];
    const result = build(current({ questions: narrowed }), [earlier('old', { answers: { q1: 'Partial', q3: ['Staff', 'Contractors'] } })]);
    expect(result.suggestions).toEqual({});
  });

  it('matches by control key when the question id changed, and ignores spacing and case in wording', () => {
    const renumbered = [q('new-9', 'policy', '  do you maintain a  Security policy? ', 'choice', ['Yes', 'No', 'Partial'])];
    expect(build(current({ questions: renumbered })).suggestions).toEqual({ 'new-9': { answer: 'Yes', comment: 'Reviewed yearly' } });
  });

  it('carries only answers and comments: no files, proposals, attestations or reviewer fields', () => {
    const result = build(current(), [earlier('old', {
      evidenceByQuestion: { q1: [{ storagePath: 'orgs/org1/secret.pdf', fileName: 'secret.pdf' }] },
      answerProposals: { q1: { proposedAnswer: 'x' } },
      attestations: { attestedByName: 'Jane Doe' },
      reviewerNotes: 'internal', riskScore: 80, decisionOutcome: 'rejected',
    })]);
    const text = JSON.stringify(result);
    for (const word of ['secret.pdf', 'storagePath', 'proposedAnswer', 'Jane Doe', 'internal', 'riskScore', 'rejected']) {
      expect(text).not.toContain(word);
    }
    for (const s of Object.values(result.suggestions)) {
      expect(Object.keys(s).every((k) => k === 'answer' || k === 'comment')).toBe(true);
    }
  });

  it('ignores empty, oversized and wrongly typed old answers, and caps comments', () => {
    const result = build(current(), [earlier('old', {
      answers: { q1: '   ', q2: 'x'.repeat(5001), q3: [1, 2] },
    })]);
    expect(result.suggestions).toEqual({});
    const long = build(current(), [earlier('old', { comments: { q1: 'c'.repeat(MAX_SUGGESTED_COMMENT + 50) } })]);
    expect(long.suggestions.q1.comment).toHaveLength(MAX_SUGGESTED_COMMENT);
  });

  it('copes with malformed records without throwing', () => {
    expect(build(current({ questions: 'nope' })).suggestions).toEqual({});
    expect(build(current(), [earlier('old', { questions: null, answers: 'x' })]).suggestions).toEqual({});
    expect(build(current(), [earlier('old', { completedAt: 'not a date', updatedAt: undefined })]).suggestions).toEqual({});
  });

  it('reads a Firestore timestamp for the submitted time', () => {
    const ts = { toDate: () => new Date('2026-03-03T03:03:03.000Z') };
    expect(build(current(), [earlier('old', { completedAt: ts })]).sourceSubmittedAt).toBe('2026-03-03T03:03:03.000Z');
  });

  it('server switch is on only for "true"', () => {
    expect(vendorAnswerReuseEnabled({})).toBe(false);
    expect(vendorAnswerReuseEnabled({ VENDOR_ANSWER_REUSE_ENABLED: 'yes' })).toBe(false);
    expect(vendorAnswerReuseEnabled({ VENDOR_ANSWER_REUSE_ENABLED: 'True' })).toBe(true);
  });
});
