import { describe, expect, it, vi } from 'vitest';
import {
  NO_PREVIOUS_ANSWERS,
  fetchPreviousAnswers,
  parsePreviousAnswers,
  previousAnswersDateLabel,
  suggestionForQuestion,
} from '../lib/vendor/previousAnswers';
import { buildCreateAssessmentFields } from '../lib/vendor/assessmentLifecycle';
import { FEATURES } from '../lib/featureFlags';

const yesno = { id: 'q1', type: 'yesno' as const, options: ['Yes', 'No', 'Partially', 'Not Applicable'] };
const multi = { id: 'q2', type: 'multiple_choice' as const, options: ['Staff', 'Admins', 'Contractors'] };

describe('answer reuse: portal side', () => {
  it('is off by default', () => {
    expect(FEATURES.vendorAnswerReuse).toBe(false);
  });

  it('parses only the documented shape', () => {
    expect(parsePreviousAnswers(null)).toEqual(NO_PREVIOUS_ANSWERS);
    expect(parsePreviousAnswers([])).toEqual(NO_PREVIOUS_ANSWERS);
    expect(parsePreviousAnswers({ suggestions: 'x' })).toEqual(NO_PREVIOUS_ANSWERS);
    const parsed = parsePreviousAnswers({
      sourceSubmittedAt: '2026-06-01T10:00:00.000Z',
      suggestions: {
        q1: { answer: 'Yes', comment: 'Reviewed yearly', evidence: ['file'] },
        q2: { answer: ['Staff', 'Admins'] },
        bad1: { answer: 5 },
        bad2: { answer: [] },
        bad3: { answer: ['a', 1] },
        bad4: 'Yes',
        q5: { answer: 'No', comment: '   ' },
      },
    });
    expect(parsed.sourceSubmittedAt).toBe('2026-06-01T10:00:00.000Z');
    expect(parsed.suggestions).toEqual({
      q1: { answer: 'Yes', comment: 'Reviewed yearly' },
      q2: { answer: ['Staff', 'Admins'] },
      q5: { answer: 'No' },
    });
  });

  it('drops an unreadable date and cuts a long note', () => {
    const parsed = parsePreviousAnswers({
      sourceSubmittedAt: 'yesterday',
      suggestions: { q1: { answer: 'Yes', comment: 'x'.repeat(5000) } },
    });
    expect(parsed.sourceSubmittedAt).toBeNull();
    expect(parsed.suggestions.q1.comment).toHaveLength(2000);
  });

  it('offers a suggestion only when it is a valid option and not already selected', () => {
    const previous = parsePreviousAnswers({
      suggestions: { q1: { answer: 'Yes' }, q2: { answer: ['Staff', 'Admins'] } },
    });
    expect(suggestionForQuestion(yesno, undefined, previous)).toEqual({ answer: 'Yes' });
    expect(suggestionForQuestion(yesno, 'No', previous)).toEqual({ answer: 'Yes' });
    expect(suggestionForQuestion(yesno, 'Yes', previous)).toBeNull();
    expect(suggestionForQuestion(multi, ['Admins', 'Staff'], previous)).toBeNull();
    expect(suggestionForQuestion(multi, ['Staff'], previous)).toEqual({ answer: ['Staff', 'Admins'] });
    expect(suggestionForQuestion(undefined, undefined, previous)).toBeNull();
    expect(suggestionForQuestion({ ...yesno, id: 'other' }, undefined, previous)).toBeNull();
  });

  it('never offers an answer that is not one of the options, or of the wrong kind', () => {
    const previous = parsePreviousAnswers({
      suggestions: { q1: { answer: 'Maybe' }, q2: { answer: 'Staff' }, q3: { answer: ['Yes'] } },
    });
    expect(suggestionForQuestion(yesno, undefined, previous)).toBeNull();
    expect(suggestionForQuestion(multi, undefined, previous)).toBeNull();
    expect(suggestionForQuestion({ ...yesno, id: 'q3' }, undefined, previous)).toBeNull();
  });

  it('formats the date and tolerates none', () => {
    expect(previousAnswersDateLabel('2026-03-12T23:30:00.000Z')).toBe('March 12, 2026');
    expect(previousAnswersDateLabel(null)).toBe('');
    expect(previousAnswersDateLabel('nope')).toBe('');
  });

  it('asks once with the portal headers and treats every failure as no suggestions', async () => {
    const headers = vi.fn(async (extra: Record<string, string> = {}) => ({ ...extra, Authorization: 'Bearer t' }));
    const ok = vi.fn(async () => new Response(JSON.stringify({ suggestions: { q1: { answer: 'Yes' } } }), { status: 200 }));
    const result = await fetchPreviousAnswers('a1', headers, ok as unknown as typeof fetch);
    expect(result.suggestions).toEqual({ q1: { answer: 'Yes' } });
    const [url, init] = ok.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/portal/previous-answers');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ assessmentId: 'a1' });
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer t');

    const denied = vi.fn(async () => new Response('{}', { status: 403 }));
    expect(await fetchPreviousAnswers('a1', headers, denied as unknown as typeof fetch)).toEqual(NO_PREVIOUS_ANSWERS);
    const broken = vi.fn(async () => { throw new Error('offline'); });
    expect(await fetchPreviousAnswers('a1', headers, broken as unknown as typeof fetch)).toEqual(NO_PREVIOUS_ANSWERS);
    const noSession = vi.fn(async () => { throw new Error('no session'); });
    expect(await fetchPreviousAnswers('a1', noSession, ok as unknown as typeof fetch)).toEqual(NO_PREVIOUS_ANSWERS);
  });
});

describe('answer reuse: the sender opts in per assessment', () => {
  const base = {
    vendorId: 'v1', vendorName: 'Vendor', organizationId: 'org1', frameworks: ['soc2' as const],
    questions: [], dueAt: '2026-11-01T00:00:00.000Z',
  };
  it('writes the field only when it is exactly true', () => {
    expect('allowAnswerReuse' in buildCreateAssessmentFields(base)).toBe(false);
    expect('allowAnswerReuse' in buildCreateAssessmentFields({ ...base, allowAnswerReuse: false })).toBe(false);
    expect('allowAnswerReuse' in buildCreateAssessmentFields({ ...base, allowAnswerReuse: 'true' as unknown as boolean })).toBe(false);
    expect(buildCreateAssessmentFields({ ...base, allowAnswerReuse: true }).allowAnswerReuse).toBe(true);
  });
});
