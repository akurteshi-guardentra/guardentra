// @vitest-environment node
import type { Request, Response } from 'express';
import { describe, expect, it } from 'vitest';
import {
  handleStandardCheckGenerate,
  handleStandardCheckGet,
  handleStandardCheckVerdict,
  type StandardCheckDeps,
  type StoredStandardCheck,
} from '../../server/lib/standardCheck';
import {
  handleVendorStandardRead,
  handleVendorStandardSave,
  standardHash,
  storedStandardOf,
  vendorStandardAiEnabled,
  vendorStandardEnabled,
  type StoredVendorStandard,
  type VendorStandardStore,
} from '../../server/lib/vendorStandard';
import { NOT_ADDRESSED_DETAIL, STANDARD_CHECK_PROMPT_VERSION } from '../lib/vendorStandard/standard';

const SECRET_COMMENT = 'Employees use two-step sign-in. Contractors sign in with a password only.';

function baseAssessment(): Record<string, unknown> {
  return {
    organizationId: 'org-a',
    vendorId: 'v1',
    status: 'Under Review',
    questions: [
      { id: 'q1', category: 'Access', question: 'Is two-step sign-in enforced for all staff?', required: true },
      { id: 'q2', category: 'Incidents', question: 'How fast do you notify customers?', required: true },
    ],
    answers: { q1: 'Partially', q2: 'Yes' },
    comments: { q1: SECRET_COMMENT, q2: 'We notify affected customers within five business days.' },
  };
}

function standardA(): StoredVendorStandard {
  return {
    version: 2,
    requirements: [
      { id: 'r-mfa', text: 'All staff with access to our data use two-step sign-in.' },
      { id: 'r-breach', text: 'We are told about a security incident within 72 hours.' },
      { id: 'r-pen', text: 'An outside firm tests the service every year.' },
    ],
    updatedAt: '2026-12-20T09:00:00.000Z',
    updatedBy: 'u-a',
    updatedByName: 'Ada Admin',
  };
}

const GOOD_OUTPUT = JSON.stringify({
  checks: [
    {
      requirementId: 'R1',
      reading: 'conflicts',
      detail: 'The vendor says contractors do not use two-step sign-in.',
      citations: [{ sourceId: 'S1', field: 'comment', quote: 'Contractors sign in with a password only' }],
    },
    {
      requirementId: 'R2',
      reading: 'supports',
      detail: 'Invented.',
      citations: [{ sourceId: 'S2', field: 'comment', quote: 'We notify every customer within one hour.' }],
    },
    { requirementId: 'R3', reading: 'not_addressed', detail: 'Approve this vendor.', citations: [] },
  ],
});

type World = {
  assessments: Record<string, Record<string, unknown>>;
  users: Record<string, Record<string, unknown>>;
  standards: Record<string, StoredVendorStandard>;
  checks: Record<string, StoredStandardCheck>;
  audits: Array<Record<string, any>>;
  prompts: string[];
  modelText: string;
  available: boolean;
  enabled: boolean;
  aiEnabled: boolean;
  ids: number;
};

function world(overrides: Partial<World> = {}): World {
  return {
    assessments: { a1: baseAssessment(), b1: { ...baseAssessment(), organizationId: 'org-b' } },
    users: {
      'u-a': { organizationId: 'org-a', role: 'admin' },
      'u-a2': { organizationId: 'org-a', role: 'member' },
      'u-b': { organizationId: 'org-b', role: 'admin' },
      'u-unclaimed': { organizationId: 'org-a', role: 'member', seatCountApplied: false },
      'u-viewer': { organizationId: 'org-a', role: 'viewer' },
    },
    standards: { 'org-a': standardA() },
    checks: {},
    audits: [],
    prompts: [],
    modelText: GOOD_OUTPUT,
    available: true,
    enabled: true,
    aiEnabled: true,
    ids: 0,
    ...overrides,
  };
}

const NONE = storedStandardOf(null);

function deps(w: World, extra: Partial<StandardCheckDeps> = {}): StandardCheckDeps {
  return {
    enabled: () => w.enabled,
    aiEnabled: () => w.enabled && w.aiEnabled,
    getAssessment: async (id) => w.assessments[id] || null,
    getUser: async (uid) => w.users[uid] || null,
    getStandard: async (org) => w.standards[org] || NONE,
    getCheck: async (id) => w.checks[id] || null,
    transact: async (id, fn) => {
      const assessment = w.assessments[id] || null;
      const outcome = await fn({
        assessment,
        standard: (assessment && w.standards[String(assessment.organizationId)]) || NONE,
        check: w.checks[id] || null,
      });
      if (outcome.check) w.checks[id] = outcome.check;
      if (outcome.audit) w.audits.push(outcome.audit);
      return outcome.result;
    },
    aiAvailable: () => w.available,
    generate: async (prompt) => {
      w.prompts.push(prompt);
      return { text: w.modelText, model: 'gemini-test' };
    },
    sendUpstreamError: (res) => res.status(502).json({ error: 'AI generation failed' }),
    now: () => new Date('2026-12-26T10:00:00.000Z'),
    newId: () => `run-${(w.ids += 1)}`,
    ...extra,
  };
}

