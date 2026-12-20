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

interface Submission {
  at: string;
  answers: Data;
  comments: Data;
}

/**
 * What the vendor actually sent, or null when this record is not a source.
 *
 * - The frozen `submittedSnapshot` is used whenever it exists: after a correction
 *   reopen the live `answers` are an unsent draft, and `completedAt` is later
 *   overwritten by the reviewer's decision time.
 * - A record without a snapshot (older data) counts only while its status says it
 *   was sent and not reopened, and then its live fields are what was sent.
 *   Known limit: its date is `completedAt`, which for a decided record is the
 *   decision time, so the date shown and the ordering can be later than the send.
 * - A record the organization archived is never a source.
 */
function submission(data: Data): Submission | null {
  if (data.archivedAt) return null;
  const snapshot = object(data.submittedSnapshot);
  if (Object.keys(snapshot).length > 0) {
    const at = isoTime(snapshot.submittedAt);
    if (!at) return null;
    return { at, answers: object(snapshot.answers), comments: object(snapshot.comments) };
  }
  if (data.status !== 'Completed' && data.status !== 'Under Review') return null;
  const at = isoTime(data.completedAt) || isoTime(data.updatedAt);
  if (!at) return null;
  return { at, answers: object(data.answers), comments: object(data.comments) };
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
    .map(({ data }) => ({ data, sent: submission(data) }))
    .filter((s): s is { data: Data; sent: Submission } => s.sent !== null)
    .sort((a, b) => (a.sent.at < b.sent.at ? 1 : a.sent.at > b.sent.at ? -1 : 0));
  const source = sources[0];
  if (!source) return EMPTY;

  const earlierByKey = new Map<string, Question>();
  for (const q of readQuestions(source.data)) {
    if (!earlierByKey.has(q.key)) earlierByKey.set(q.key, q);
  }
  const earlierAnswers = source.sent.answers;
  const earlierComments = source.sent.comments;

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
  return { sourceSubmittedAt: source.sent.at, suggestions };
}

/**
 * At most this many of the vendor's assessments for the organization are looked at.
 * Known limit: the search has no order (an ordered one needs a new index), so past
 * this many assessments for one vendor the latest submission can be missed.
 */
export const PREVIOUS_ANSWERS_SCAN_LIMIT = 50;

interface Snap { exists: boolean; data(): Data | undefined }
interface PreviousAnswersDb {
  collection(name: string): {
    doc(id: string): { get(): Promise<Snap> };
    where(field: string, op: '==', value: string): {
      where(field: string, op: '==', value: string): {
        limit(n: number): { get(): Promise<{ docs: Array<{ id: string; data(): Data | undefined }> }> };
      };
    };
  };
}

export interface PreviousAnswersHandlerDeps {
  /** Resolves to the decoded token or rejects. */
  verifyIdToken(token: string): Promise<unknown>;
  /** Rejects (optionally with a numeric `status`) unless the token is the portal session of this assessment. */
  authorize(decoded: unknown, assessmentId: string): Promise<unknown>;
  db(): PreviousAnswersDb;
  enabled(): boolean;
}

interface Req { headers: { authorization?: string }; body?: { assessmentId?: unknown } }
interface Res {
  status(code: number): Res;
  json(body: unknown): unknown;
  setHeader(name: string, value: string): unknown;
}

/** POST /api/portal/previous-answers. Read-only; never writes to any assessment. */
export async function handlePreviousAnswers(req: Req, res: Res, deps: PreviousAnswersHandlerDeps): Promise<unknown> {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  let decoded: unknown;
  try {
    decoded = await deps.verifyIdToken(token);
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  const assessmentId = String(req.body?.assessmentId || '').trim();
  if (!assessmentId || assessmentId.length > 128 || /[/.\s]/.test(assessmentId)) {
    return res.status(400).json({ error: 'A valid assessmentId is required.' });
  }
  try {
    await deps.authorize(decoded, assessmentId);
  } catch (err) {
    const status = Number((err as { status?: unknown })?.status);
    return res.status(status >= 400 && status < 500 ? status : 403).json({ error: 'Portal assessment access denied.' });
  }
  res.setHeader('Cache-Control', 'no-store');
  // Switch off: no database read at all.
  if (!deps.enabled()) return res.json(EMPTY);
  try {
    const db = deps.db();
    const snap = await db.collection('assessments').doc(assessmentId).get();
    if (!snap.exists) return res.status(404).json({ error: 'This assessment link is not available.' });
    const data = snap.data() || {};
    // Cheap exits before the second read; the builder re-checks all of them.
    if (data.allowAnswerReuse !== true || data.portalOpen !== true ||
      typeof data.organizationId !== 'string' || !data.organizationId ||
      typeof data.vendorId !== 'string' || !data.vendorId) {
      return res.json(EMPTY);
    }
    // Organization and vendor come from the stored assessment, never from the request.
    const earlier = await db.collection('assessments')
      .where('organizationId', '==', data.organizationId)
      .where('vendorId', '==', data.vendorId)
      .limit(PREVIOUS_ANSWERS_SCAN_LIMIT)
      .get();
    return res.json(buildPreviousAnswerSuggestions({
      current: { id: assessmentId, data },
      earlier: earlier.docs.map((doc) => ({ id: doc.id, data: doc.data() || {} })),
      enabled: true,
    }));
  } catch {
    return res.status(503).json({ error: 'Previous answers are temporarily unavailable.' });
  }
}
