/**
 * Reviewer's view of a questionnaire: answers counted per category, and the
 * order and numbering the vendor saw.
 */
import { isAnswered } from './questionBank';
import { orderPortalQuestions } from './portalReview';

export type SummaryQuestion = { id?: string; category?: string };

export type CategoryAnswerSummary = {
  category: string;
  total: number;
  yes: number;
  partially: number;
  no: number;
  notApplicable: number;
  /** Answered with something else: free text, a choice list, a date. */
  other: number;
  unanswered: number;
};

type AnswerKind = 'yes' | 'partially' | 'no' | 'notApplicable' | 'other' | 'unanswered';

/**
 * Exact option strings, as the questionnaire stores them and as the exception
 * rule reads them, so the No and Partially columns agree with the exception list.
 */
export function answerKind(value: unknown): AnswerKind {
  if (!isAnswered(value)) return 'unanswered';
  if (typeof value !== 'string') return 'other';
  if (!value.trim()) return 'unanswered';
  if (value === 'Yes') return 'yes';
  if (value === 'No') return 'no';
  if (value === 'Partially') return 'partially';
  if (value === 'Not Applicable') return 'notApplicable';
  return 'other';
}

/** Row label for questions with no category; exceptions use the same word. */
export const UNCATEGORISED = 'General';

const categoryOf = (q: SummaryQuestion): string => String(q.category || '').trim() || UNCATEGORISED;

/** Questions in the order the vendor walked them. The question objects are returned unchanged. */
export function questionnaireOrder<Q extends SummaryQuestion>(questions: Q[]): Q[] {
  return orderPortalQuestions(questions.map((q) => ({ q, category: categoryOf(q) }))).map((x) => x.q);
}

/** Question id to its number in the questionnaire, counted from 1. */
export function questionNumbers(questions: SummaryQuestion[]): Map<string, number> {
  const numbers = new Map<string, number>();
  questionnaireOrder(questions).forEach((q, i) => {
    if (q.id && !numbers.has(q.id)) numbers.set(q.id, i + 1);
  });
  return numbers;
}

/** One row per category, in questionnaire order. */
export function summariseAnswersByCategory(
  questions: SummaryQuestion[],
  answers: Record<string, unknown> | null | undefined,
): CategoryAnswerSummary[] {
  const rows = new Map<string, CategoryAnswerSummary>();
  for (const q of questionnaireOrder(questions)) {
    const category = categoryOf(q);
    let row = rows.get(category);
    if (!row) {
      row = { category, total: 0, yes: 0, partially: 0, no: 0, notApplicable: 0, other: 0, unanswered: 0 };
      rows.set(category, row);
    }
    row.total += 1;
    row[answerKind(q.id ? answers?.[q.id] : undefined)] += 1;
  }
  return Array.from(rows.values());
}

/** Sort items that carry a question id into questionnaire order; unknown ids keep their order at the end. */
export function inQuestionnaireOrder<T extends { id: string }>(items: T[], questions: SummaryQuestion[]): T[] {
  const numbers = questionNumbers(questions);
  return items
    .map((item, i) => ({ item, i, n: numbers.get(item.id) ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.n - b.n || a.i - b.i)
    .map((x) => x.item);
}