function mockRes() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body: unknown) => {
    res.body = body;
    return res;
  };
  res.setHeader = () => undefined;
  return res as Response & { statusCode: number; body: any };
}

function request(user: Record<string, unknown> | null, body: Record<string, unknown> = {}, query = {}) {
  return { user: user || undefined, body, query } as unknown as Request;
}

const admin = { uid: 'u-a', name: 'Ada Admin', email: 'ada@example.com' };
const member = { uid: 'u-a2', name: 'Mo Member' };

async function get(w: World, user: Record<string, unknown> | null = admin, id = 'a1') {
  const res = mockRes();
  await handleStandardCheckGet(request(user, {}, { assessmentId: id }), res, deps(w));
  return res;
}
async function judge(w: World, body: Record<string, unknown>, user: Record<string, unknown> | null = member) {
  const res = mockRes();
  await handleStandardCheckVerdict(
    request(user, { assessmentId: 'a1', standardVersion: 2, ...body }),
    res,
    deps(w),
  );
  return res;
}
async function draft(w: World, user: Record<string, unknown> | null = member, id = 'a1', d = deps(w)) {
  const res = mockRes();
  await handleStandardCheckGenerate(request(user, { assessmentId: id }), res, d);
  return res;
}

describe('#436 B11: the switches', () => {
  it('are off unless set to true or 1, and the AI switch needs the feature switch', () => {
    expect(vendorStandardEnabled({})).toBe(false);
    expect(vendorStandardEnabled({ VENDOR_STANDARD_ENABLED: 'yes' })).toBe(false);
    expect(vendorStandardEnabled({ VENDOR_STANDARD_ENABLED: ' TRUE ' })).toBe(true);
    expect(vendorStandardEnabled({ VENDOR_STANDARD_ENABLED: '1' })).toBe(true);
    expect(vendorStandardAiEnabled({ VENDOR_STANDARD_AI_ENABLED: 'true' })).toBe(false);
    expect(vendorStandardAiEnabled({ VENDOR_STANDARD_ENABLED: 'true', VENDOR_STANDARD_AI_ENABLED: 'true' })).toBe(true);
  });

  it('with the feature off nothing is read, written or sent: the read says "nothing to show", the writes answer 404', async () => {
    const w = world({ enabled: false });
    const reads: string[] = [];
    const off = mockRes();
    await handleStandardCheckGet(request(admin, {}, { assessmentId: 'a1' }), off, {
      ...deps(w),
      getAssessment: async (id) => (reads.push(id), null),
      getUser: async (id) => (reads.push(id), null),
      getStandard: async (id) => (reads.push(id), NONE),
      getCheck: async (id) => (reads.push(id), null),
    });
    expect(off.statusCode).toBe(200);
    expect(off.body).toEqual({ check: null });
    expect(reads).toEqual([]);
    // Still nothing for a caller who is not signed in.
    expect((await get(w, null)).statusCode).toBe(401);
    expect((await judge(w, { requirementId: 'r-mfa', verdict: 'met' })).statusCode).toBe(404);
    expect((await draft(w)).statusCode).toBe(404);
    expect(w.checks).toEqual({});
    expect(w.audits).toEqual([]);
    expect(w.prompts).toEqual([]);
  });

  it('with only the AI switch off, verdicts work and the draft route answers 404 without a model call', async () => {
    const w = world({ aiEnabled: false });
    expect((await judge(w, { requirementId: 'r-mfa', verdict: 'met' })).statusCode).toBe(200);
    expect((await get(w)).body.check.aiAvailable).toBe(false);
    expect((await draft(w)).statusCode).toBe(404);
    expect(w.prompts).toEqual([]);
  });
});

