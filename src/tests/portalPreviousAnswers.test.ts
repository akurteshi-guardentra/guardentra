import { describe, expect, it, vi } from 'vitest';
import {
  buildPreviousAnswerSuggestions,
  handlePreviousAnswers,
  MAX_SUGGESTED_COMMENT,
  PREVIOUS_ANSWERS_SCAN_LIMIT,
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

describe('answer reuse: only what the vendor really sent', () => {
  const snapshot = {
    answers: { q1: 'Yes', q2: 'The CISO' },
    comments: { q1: 'Sent note' },
    submittedAt: '2026-05-01T09:00:00.000Z',
  };

  it('uses the frozen submission, not a draft, after a correction reopen', () => {
    const reopened = earlier('old', {
      status: 'In Progress', portalOpen: true, completedAt: '2026-05-01T09:00:00.000Z',
      submittedSnapshot: snapshot,
      answers: { q1: 'No', q2: 'Nobody' },
      comments: { q1: 'Unsent draft note', q2: 'Unsent' },
    });
    const result = build(current(), [reopened]);
    expect(result.sourceSubmittedAt).toBe('2026-05-01T09:00:00.000Z');
    expect(result.suggestions.q1).toEqual({ answer: 'Yes', comment: 'Sent note' });
    expect(result.suggestions.q2).toEqual({ answer: 'The CISO' });
    expect(JSON.stringify(result)).not.toContain('Unsent');
  });

  it('dates and orders by when the vendor sent it, not when the reviewer decided', () => {
    const decidedLate = earlier('a', {
      completedAt: '2026-09-01T00:00:00.000Z', // overwritten by the decision
      submittedSnapshot: { ...snapshot, submittedAt: '2026-02-01T00:00:00.000Z', answers: { q1: 'No' } },
    });
    const sentLater = earlier('b', {
      completedAt: '2026-04-01T00:00:00.000Z',
      submittedSnapshot: { ...snapshot, submittedAt: '2026-04-01T00:00:00.000Z', answers: { q1: 'Partial' } },
    });
    const result = build(current(), [decidedLate, sentLater]);
    expect(result.sourceSubmittedAt).toBe('2026-04-01T00:00:00.000Z');
    expect(result.suggestions.q1.answer).toBe('Partial');
  });

  it('skips an archived record, so an older real submission is still offered', () => {
    const archived = earlier('new-empty', {
      status: 'Completed', completedAt: '2026-08-01T00:00:00.000Z', archivedAt: '2026-08-01T00:00:00.000Z',
      answers: {}, comments: {},
    });
    const real = earlier('old', { submittedSnapshot: snapshot });
    const result = build(current(), [archived, real]);
    expect(result.suggestions.q1.answer).toBe('Yes');
    expect(build(current(), [earlier('x', { archivedAt: '2026-08-01T00:00:00.000Z' })]).suggestions).toEqual({});
  });

  it('ignores a reopened record that has no frozen submission, and a snapshot with no date', () => {
    const reopenedOld = earlier('old', { status: 'In Progress', completedAt: '2026-05-01T09:00:00.000Z' });
    expect(build(current(), [reopenedOld]).suggestions).toEqual({});
    const undated = earlier('old', { submittedSnapshot: { answers: { q1: 'Yes' } } });
    expect(build(current(), [undated]).suggestions).toEqual({});
  });
});

describe('answer reuse: POST /api/portal/previous-answers', () => {
  function res() {
    const out = { code: 200, body: undefined as unknown, headers: {} as Record<string, string> };
    const r = {
      status(code: number) { out.code = code; return r; },
      json(body: unknown) { out.body = body; return out; },
      setHeader(name: string, value: string) { out.headers[name] = value; },
    };
    return { r, out };
  }
  function fakeDb(docs: Record<string, Record<string, unknown>>) {
    const reads = { doc: 0, query: [] as Array<[string, string]>, limit: 0 };
    const db = {
      collection: () => ({
        doc: (id: string) => ({
          get: async () => { reads.doc += 1; return { exists: id in docs, data: () => docs[id] }; },
        }),
        where: (f1: string, _o1: '==', v1: string) => ({
          where: (f2: string, _o2: '==', v2: string) => ({
            limit: (n: number) => ({
              get: async () => {
                reads.query.push([f1, v1], [f2, v2]);
                reads.limit = n;
                return {
                  docs: Object.entries(docs)
                    .filter(([, d]) => d[f1] === v1 && d[f2] === v2)
                    .map(([id, d]) => ({ id, data: () => d })),
                };
              },
            }),
          }),
        }),
      }),
    };
    return { db, reads };
  }
  const DOCS = {
    now: current().data,
    old: earlier('old').data,
    otherOrg: { ...earlier('x').data, organizationId: 'org2', answers: { q1: 'No' } },
    otherVendor: { ...earlier('y').data, vendorId: 'v2', answers: { q1: 'No' } },
  };
  function deps(over: Record<string, unknown> = {}, docs: Record<string, Record<string, unknown>> = DOCS) {
    const { db, reads } = fakeDb(docs);
    return {
      reads,
      deps: {
        verifyIdToken: vi.fn(async () => ({ uid: 'portal', portalAssessmentId: 'now' })),
        authorize: vi.fn(async (_d: unknown, id: string) => {
          if (id !== 'now') throw Object.assign(new Error('denied'), { status: 403 });
        }),
        db: () => db,
        enabled: () => true,
        ...over,
      },
    };
  }
  const req = (id: unknown = 'now', auth: string | null = 'Bearer t') =>
    ({ headers: { authorization: auth ?? undefined }, body: { assessmentId: id } });

  it('refuses a call with no token or a bad token before anything else', async () => {
    const a = deps(); const r1 = res();
    await handlePreviousAnswers(req('now', null), r1.r, a.deps);
    expect(r1.out.code).toBe(401);
    expect(a.deps.verifyIdToken).not.toHaveBeenCalled();
    const b = deps({ verifyIdToken: vi.fn(async () => { throw new Error('bad'); }) }); const r2 = res();
    await handlePreviousAnswers(req(), r2.r, b.deps);
    expect(r2.out.code).toBe(401);
    expect(b.reads.doc).toBe(0);
  });

  it('refuses a malformed id and a token that belongs to another assessment, without reading', async () => {
    for (const bad of ['', 'a/b', 'a.b', 'a b', 'x'.repeat(129)]) {
      const a = deps(); const r = res();
      await handlePreviousAnswers(req(bad), r.r, a.deps);
      expect(r.out.code).toBe(400);
      expect(a.deps.authorize).not.toHaveBeenCalled();
    }
    const a = deps(); const r = res();
    await handlePreviousAnswers(req('old'), r.r, a.deps);
    expect(r.out.code).toBe(403);
    expect(a.reads.doc).toBe(0);
    expect(a.reads.query).toEqual([]);
  });

  it('answers empty with no database read while the switch is off', async () => {
    const a = deps({ enabled: () => false }); const r = res();
    await handlePreviousAnswers(req(), r.r, a.deps);
    expect(r.out.code).toBe(200);
    expect(r.out.body).toEqual({ sourceSubmittedAt: null, suggestions: {} });
    expect(a.reads.doc).toBe(0);
    expect(r.out.headers['Cache-Control']).toBe('no-store');
  });

  it('does not run the search when the sender did not allow reuse or the portal is closed', async () => {
    for (const over of [{ allowAnswerReuse: false }, { allowAnswerReuse: 'true' }, { portalOpen: false }, { vendorId: '' }]) {
      const a = deps({}, { ...DOCS, now: { ...DOCS.now, ...over } }); const r = res();
      await handlePreviousAnswers(req(), r.r, a.deps);
      expect(r.out.body).toEqual({ sourceSubmittedAt: null, suggestions: {} });
      expect(a.reads.query).toEqual([]);
    }
  });

  it('searches by the stored organization and vendor and returns only that vendor\'s answers', async () => {
    const a = deps(); const r = res();
    await handlePreviousAnswers({ ...req(), body: { assessmentId: 'now', organizationId: 'org2', vendorId: 'v2' } } as never, r.r, a.deps);
    expect(a.reads.query).toEqual([['organizationId', 'org1'], ['vendorId', 'v1']]);
    expect(a.reads.limit).toBe(PREVIOUS_ANSWERS_SCAN_LIMIT);
    const body = r.out.body as { suggestions: Record<string, { answer: unknown }> };
    expect(body.suggestions.q1.answer).toBe('Yes');
    expect(r.out.headers['Cache-Control']).toBe('no-store');
  });

  it('answers 404 for a missing assessment and 503 when the database fails', async () => {
    const a = deps({}, {}); const r1 = res();
    await handlePreviousAnswers(req(), r1.r, a.deps);
    expect(r1.out.code).toBe(404);
    const b = deps({ db: () => { throw new Error('down'); } }); const r2 = res();
    await handlePreviousAnswers(req(), r2.r, b.deps);
    expect(r2.out.code).toBe(503);
  });
});
