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

export function answerKind(value: unknown): AnswerKind {
  if (!isAnswered(value)) return 'unanswered';
  if (typeof value !== 'string') return 'other';
  const v = value.trim().toLowerCase();
  if (v === 'yes') return 'yes';
  if (v === 'no') return 'no';
  if (v === 'partially' || v === 'partial') return 'partially';
  if (v === 'not applicable' || v === 'n/a' || v === 'na') return 'notApplicable';
  return v ? 'other' : 'unanswered';
}

const UNCATEGORISED = 'Other';

function withCategory<Q extends SummaryQuestion>(questions: Q[]): (Q & { category: string })[] {
  return questions.map((q) => ({ ...q, category: String(q.category || '').trim() || UNCATEGORISED }));
}

/** Questions in the order the vendor walked them. */
export function questionnaireOrder<Q extends SummaryQuestion>(questions: Q[]): (Q & { category: string })[] {
  return orderPortalQuestions(withCategory(questions));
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
    let row = rows.get(q.category);
    if (!row) {
      row = { category: q.category, total: 0, yes: 0, partially: 0, no: 0, notApplicable: 0, other: 0, unanswered: 0 };
      rows.set(q.category, row);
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