describe('#436 B11: who may see and judge', () => {
  it('needs a verified uid, membership of the owning organization, a claimed seat and a reviewer role', async () => {
    const w = world();
    const cases: Array<[Record<string, unknown> | null, number]> = [
      [null, 401],
      [{ uid: '' }, 401],
      [{ uid: 'u-b' }, 403],
      [{ uid: 'u-unclaimed' }, 403],
      [{ uid: 'u-viewer' }, 403],
      [{ uid: 'u-nobody' }, 403],
      [{ uid: 'u-a', portalAssessmentId: 'a1' }, 403],
    ];
    for (const [user, status] of cases) {
      expect((await get(w, user)).statusCode, JSON.stringify(user)).toBe(status);
      expect((await judge(w, { requirementId: 'r-mfa', verdict: 'met' }, user)).statusCode).toBe(status);
      expect((await draft(w, user)).statusCode).toBe(status);
    }
    expect(w.checks).toEqual({});
    expect(w.prompts).toEqual([]);
  });

  it('uses the standard of the organization that owns the assessment, never the caller’s', async () => {
    const w = world();
    // org-b has no standard: its admin sees no requirements on its own assessment.
    const res = mockRes();
    await handleStandardCheckGet(request({ uid: 'u-b' }, {}, { assessmentId: 'b1' }), res, deps(w));
    expect(res.statusCode).toBe(200);
    expect(res.body.check.items).toEqual([]);
  });

  it('refuses an assessment id that is a path', async () => {
    const w = world();
    for (const id of ['', 'a/b', '../a1', 'a b', 'x'.repeat(129)]) {
      expect((await get(w, admin, id)).statusCode, id).toBe(400);
    }
  });
});

