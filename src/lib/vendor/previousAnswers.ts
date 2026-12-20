/**
 * Vendor answer reuse, portal side. The server decides what may be suggested
 * (server/lib/portalPreviousAnswers.ts); this file only checks the shape of what
 * came back and decides what to show for one question. Nothing here fills in an
 * answer by itself: the vendor presses a button per question.
 */
import type { PortalQuestion } from './questionBank';

export interface PreviousAnswerSuggestion {
  answer: string | string[];
  comment?: string;
}

export interface PreviousAnswers {
  sourceSubmittedAt: string | null;
  suggestions: Record<string, PreviousAnswerSuggestion>;
}

export const NO_PREVIOUS_ANSWERS: PreviousAnswers = { sourceSubmittedAt: null, suggestions: {} };

const MAX_COMMENT = 2000;

/** Accepts only the documented shape; anything else becomes "no suggestions". */
export function parsePreviousAnswers(body: unknown): PreviousAnswers {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return NO_PREVIOUS_ANSWERS;
  const raw = (body as { suggestions?: unknown }).suggestions;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return NO_PREVIOUS_ANSWERS;
  const suggestions: Record<string, PreviousAnswerSuggestion> = {};
  for (const [questionId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const { answer, comment } = value as { answer?: unknown; comment?: unknown };
    const okAnswer =
      (typeof answer === 'string' && answer.length > 0) ||
      (Array.isArray(answer) && answer.length > 0 && answer.every((item) => typeof item === 'string'));
    if (!okAnswer) continue;
    suggestions[questionId] = {
      answer: answer as string | string[],
      ...(typeof comment === 'string' && comment.trim() ? { comment: comment.slice(0, MAX_COMMENT) } : {}),
    };
  }
  const at = (body as { sourceSubmittedAt?: unknown }).sourceSubmittedAt;
  return {
    sourceSubmittedAt: typeof at === 'string' && Number.isFinite(Date.parse(at)) ? at : null,
    suggestions,
  };
}

function sameAnswer(a: unknown, b: string | string[]): boolean {
  if (Array.isArray(b)) {
    if (!Array.isArray(a) || a.length !== b.length) return false;
    const left = [...a].map(String).sort();
    const right = [...b].sort();
    return left.every((item, index) => item === right[index]);
  }
  return a === b;
}

/**
 * The suggestion to show for this question, or null. Shown only when the earlier
 * answer is still one of the question's options and differs from what is selected
 * now (so the box goes away once it is used).
 */
export function suggestionForQuestion(
  question: Pick<PortalQuestion, 'id' | 'options' | 'type'> | undefined,
  currentAnswer: unknown,
  previous: PreviousAnswers,
): PreviousAnswerSuggestion | null {
  if (!question) return null;
  const suggestion = previous.suggestions[question.id];
  if (!suggestion) return null;
  const isMulti = question.type === 'multiple_choice';
  if (isMulti !== Array.isArray(suggestion.answer)) return null;
  const values = Array.isArray(suggestion.answer) ? suggestion.answer : [suggestion.answer];
  if (!values.every((value) => question.options.includes(value))) return null;
  if (sameAnswer(currentAnswer, suggestion.answer)) return null;
  return suggestion;
}

/** "12 March 2026", or an empty string when the time is unknown. */
export function previousAnswersDateLabel(iso: string | null, locale = 'en-US'): string {
  if (!iso) return '';
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '';
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(time),
  );
}

/** One request per portal visit. Any failure means "no suggestions", never an error for the vendor. */
export async function fetchPreviousAnswers(
  assessmentId: string,
  getHeaders: (extra?: Record<string, string>) => Promise<Record<string, string>>,
  fetchImpl: typeof fetch = fetch,
): Promise<PreviousAnswers> {
  try {
    const res = await fetchImpl('/api/portal/previous-answers', {
      method: 'POST',
      headers: await getHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ assessmentId }),
    });
    if (!res.ok) return NO_PREVIOUS_ANSWERS;
    return parsePreviousAnswers(await res.json());
  } catch {
    return NO_PREVIOUS_ANSWERS;
  }
}
