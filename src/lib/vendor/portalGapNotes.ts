/**
 * Vendor questionnaire: an answer of "No" or "Partially" needs a short
 * explanation before the questionnaire can be submitted, because a bare "No"
 * gives the reviewer nothing to assess.
 *
 * This is a check in the vendor's browser only. The server accepts the same
 * submissions as before, so nothing already sent or stored changes.
 *
 * A questionnaire that was already in progress keeps its existing answers
 * submittable: the first time this browser opens it, the answers that already
 * lack an explanation are remembered as exempt.
 */

export type GapNoteQuestion = {
  id: string;
  category: string;
  question: string;
  type?: string;
};

type Answers = Record<string, unknown>;
type Comments = Record<string, string | undefined>;
type Files = Record<string, unknown>;

const GAP_ANSWERS = new Set(['No', 'Partially']);
const STORAGE_PREFIX = 'guardentra_portal_gap_exempt_';

/** True when this answer says a control is missing or only partly in place. */
export function answerNeedsExplanation(question: GapNoteQuestion, answer: unknown): boolean {
  if (question.type && question.type !== 'yesno') return false;
  return typeof answer === 'string' && GAP_ANSWERS.has(answer);
}

function hasExplanation(id: string, comments: Comments, files: Files): boolean {
  if ((comments[id] || '').trim()) return true;
  const attached = files[id];
  return Array.isArray(attached) && attached.length > 0;
}

/** "No" or "Partially" answers with neither a comment nor a file, in the order given. */
export function unexplainedGapAnswers<Q extends GapNoteQuestion>(
  ordered: Q[],
  answers: Answers,
  comments: Comments,
  files: Files = {},
): Q[] {
  return ordered.filter(
    (q) => answerNeedsExplanation(q, answers[q.id]) && !hasExplanation(q.id, comments, files),
  );
}

/** The ones that still block a submit: unexplained and not exempt. */
export function explanationsStillNeeded<Q extends GapNoteQuestion>(
  ordered: Q[],
  answers: Answers,
  comments: Comments,
  files: Files,
  exempt: ReadonlySet<string>,
): Q[] {
  return unexplainedGapAnswers(ordered, answers, comments, files).filter((q) => !exempt.has(q.id));
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * Question ids that were already answered "No" or "Partially" without an
 * explanation when this browser first opened the questionnaire. They stay
 * submittable as they are. If the browser cannot remember the list, every
 * such answer present now is exempt, so a vendor is never blocked by an
 * answer given before this check existed.
 */
export function exemptGapAnswers(
  assessmentId: string,
  questions: GapNoteQuestion[],
  answers: Answers,
  comments: Comments,
  files: Files,
  storage: StorageLike | null,
): Set<string> {
  const current = unexplainedGapAnswers(questions, answers, comments, files).map((q) => q.id);
  if (!storage) return new Set(current);
  const key = `${STORAGE_PREFIX}${assessmentId}`;
  try {
    const stored = storage.getItem(key);
    if (stored !== null) {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(stored);
      } catch {
        // Unreadable list: replaced below.
      }
      if (Array.isArray(parsed)) return new Set(parsed.filter((id): id is string => typeof id === 'string'));
    }
    storage.setItem(key, JSON.stringify(current));
  } catch {
    // Private mode or a full store: fall through to the lenient answer.
  }
  return new Set(current);
}

export function browserStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}