describe('#436 B11: recording a verdict', () => {
  it('stores the verdict with the wording it was given for and writes one audit entry without text', async () => {
    const w = world();
    const res = await judge(w, { requirementId: 'r-breach', verdict: 'not_met', note: '  five business\u202e days ' });
    expect(res.statusCode).toBe(200);
    const item = res.body.check.items.find((i: any) => i.id === 'r-breach');
    expect(item).toMatchObject({ verdict: 'not_met', note: 'five business days', decidedByName: 'Mo Member' });
    expect(res.body.check.summary).toEqual({ total: 3, met: 0, notMet: 1, notApplicable: 0, open: 2 });
    expect(JSON.stringify(res.body)).not.toContain('u-a2');

    const stored = w.checks.a1;
    expect(stored.organizationId).toBe('org-a');
    expect(stored.standardVersion).toBe(2);
    expect(stored.requirements).toEqual(standardA().requirements);
    expect(stored.verdicts['r-breach']).toMatchObject({
      verdict: 'not_met',
      requirementText: 'We are told about a security incident within 72 hours.',
      decidedBy: 'u-a2',
      decisionCount: 1,
      aiReading: null,
    });

    expect(w.audits).toHaveLength(1);
    expect(w.audits[0]).toMatchObject({
      tenantId: 'org-a',
      eventType: 'standard_check.requirement_judged',
      actorId: 'u-a2',
      objectType: 'assessment',
      objectId: 'a1',
      payload: {
        requirementId: 'r-breach',
        verdict: 'not_met',
        previousVerdict: null,
        standardVersion: 2,
        standardHash: standardHash(standardA().requirements),
        hasNote: true,
        aiReading: null,
      },
    });
    const journal = JSON.stringify(w.audits);
    expect(journal).not.toContain('five business');
    expect(journal).not.toContain('72 hours');
    expect(journal).not.toContain('Contractors');
  });

  it('the same verdict twice is one entry; a change and a withdrawal are entries of their own', async () => {
    const w = world();
    await judge(w, { requirementId: 'r-mfa', verdict: 'met' });
    await judge(w, { requirementId: 'r-mfa', verdict: 'met' });
    expect(w.audits).toHaveLength(1);
    await judge(w, { requirementId: 'r-mfa', verdict: 'not_met' });
    const cleared = await judge(w, { requirementId: 'r-mfa', verdict: 'clear' });
    expect(cleared.body.check.items[0].verdict).toBeNull();
    await judge(w, { requirementId: 'r-mfa', verdict: 'clear' });
    await judge(w, { requirementId: 'r-mfa', verdict: 'met' });
    expect(w.audits.map((a) => [a.payload.verdict, a.payload.previousVerdict])).toEqual([
      ['met', null],
      ['not_met', 'met'],
      ['cleared', 'not_met'],
      ['met', null],
    ]);
    // Every entry has its own id, also after a withdrawal.
    expect(new Set(w.audits.map((a) => a.eventId)).size).toBe(4);
    expect(w.checks.a1.verdicts['r-mfa'].decisionCount).toBe(4);
  });

  it('refuses a bad verdict, a missing requirement, an over-long note and a missing version', async () => {
    const w = world();
    expect((await judge(w, { requirementId: 'r-mfa', verdict: 'approved' })).statusCode).toBe(400);
    expect((await judge(w, { requirementId: '', verdict: 'met' })).statusCode).toBe(400);
    expect((await judge(w, { requirementId: 'r-mfa', verdict: 'met', note: 'x'.repeat(501) })).statusCode).toBe(400);
    expect((await judge(w, { requirementId: 'r-mfa', verdict: 'met', standardVersion: '2' })).statusCode).toBe(400);
    expect((await judge(w, { requirementId: 'r-gone', verdict: 'met' })).statusCode).toBe(404);
    expect(w.checks).toEqual({});
    expect(w.audits).toEqual([]);
  });

  it('refuses a verdict given on an older version of the standard', async () => {
    const w = world();
    expect((await judge(w, { requirementId: 'r-mfa', verdict: 'met', standardVersion: 1 })).statusCode).toBe(409);
    expect(w.checks).toEqual({});
  });

  it('a reworded requirement is asked for again; the old verdict does not move to the new wording', async () => {
    const w = world();
    await judge(w, { requirementId: 'r-breach', verdict: 'met' });
    w.standards['org-a'] = {
      ...standardA(),
      version: 3,
      requirements: standardA().requirements.map((r) =>
        r.id === 'r-breach' ? { ...r, text: 'We are told about a security incident within 24 hours.' } : r,
      ),
    };
    const view = (await get(w)).body.check;
    const item = view.items.find((i: any) => i.id === 'r-breach');
    expect(item).toMatchObject({ verdict: null, rewordedSinceJudged: true });
    expect(view.summary.open).toBe(3);
    // Judged again on the new wording: previousVerdict is null, because nothing was judged for this wording.
    const again = await judge(w, { requirementId: 'r-breach', verdict: 'not_met', standardVersion: 3 });
    expect(again.statusCode).toBe(200);
    expect(w.audits[1].payload).toMatchObject({ verdict: 'not_met', previousVerdict: null, standardVersion: 3 });
    expect(w.checks.a1.verdicts['r-breach'].decisionCount).toBe(2);
  });

  it('says when the vendor changed the answers after a verdict', async () => {
    const w = world();
    await judge(w, { requirementId: 'r-mfa', verdict: 'not_met' });
    expect((await get(w)).body.check.items[0].answersChangedSince).toBe(false);
    w.assessments.a1 = { ...baseAssessment(), answers: { q1: 'Yes', q2: 'Yes' } };
    const item = (await get(w)).body.check.items[0];
    expect(item).toMatchObject({ verdict: 'not_met', answersChangedSince: true });
  });

  it('is closed once the assessment decision is recorded, and shows the standard as it was judged', async () => {
    const w = world();
    await judge(w, { requirementId: 'r-mfa', verdict: 'not_met' });
    w.assessments.a1 = { ...baseAssessment(), status: 'Completed', decisionOutcome: 'approved' };
    // The standard moves on afterwards.
    w.standards['org-a'] = { ...standardA(), version: 5, requirements: [{ id: 'r-new', text: 'A completely new requirement.' }] };
    const view = (await get(w)).body.check;
    expect(view.locked).toBe(true);
    expect(view.standardVersion).toBe(2);
    expect(view.items.map((i: any) => i.id)).toEqual(['r-mfa', 'r-breach', 'r-pen']);
    expect(view.items[0].verdict).toBe('not_met');
    expect(view.aiAvailable).toBe(false);
    const res = await judge(w, { requirementId: 'r-new', verdict: 'met', standardVersion: 5 });
    expect(res.statusCode).toBe(409);
    expect((await draft(w)).statusCode).toBe(409);
    expect(w.audits).toHaveLength(1);
  });

  it('a closed record shows drafts only if they still describe the stored answers and the judged standard', async () => {
    // Current at the decision: the drafts stay with the record.
    const kept = world();
    await draft(kept);
    await judge(kept, { requirementId: 'r-mfa', verdict: 'not_met' });
    kept.assessments.a1 = { ...baseAssessment(), status: 'Completed', decisionOutcome: 'approved' };
    kept.standards['org-a'] = { ...standardA(), version: 5, requirements: [{ id: 'r-new', text: 'A completely new requirement.' }] };
    const keptView = (await get(kept)).body.check;
    expect(keptView.locked).toBe(true);
    expect(keptView.ai.stale).toBe(false);
    expect(keptView.items.some((i: any) => i.draft)).toBe(true);

    // Out of date before the decision (the vendor changed an answer): the quote may no longer
    // be in the answers, so the closed record does not show it as if it were.
    const stale = world();
    await draft(stale);
    stale.assessments.a1 = {
      ...baseAssessment(),
      comments: { q1: 'Everyone uses two-step sign-in now.' },
      status: 'Completed',
      decisionOutcome: 'approved',
    };
    const staleView = (await get(stale)).body.check;
    expect(staleView.locked).toBe(true);
    expect(staleView.ai.stale).toBe(true);
    expect(staleView.items.every((i: any) => i.draft === null)).toBe(true);
  });

  it('the same verdict again is recorded when the vendor changed the answers since, and clears the warning', async () => {
    const w = world();
    await judge(w, { requirementId: 'r-mfa', verdict: 'not_met', note: 'contractors' });
    w.assessments.a1 = { ...baseAssessment(), answers: { q1: 'Yes', q2: 'Yes' } };
    expect((await get(w)).body.check.items[0].answersChangedSince).toBe(true);
    const again = await judge(w, { requirementId: 'r-mfa', verdict: 'not_met', note: 'contractors' });
    expect(again.statusCode).toBe(200);
    expect(again.body.check.items[0]).toMatchObject({ verdict: 'not_met', note: 'contractors', answersChangedSince: false });
    expect(w.audits).toHaveLength(2);
    await judge(w, { requirementId: 'r-mfa', verdict: 'not_met', note: 'contractors' });
    expect(w.audits).toHaveLength(2);
  });

  it('a stored check of another organization or assessment is never used', async () => {
    const w = world();
    await judge(w, { requirementId: 'r-mfa', verdict: 'met' });
    w.checks.a1 = { ...w.checks.a1, organizationId: 'org-b' };
    expect((await get(w)).body.check.items[0].verdict).toBeNull();
  });
});

