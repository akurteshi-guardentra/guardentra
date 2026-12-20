/**
 * Vendor answer reuse, slice 1 (strategy review bet 10).
 *
 * A vendor who already answered a questionnaire for THIS requesting
 * organization can be offered its own earlier answers to the same questions,
 * instead of typing them again. Scope and safety rules:
 *
 * - Same requesting organization and same vendor record only. Nothing ever
 *   crosses from one requesting organization to another.
 * - Off unless the server switch is on AND the requesting organization opted in
 *   for this assessment (`allowAnswerReuse === true`) AND the assessment is
 *   still open for the vendor.
 * - Only answers and the vendor's own comments. Never files, file references,
 *   AI proposals, attestations or any reviewer field.
 * - Only where the question is really the same: same control key (or id), same
 *   wording, same answer type, and the old answer is still a valid option.
 * - Suggestions only. Nothing is written to the open assessment here; the
 *   vendor decides per question and attests the submission as before.
 */

type Data = Record<string, unknown>;

export interface PreviousAnswerSuggestion {
  answer: string | string[];
  comment?: string;
}

export interface PreviousAnswersResult {
  /** ISO time the earlier questionnaire was submitted, for "from your answers of …". */
  sourceSubmittedAt: string | null;
  suggestions: Record<string, PreviousAnswerSuggestion>;
}

export const MAX_SUGGESTED_COMMENT = 2000;
const MAX_ANSWER_TEXT = 5000;

const object = (value: unknown): Data =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Data) : {};

/** Server switch. Off unless "true" (case and surrounding spaces ignored). */
export function vendorAnswerReuseEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env.VENDOR_ANSWER_REUSE_ENABLED || '').trim().toLowerCase() === 'true';
}

function isoTime(value: unknown): string | null {
  if (typeof value === 'string') {
    const t = Date.parse(value);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  }
  if (value && typeof (value as { toDate?: unknown }).toDate === 'function') {
    const date = (value as { toDate(): Date }).toDate();
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  return null;
}

/** The vendor finished and sent it: only those are a source. */
function submittedAt(data: Data): string | null {
  const done = data.status === 'Completed' || data.status === 'Under Review' || Boolean(data.completedAt);
  if (!done) return null;
  return isoTime(data.completedAt) || isoTime(data.updatedAt);
}

const norm = (value: unknown): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().toLowerCase() : '';

interface Question {
  id: string;
  key: string;
  wording: string;
  type: string;
  options: string[] | null;
}

function readQuestions(data: Data): Question[] {
  if (!Array.isArray(data.questions)) return [];
  const out: Question[] = [];
  for (const raw of data.questions) {
    const q = object(raw);
    const id = typeof q.id === 'string' ? q.id : '';
    const wording = norm(q.question) || norm(q.text);
    if (!id || !wording) continue;
    out.push({
      id,
      key: typeof q.controlKey === 'string' && q.controlKey ? `key:${q.controlKey}` : `id:${id}`,
      wording,
      type: typeof q.type === 'string' ? q.type : '',
      options: Array.isArray(q.options) && q.options.every((o) => typeof o === 'string') ? (q.options as string[]) : null,
    });
  }
  return out;
}

function usableAnswer(value: unknown, options: string[] | null): string | string[] | null {
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text || text.length > MAX_ANSWER_TEXT) return null;
    if (options && !options.includes(value)) return null;
    return value;
  }
  if (Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === 'string' && v.length <= MAX_ANSWER_TEXT)) {
    if (options && !(value as string[]).every((v) => options.includes(v))) return null;
    return value as string[];
  }
  return null;
}

export interface PreviousAnswersInput {
  current: { id: string; data: Data };
  /** Candidate earlier assessments. Each is re-checked here; the query is not trusted. */
  earlier: Array<{ id: string; data: Data }>;
  enabled: boolean;
}

const EMPTY: PreviousAnswersResult = { sourceSubmittedAt: null, suggestions: {} };

export function buildPreviousAnswerSuggestions(input: PreviousAnswersInput): PreviousAnswersResult {
  const current = input.current.data;
  if (!input.enabled) return EMPTY;
  if (current.allowAnswerReuse !== true) return EMPTY;
  if (current.portalOpen !== true) return EMPTY;
  const orgId = typeof current.organizationId === 'string' ? current.organizationId : '';
  const vendorId = typeof current.vendorId === 'string' ? current.vendorId : '';
  if (!orgId || !vendorId) return EMPTY;

  const sources = input.earlier
    .filter(({ id, data }) =>
      id !== input.current.id &&
      data.organizationId === orgId &&
      data.vendorId === vendorId)
    .map(({ data }) => ({ data, at: submittedAt(data) }))
    .filter((s): s is { data: Data; at: string } => s.at !== null)
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const source = sources[0];
  if (!source) return EMPTY;

  const earlierByKey = new Map<string, Question>();
  for (const q of readQuestions(source.data)) {
    if (!earlierByKey.has(q.key)) earlierByKey.set(q.key, q);
  }
  const earlierAnswers = object(source.data.answers);
  const earlierComments = object(source.data.comments);

  const suggestions: Record<string, PreviousAnswerSuggestion> = {};
  for (const q of readQuestions(current)) {
    const before = earlierByKey.get(q.key);
    if (!before || before.wording !== q.wording || before.type !== q.type) continue;
    const answer = usableAnswer(earlierAnswers[before.id], q.options);
    if (answer === null) continue;
    const suggestion: PreviousAnswerSuggestion = { answer };
    const comment = earlierComments[before.id];
    if (typeof comment === 'string' && comment.trim()) {
      suggestion.comment = comment.slice(0, MAX_SUGGESTED_COMMENT);
    }
    suggestions[q.id] = suggestion;
  }
  if (Object.keys(suggestions).length === 0) return EMPTY;
  return { sourceSubmittedAt: source.at, suggestions };
}
