/**
 * "Review and submit" step of the vendor questionnaire: what is still open,
 * per category, and where a returning vendor should land.
 */
import { isAnswered, QUESTION_CATEGORIES } from './questionBank';

export type ReviewQuestion = {
  id: string;
  category: string;
  question: string;
  required: boolean;
};

export type ReviewCategorySummary = {
  category: string;
  total: number;
  answered: number;
  /** Required questions with no answer yet, in questionnaire order. */
  missing: ReviewQuestion[];
};

/** One row per category, in the order the categories first appear in `ordered`. */
export function portalReviewSummary(
  ordered: ReviewQuestion[],
  effectiveAnswers: Record<string, unknown>,
): ReviewCategorySummary[] {
  const rows = new Map<string, ReviewCategorySummary>();
  for (const q of ordered) {
    let row = rows.get(q.category);
    if (!row) {
      row = { category: q.category, total: 0, answered: 0, missing: [] };
      rows.set(q.category, row);
    }
    row.total += 1;
    if (isAnswered(effectiveAnswers[q.id])) row.answered += 1;
    else if (q.required) row.missing.push(q);
  }
  return Array.from(rows.values());
}

/** The first required question without an answer, or null when none is left. */
export function firstUnansweredRequired<Q extends ReviewQuestion>(
  ordered: Q[],
  effectiveAnswers: Record<string, unknown>,
): Q | null {
  return ordered.find((q) => q.required && !isAnswered(effectiveAnswers[q.id])) || null;
}

export function missingRequiredCount(summary: ReviewCategorySummary[]): number {
  return summary.reduce((n, row) => n + row.missing.length, 0);
}

/**
 * The order the vendor walks the questionnaire: category by category, then any
 * question whose category is not in the standard list.
 */
export function orderPortalQuestions<Q extends { category: string }>(questions: Q[]): Q[] {
  const known = QUESTION_CATEGORIES as readonly string[];
  return known
    .flatMap((cat) => questions.filter((q) => q.category === cat))
    .concat(questions.filter((q) => !known.includes(q.category)));
}