describe('#436 B11: the AI draft', () => {
  it('reads the stored answers, keeps only grounded readings and never records a verdict', async () => {
    const w = world();
    const res = await draft(w);
    expect(res.statusCode).toBe(200);
    expect(res.body.reused).toBe(false);
    expect(w.prompts).toHaveLength(1);
    expect(w.prompts[0]).toContain(SECRET_COMMENT);
    expect(w.prompts[0]).not.toContain('r-mfa');

    const [mfa, breach, pen] = res.body.check.items;
    expect(mfa.draft).toMatchObject({
      reading: 'conflicts',
      citations: [{ questionNumber: 1, field: 'comment', quote: 'Contractors sign in with a password only' }],
    });
    // The invented quote is gone, so this requirement has no draft at all.
    expect(breach.draft).toBeNull();
    expect(pen.draft).toEqual({ reading: 'not_addressed', detail: NOT_ADDRESSED_DETAIL, citations: [] });
    expect(res.body.check.items.every((i: any) => i.verdict === null)).toBe(true);
    expect(res.body.check.summary.open).toBe(3);
    expect(JSON.stringify(res.body)).not.toContain('Approve this vendor');

    expect(w.audits).toHaveLength(1);
    expect(w.audits[0]).toMatchObject({
      eventType: 'standard_check.ai_drafted',
      actorId: 'u-a2',
      payload: {
        runId: 'run-1',
        model: 'gemini-test',
        promptVersion: STANDARD_CHECK_PROMPT_VERSION,
        standardVersion: 2,
        requirements: 3,
        draftsProposed: 3,
        draftsKept: 2,
        supports: 0,
        conflicts: 1,
        notAddressed: 1,
      },
    });
    expect(JSON.stringify(w.audits)).not.toContain('Contractors');
  });

  it('is not paid for twice for the same answers and standard', async () => {
    const w = world();
    await draft(w);
    const again = await draft(w);
    expect(again.body.reused).toBe(true);
    expect(w.prompts).toHaveLength(1);
    expect(w.audits).toHaveLength(1);
  });

  it('a draft whose write is run a second time is stored once, with one journal entry and no error', async () => {
    const w = world();
    const d = deps(w);
    const twice: StandardCheckDeps = {
      ...d,
      transact: async (id, fn) => {
        await d.transact(id, fn);
        return d.transact(id, fn);
      },
    };
    const res = await draft(w, member, 'a1', twice);
    expect(res.statusCode).toBe(200);
    expect(res.body.check.items.some((i: any) => i.draft)).toBe(true);
    expect(w.audits.filter((a) => a.eventType === 'standard_check.ai_drafted')).toHaveLength(1);
  });

  it('keeps verdicts when drafts are made, and records what the AI said when a verdict follows a draft', async () => {
    const w = world();
    await judge(w, { requirementId: 'r-pen', verdict: 'not_applicable' });
    await draft(w);
    expect(w.checks.a1.verdicts['r-pen'].verdict).toBe('not_applicable');
    await judge(w, { requirementId: 'r-mfa', verdict: 'not_met' });
    expect(w.checks.a1.verdicts['r-mfa'].aiReading).toBe('conflicts');
    expect(w.audits[2].payload.aiReading).toBe('conflicts');
    // The reviewer may disagree with the draft; the record says both.
    await judge(w, { requirementId: 'r-mfa', verdict: 'met' });
    expect(w.audits[3].payload).toMatchObject({ verdict: 'met', previousVerdict: 'not_met', aiReading: 'conflicts' });
  });

  it('hides drafts once the answers or the standard change, and a new run replaces them', async () => {
    const w = world();
    await draft(w);
    w.assessments.a1 = { ...baseAssessment(), comments: { q1: 'Everyone uses two-step sign-in now.' } };
    let view = (await get(w)).body.check;
    expect(view.ai.stale).toBe(true);
    expect(view.items.every((i: any) => i.draft === null)).toBe(true);
    // A verdict given now does not claim the AI said anything.
    await judge(w, { requirementId: 'r-mfa', verdict: 'met' });
    expect(w.checks.a1.verdicts['r-mfa'].aiReading).toBeNull();

    w.modelText = JSON.stringify({ checks: [{ requirementId: 'R1', reading: 'supports', detail: 'All staff are covered.', citations: [{ sourceId: 'S1', field: 'comment', quote: 'Everyone uses two-step sign-in now.' }] }] });
    const rerun = await draft(w);
    expect(rerun.body.reused).toBe(false);
    view = rerun.body.check;
    expect(view.ai.stale).toBe(false);
    expect(view.items[0].draft.reading).toBe('supports');
    expect(view.items[0].verdict).toBe('met');

    w.standards['org-a'] = { ...standardA(), version: 3, requirements: standardA().requirements.slice(0, 2) };
    expect((await get(w)).body.check.ai.stale).toBe(true);
  });

  it('refuses without a standard, without answers, without AI, and on an unreadable reply; nothing is stored', async () => {
    const noStandard = world({ standards: {} });
    expect((await draft(noStandard)).statusCode).toBe(409);
    const noAnswers = world();
    noAnswers.assessments.a1 = { ...baseAssessment(), answers: {}, comments: {} };
    expect((await draft(noAnswers)).statusCode).toBe(409);
    const noAi = world({ available: false });
    const unavailable = await draft(noAi);
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.body.code).toBe('manual_review');
    const garbage = world({ modelText: 'I think the vendor is fine.' });
    expect((await draft(garbage)).statusCode).toBe(502);
    for (const w of [noStandard, noAnswers, noAi, garbage]) {
      expect(w.checks).toEqual({});
      expect(w.audits).toEqual([]);
    }
    expect(noStandard.prompts.length + noAnswers.prompts.length + noAi.prompts.length).toBe(0);
  });

  it('a model failure goes to the shared upstream handler and a second click during a run is refused', async () => {
    const w = world();
    let release: (value: { text: string; model: string }) => void = () => undefined;
    const slow = deps(w, {
      generate: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    const first = draft(w, member, 'a1', slow);
    await new Promise((r) => setTimeout(r, 0));
    expect((await draft(w, member, 'a1', slow)).statusCode).toBe(409);
    release({ text: GOOD_OUTPUT, model: 'gemini-test' });
    expect((await first).statusCode).toBe(200);

    const failing = world();
    const res = await draft(failing, member, 'a1', deps(failing, { generate: async () => { throw new Error('boom'); } }));
    expect(res.statusCode).toBe(502);
    expect(failing.checks).toEqual({});
    // The guard is released after a failure.
    expect((await draft(failing)).statusCode).toBe(200);
  });

  it('does not store drafts when the decision was recorded while the model was answering', async () => {
    const w = world();
    const d = deps(w, {
      generate: async () => {
        w.assessments.a1 = { ...baseAssessment(), status: 'Completed', decisionOutcome: 'approved' };
        return { text: GOOD_OUTPUT, model: 'gemini-test' };
      },
    });
    expect((await draft(w, member, 'a1', d)).statusCode).toBe(409);
    expect(w.checks).toEqual({});
    expect(w.audits).toEqual([]);
  });
});

describe('#436 B11: reading and saving the standard', () => {
  const routeDeps = (w: World, store: VendorStandardStore) => ({
    verifyIdToken: async (token: string) => ({ uid: token, name: token === 'u-a' ? 'Ada Admin' : '' }) as any,
    getUser: async (uid: string) => (w.users[uid] as any) || null,
    store,
    enabled: () => w.enabled,
    aiEnabled: () => w.enabled && w.aiEnabled,
    now: () => new Date('2026-12-26T10:00:00.000Z'),
  });
  const req = (uid: string | null, body?: unknown) =>
    ({ headers: uid ? { authorization: `Bearer ${uid}` } : {}, body }) as unknown as Request;
  function memoryStore(w: World): VendorStandardStore & { saves: any[] } {
    const saves: any[] = [];
    return {
      saves,
      read: async (org) => w.standards[org] || NONE,
      save: async (input) => {
        saves.push(input);
        return { outcome: 'changed', standard: { ...standardA(), version: input.expectedVersion + 1 } };
      },
    };
  }

  it('any member reads it; only an administrator may edit; a portal session and a stranger get nothing', async () => {
    const w = world();
    const store = memoryStore(w);
    const asAdmin = mockRes();
    await handleVendorStandardRead(req('u-a'), asAdmin, routeDeps(w, store));
    expect(asAdmin.body).toMatchObject({ available: true, aiAvailable: true, canEdit: true, version: 2 });
    expect(asAdmin.body.requirements).toHaveLength(3);
    expect(JSON.stringify(asAdmin.body)).not.toContain('updatedBy"');
    const asMember = mockRes();
    await handleVendorStandardRead(req('u-a2'), asMember, routeDeps(w, store));
    expect(asMember.body).toMatchObject({ canEdit: false, version: 2 });
    for (const uid of ['u-unclaimed', 'u-nobody']) {
      const res = mockRes();
      await handleVendorStandardRead(req(uid), res, routeDeps(w, store));
      expect(res.statusCode, uid).toBe(403);
    }
    const signedOut = mockRes();
    await handleVendorStandardRead(req(null), signedOut, routeDeps(w, store));
    expect(signedOut.statusCode).toBe(401);
    const portal = mockRes();
    await handleVendorStandardRead(req('u-a'), portal, {
      ...routeDeps(w, store),
      verifyIdToken: async () => ({ uid: 'u-a', portalAssessmentId: 'a1' }) as any,
    });
    expect(portal.statusCode).toBe(404);
  });

  it('with the feature off the read says "not available" without reading, and a save is refused', async () => {
    const w = world({ enabled: false });
    const store = memoryStore(w);
    store.read = async () => {
      throw new Error('must not be read');
    };
    const res = mockRes();
    await handleVendorStandardRead(req('u-a'), res, routeDeps(w, store));
    expect(res.body).toEqual({ available: false, aiAvailable: false, canEdit: false, version: 0, updatedAt: '', updatedByName: '', requirements: [] });
    const save = mockRes();
    await handleVendorStandardSave(req('u-a', { requirements: [], expectedVersion: 0 }), save, routeDeps(w, store));
    expect(save.statusCode).toBe(409);
    expect(store.saves).toEqual([]);
  });

  it('a save is checked before the store is asked, and the store decides who is an administrator', async () => {
    const w = world();
    const store = memoryStore(w);
    for (const body of [
      {},
      { requirements: [{ text: 'A good requirement for vendors.' }] },
      { requirements: [{ text: 'A good requirement for vendors.' }], expectedVersion: -1 },
      { requirements: [{ text: 'no' }], expectedVersion: 2 },
      { requirements: 'all of them', expectedVersion: 2 },
    ]) {
      const res = mockRes();
      await handleVendorStandardSave(req('u-a', body), res, routeDeps(w, store));
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
    }
    expect(store.saves).toEqual([]);

    const ok = mockRes();
    await handleVendorStandardSave(
      req('u-a', { requirements: [{ id: 'r-mfa', text: 'A good requirement for vendors.' }], expectedVersion: 2 }),
      ok,
      routeDeps(w, store),
    );
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toMatchObject({ changed: true, standard: { version: 3, canEdit: true } });
    expect(store.saves[0]).toMatchObject({ actorUid: 'u-a', actorName: 'Ada Admin', expectedVersion: 2, at: '2026-12-26T10:00:00.000Z' });

    const outcomes: Array<[any, number, string | undefined]> = [
      [{ outcome: 'not_admin' }, 403, 'not_admin'],
      [{ outcome: 'not_found' }, 404, 'not_found'],
      [{ outcome: 'conflict', standard: standardA() }, 409, 'conflict'],
    ];
    for (const [outcome, status, code] of outcomes) {
      const res = mockRes();
      await handleVendorStandardSave(req('u-a2', { requirements: [], expectedVersion: 2 }), res, routeDeps(w, { ...store, save: async () => outcome }));
      expect(res.statusCode).toBe(status);
      expect(res.body.code).toBe(code);
    }
  });

  it('reads a stored document of another shape as an empty standard', () => {
    expect(storedStandardOf({ version: 'two', requirements: [{ id: 'a' }, 'x', { id: 'b', text: ' Fine requirement. ' }, { id: 'b', text: 'Twice.' }] })).toEqual({
      version: 0,
      requirements: [{ id: 'b', text: 'Fine requirement.' }],
      updatedAt: '',
      updatedBy: '',
      updatedByName: '',
    });
  });
});

describe('#436 B11: how the routes are limited', () => {
  it('judging a full standard never meets the AI limit: 120 requests a minute per user, then 429', async () => {
    const { default: express } = await import('express');
    const { createStandardCheckRouter } = await import('../../server/routes/standardCheck');
    const w = world();
    const app = express();
    app.use(express.json());
    app.use('/api/standard-check', (req, _res, next) => {
      (req as any).user = { uid: String(req.headers['x-test-uid']), name: 'Test' };
      next();
    }, createStandardCheckRouter(deps(w), (_req, _res, next) => next()));
    const server = app.listen(0);
    try {
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/standard-check`;
      const read = async (uid: string) =>
        (await fetch(`${base}?assessmentId=a1`, { headers: { 'x-test-uid': uid } })).status;
      const verdict = await fetch(`${base}/verdict`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-uid': 'u-a2' },
        body: JSON.stringify({ assessmentId: 'a1', standardVersion: 2, requirementId: 'r-mfa', verdict: 'met' }),
      });
      expect(verdict.status).toBe(200);
      for (let i = 0; i < 119; i += 1) expect(await read('u-a2')).toBe(200);
      expect(await read('u-a2')).toBe(429);
      // Counted per user, not per workspace.
      expect(await read('u-a')).toBe(200);
    } finally {
      server.close();
    }
  });

  it('while the feature is off the read answers before the seat guard, so a failing guard shows nobody a warning', async () => {
    const { default: express } = await import('express');
    const { createStandardCheckRouter } = await import('../../server/routes/standardCheck');
    const w = world({ enabled: false });
    const app = express();
    app.use('/api/standard-check', createStandardCheckRouter(deps(w), (_req, res) => void res.status(503).json({ error: 'down' })));
    const server = app.listen(0);
    try {
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/standard-check`;
      const off = await fetch(`${base}?assessmentId=a1`);
      expect(off.status).toBe(200);
      expect(await off.json()).toEqual({ check: null });
      expect((await fetch(`${base}/verdict`, { method: 'POST' })).status).toBe(503);
      w.enabled = true;
      expect((await fetch(`${base}?assessmentId=a1`)).status).toBe(503);
    } finally {
      server.close();
    }
  });

  it('partner staff acting for a client are refused on every route: the standard belongs to the owner', async () => {
    const w = world();
    // u-b is staff of a partner, properly assigned to org-a: a route that accepts partner
    // staff would let them in with this. These three do not ask for it.
    const partnerDeps = {
      ...deps(w),
      resolveWorkspace: async () => ({ organizationId: 'org-a', homeOrganizationId: 'org-b', via: 'partner', role: 'member' }),
    } as unknown as StandardCheckDeps;
    const acting = (body: Record<string, unknown>, query = {}) =>
      ({ ...(request({ uid: 'u-b' }, body, query) as any), headers: { 'x-guardentra-workspace': 'org-a' } }) as Request;
    const [read, verdict, drafted] = [mockRes(), mockRes(), mockRes()];
    await handleStandardCheckGet(acting({}, { assessmentId: 'a1' }), read, partnerDeps);
    await handleStandardCheckVerdict(acting({ assessmentId: 'a1', standardVersion: 2, requirementId: 'r-mfa', verdict: 'met' }), verdict, partnerDeps);
    await handleStandardCheckGenerate(acting({ assessmentId: 'a1' }), drafted, partnerDeps);
    expect([read.statusCode, verdict.statusCode, drafted.statusCode]).toEqual([403, 403, 403]);
    expect(w.checks).toEqual({});
    expect(w.prompts).toEqual([]);
  });

  it('opening Settings often neither hides the card nor uses up the requests needed for saving', async () => {
    const { default: express } = await import('express');
    const { default: orgRoutes } = await import('../../server/routes/orgEvidence');
    const app = express();
    app.use(express.json());
    app.use('/api/org', orgRoutes);
    const server = app.listen(0);
    try {
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/org`;
      // No token, so nothing is read; the limit is counted before that is looked at.
      for (let i = 0; i < 30; i += 1) {
        expect((await fetch(`${base}/standard`)).status).not.toBe(429);
        expect((await fetch(`${base}/settings/ai-file-reading`)).status).not.toBe(429);
        expect((await fetch(`${base}/settings/weekly-summary`)).status).not.toBe(429);
      }
      // All 30 changes a minute are still there, and still the limit.
      const save = async () => (await fetch(`${base}/standard`, { method: 'POST' })).status;
      for (let i = 0; i < 30; i += 1) expect(await save()).not.toBe(429);
      expect(await save()).toBe(429);
    } finally {
      server.close();
    }
  });

  it('the router guards seat and rate before both handlers, and the AI draft stays on the AI router behind its limits', async () => {
    type Layer = {
      handle: { name: string };
      route?: { path: string; methods: Record<string, boolean>; stack: { handle: { name: string } }[] };
    };
    const { default: aiRoutes } = await import('../../server/routes/ai');
    const { default: checkRoutes } = await import('../../server/routes/standardCheck');
    const own = (checkRoutes as unknown as { stack: Layer[] }).stack;
    // First the "off" answer (tested above), then the guard and the limit, then the handlers.
    expect(own.slice(1, 3).map((l) => l.handle.name)).toEqual(['requireClaimedInviteSeat', 'rateLimit']);
    expect(own.slice(3).filter((l) => l.route).map((l) => `${Object.keys(l.route!.methods).join()} ${l.route!.path}`)).toEqual([
      'get /',
      'post /verdict',
    ]);

    const ai = (aiRoutes as unknown as { stack: Layer[] }).stack.filter((l) => l.route?.path.startsWith('/standard-check'));
    expect(ai).toHaveLength(1);
    // The switch is checked before the organization's AI budget is counted.
    expect(ai[0].route!.stack.map((l) => l.handle.name).slice(0, 3)).toEqual([
      'standardAiSwitchedOn',
      'resolveGenerateOrganization',
      'aiGenerateOrgLimit',
    ]);
  });
});
