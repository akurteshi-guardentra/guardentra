import { describe, expect, it } from 'vitest';
import {
  dueAtForDay,
  earliestDueDay,
  dueDateLockedReason,
  handleAssessmentDueDate,
  parseNewDueDay,
} from '../../server/lib/assessmentDueDate';
import { MATERIAL_AUDIT_COLLECTION } from '../../server/lib/audit/materialIntent';
import { assessmentReminderQueueId, dueRevisionSuffix } from '../../server/lib/reminders/worker';

const NOW = new Date('2026-12-23T13:00:00.000Z');
const DELETED = Symbol('deleted');

function mockRes() {
  const res: any = {
    statusCode: 200,
    body: null,
    status(n: number) {
      this.statusCode = n;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  return res;
}

function request(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return { headers: { authorization: 'Bearer good', ...headers }, body } as any;
}

function fakeDb(seed: Record<string, Record<string, unknown>>) {
  const rows = new Map(Object.entries(seed));
  const snap = (key: string, id: string) => {
    const data = rows.get(key);
    return { exists: Boolean(data), data: () => (data ? { ...data } : undefined), id };
  };
  const apply = (key: string, patch: Record<string, unknown>) => {
    const current = rows.get(key);
    if (!current) throw new Error(`missing ${key}`);
    const next: Record<string, unknown> = { ...current };
    for (const [k, v] of Object.entries(patch)) {
      if (v === DELETED) delete next[k];
      else next[k] = v;
    }
    rows.set(key, next);
  };
  const db: any = {
    collection(name: string) {
      return {
        doc(id: string) {
          const key = `${name}/${id}`;
          return { id, key, get: async () => snap(key, id) };
        },
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const writes: Array<() => void> = [];
      const tx = {
        get: async (ref: any) => snap(ref.key, ref.id),
        create(ref: any, data: Record<string, unknown>) {
          writes.push(() => {
            if (rows.has(ref.key)) throw new Error('already exists');
            rows.set(ref.key, { ...data });
          });
        },
        update(ref: any, patch: Record<string, unknown>) {
          writes.push(() => apply(ref.key, patch));
        },
      };
      const result = await fn(tx);
      writes.forEach((w) => w());
      return result;
    },
  };
  return { db, rows };
}

const openAssessment = {
  organizationId: 'org-1',
  vendorId: 'vendor-1',
  status: 'Sent',
  portalOpen: true,
  dueAt: '2026-12-30T09:15:00.000Z',
  dueDate: '2026-12-30',
  lastReminderKind: 'before_3',
};

function seed(assessment: Record<string, unknown> = openAssessment, user: Record<string, unknown> = { organizationId: 'org-1', role: 'member' }) {
  return fakeDb({
    'users/user-1': user,
    'assessments/asm-1': assessment,
  });
}

async function call(
  env: ReturnType<typeof fakeDb>,
  body: Record<string, unknown>,
  decoded: Record<string, unknown> = { uid: 'user-1' },
  headers: Record<string, string> = {},
  partnerOn = false,
) {
  const res = mockRes();
  await handleAssessmentDueDate(request(body, headers), res, {
    db: env.db,
    verifyIdToken: async (token) => {
      if (token !== 'good') throw new Error('bad token');
      return decoded as any;
    },
    now: () => NOW,
    partnerWorkspacesEnabled: () => partnerOn,
    deleteField: () => DELETED,
  });
  return res;
}

const audits = (env: ReturnType<typeof fakeDb>) =>
  [...env.rows.entries()].filter(([key]) => key.startsWith(`${MATERIAL_AUDIT_COLLECTION}/`)).map(([, v]) => v as any);

describe('changing the due date of an assessment (#436 B1)', () => {
  it('saves the new day, raises the revision, restarts reminders and records the change in the same transaction', async () => {
    const env = seed();
    const res = await call(env, { assessmentId: 'asm-1', dueDate: '2027-01-15' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ ok: true, changed: true, dueDate: '2027-01-15', dueRevision: 1 });
    const saved = env.rows.get('assessments/asm-1')!;
    expect(saved).toMatchObject({
      dueAt: '2027-01-15T12:00:00.000Z',
      dueDate: '2027-01-15',
      dueRevision: 1,
      dueDateChangedBy: 'user-1',
      dueDateChangedAt: NOW.toISOString(),
      status: 'Sent',
      organizationId: 'org-1',
      vendorId: 'vendor-1',
    });
    expect('lastReminderKind' in saved).toBe(false);
    const journal = audits(env);
    expect(journal).toHaveLength(1);
    expect(journal[0].envelope).toMatchObject({
      tenantId: 'org-1',
      eventType: 'assessment.due_date_changed',
      actorId: 'user-1',
      objectType: 'assessment',
      objectId: 'asm-1',
      payload: {
        vendorId: 'vendor-1',
        previousDueAt: '2026-12-30T09:15:00.000Z',
        dueAt: '2027-01-15T12:00:00.000Z',
        dueRevision: 1,
      },
    });
  });

  it('records every change, also when a date is moved away and back', async () => {
    const env = seed();
    await call(env, { assessmentId: 'asm-1', dueDate: '2027-01-15' });
    await call(env, { assessmentId: 'asm-1', dueDate: '2026-12-30' });
    const res = await call(env, { assessmentId: 'asm-1', dueDate: '2027-01-15' });
    expect(res.body.dueRevision).toBe(3);
    expect(audits(env)).toHaveLength(3);
  });

  it('a repeat of the same day changes nothing and records nothing', async () => {
    const env = seed();
    const res = await call(env, { assessmentId: 'asm-1', dueDate: '2026-12-30' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ changed: false, dueRevision: 0 });
    expect(env.rows.get('assessments/asm-1')).toEqual(openAssessment);
    expect(audits(env)).toHaveLength(0);
  });

  it('allows tomorrow and refuses today, yesterday, a day that does not exist and a day more than a year ahead', async () => {
    expect((await call(seed(), { assessmentId: 'asm-1', dueDate: '2026-12-24' })).statusCode).toBe(200);
    const today = await call(seed(), { assessmentId: 'asm-1', dueDate: '2026-12-23' });
    expect(today.body).toMatchObject({ code: 'due_date_past', error: 'The earliest new due date is 2026-12-24.' });
    for (const [dueDate, code] of [
      ['2026-12-23', 'due_date_past'],
      ['2026-12-22', 'due_date_past'],
      ['2027-02-31', 'due_date_invalid'],
      ['15.01.2027', 'due_date_invalid'],
      ['', 'due_date_invalid'],
      ['2027-12-24', 'due_date_too_far'],
    ] as const) {
      const env = seed();
      const res = await call(env, { assessmentId: 'asm-1', dueDate });
      expect(res.statusCode, dueDate).toBe(400);
      expect(res.body.code).toBe(code);
      expect(env.rows.get('assessments/asm-1')).toEqual(openAssessment);
    }
    expect((await call(seed(), { assessmentId: 'asm-1', dueDate: '2027-12-23' })).statusCode).toBe(200);
  });

  it('answers 404 for an assessment of another organization and for one that does not exist, and writes nothing', async () => {
    const other = seed({ ...openAssessment, organizationId: 'org-2' });
    const res = await call(other, { assessmentId: 'asm-1', dueDate: '2027-01-15' });
    expect(res.statusCode).toBe(404);
    expect(other.rows.get('assessments/asm-1')).toMatchObject({ dueDate: '2026-12-30' });
    expect(audits(other)).toHaveLength(0);
    const missing = await call(seed(), { assessmentId: 'asm-nope', dueDate: '2027-01-15' });
    expect(missing.statusCode).toBe(404);
    expect(missing.body).toEqual(res.body);
  });

  it('refuses once the vendor has submitted, a decision exists or the assessment is closed', async () => {
    for (const extra of [
      { status: 'Under Review' },
      { submittedAt: '2026-12-20T00:00:00.000Z' },
      { status: 'Completed' },
      { completedAt: '2026-12-20T00:00:00.000Z' },
      { decisionOutcome: 'approved' },
      { decidedAt: '2026-12-20T00:00:00.000Z' },
      { archivedAt: '2026-12-20T00:00:00.000Z' },
      { status: 'Archived' },
    ]) {
      const env = seed({ ...openAssessment, ...extra });
      const res = await call(env, { assessmentId: 'asm-1', dueDate: '2027-01-15' });
      expect(res.statusCode, JSON.stringify(extra)).toBe(409);
      expect(res.body.code).toBe('due_date_locked');
      expect(env.rows.get('assessments/asm-1')).toMatchObject({ dueDate: '2026-12-30' });
      expect(audits(env)).toHaveLength(0);
    }
    expect(dueDateLockedReason({ status: 'In Progress' })).toBeNull();
    expect(dueDateLockedReason({ status: 'Not Started' })).toBeNull();
  });

  it('refuses a missing or bad session, a vendor portal session, a user without an organization and an unclaimed seat', async () => {
    const env = seed();
    const noToken = mockRes();
    await handleAssessmentDueDate({ headers: {}, body: { assessmentId: 'asm-1', dueDate: '2027-01-15' } } as any, noToken, { db: env.db });
    expect(noToken.statusCode).toBe(401);

    const badToken = mockRes();
    await handleAssessmentDueDate(
      { headers: { authorization: 'Bearer bad' }, body: { assessmentId: 'asm-1', dueDate: '2027-01-15' } } as any,
      badToken,
      { db: env.db, verifyIdToken: async () => { throw new Error('bad'); } },
    );
    expect(badToken.statusCode).toBe(401);

    const portal = await call(env, { assessmentId: 'asm-1', dueDate: '2027-01-15' }, { uid: 'user-1', portalAssessmentId: 'asm-1' });
    expect(portal.statusCode).toBe(403);

    const noOrg = await call(seed(openAssessment, { role: 'admin' }), { assessmentId: 'asm-1', dueDate: '2027-01-15' });
    expect(noOrg.statusCode).toBe(403);

    const viewer = await call(seed(openAssessment, { organizationId: 'org-1', role: 'viewer' }), { assessmentId: 'asm-1', dueDate: '2027-01-15' });
    expect(viewer.statusCode).toBe(403);

    const unclaimed = await call(
      seed(openAssessment, { organizationId: 'org-1', role: 'member', seatCountApplied: false }),
      { assessmentId: 'asm-1', dueDate: '2027-01-15' },
    );
    expect(unclaimed.statusCode).toBe(403);
    expect(env.rows.get('assessments/asm-1')).toEqual(openAssessment);
  });

  it('a browser that lowered the revision cannot make a change go unrecorded: the change is refused', async () => {
    const env = seed();
    await call(env, { assessmentId: 'asm-1', dueDate: '2027-01-15' });
    // Back to the state before the change, as a direct browser write could do today.
    env.rows.set('assessments/asm-1', { ...openAssessment });
    const res = await call(env, { assessmentId: 'asm-1', dueDate: '2027-01-15' });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('due_date_conflict');
    expect(env.rows.get('assessments/asm-1')).toEqual(openAssessment);
    expect(audits(env)).toHaveLength(1);
    // A different date from the same lowered revision is a different record and goes through.
    const other = await call(env, { assessmentId: 'asm-1', dueDate: '2027-01-16' });
    expect(other.statusCode).toBe(200);
    expect(audits(env)).toHaveLength(2);
  });

  it('ignores a revision that is not a whole positive number', async () => {
    for (const dueRevision of ['7', 2.5, -3, null]) {
      const env = seed({ ...openAssessment, dueRevision });
      const res = await call(env, { assessmentId: 'asm-1', dueDate: '2027-01-15' });
      expect(res.body.dueRevision, String(dueRevision)).toBe(1);
    }
  });

  describe('partner staff working in a client workspace', () => {
    const partnerSeed = (extra: Record<string, Record<string, unknown>> = {}) =>
      fakeDb({
        'users/user-1': { organizationId: 'partner-co', role: 'admin' },
        'org_memberships/user-1_org-1': { uid: 'user-1', organizationId: 'org-1', partnerOrgId: 'partner-co', role: 'member', status: 'active' },
        'partner_links/partner-co_org-1': { partnerOrgId: 'partner-co', clientOrgId: 'org-1', status: 'active' },
        'assessments/asm-1': openAssessment,
        ...extra,
      });
    const header = { 'x-guardentra-workspace': 'org-1' };

    it('may move the date for an assigned client, and the record says who acted for whom', async () => {
      const env = partnerSeed();
      const res = await call(env, { assessmentId: 'asm-1', dueDate: '2027-01-15' }, { uid: 'user-1' }, header, true);
      expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
      expect(env.rows.get('assessments/asm-1')).toMatchObject({ dueDate: '2027-01-15', organizationId: 'org-1' });
      const journal = audits(env);
      expect(journal).toHaveLength(1);
      expect(journal[0].envelope.tenantId).toBe('org-1');
      expect(JSON.stringify(journal[0].envelope.payload)).toContain('partner-co');
    });

    it('is refused without an assignment, with a removed link, and while partner workspaces are switched off', async () => {
      const cases: Array<[string, ReturnType<typeof fakeDb>, boolean]> = [
        ['no membership', partnerSeed({ 'org_memberships/user-1_org-1': { uid: 'user-1', organizationId: 'org-1', partnerOrgId: 'partner-co', role: 'member', status: 'removed' } }), true],
        ['link removed', partnerSeed({ 'partner_links/partner-co_org-1': { partnerOrgId: 'partner-co', clientOrgId: 'org-1', status: 'removed' } }), true],
        ['switched off', partnerSeed(), false],
      ];
      for (const [label, env, on] of cases) {
        const res = await call(env, { assessmentId: 'asm-1', dueDate: '2027-01-15' }, { uid: 'user-1' }, header, on);
        expect(res.statusCode, label).toBeGreaterThanOrEqual(400);
        expect(env.rows.get('assessments/asm-1'), label).toEqual(openAssessment);
        expect(audits(env), label).toHaveLength(0);
      }
    });

    it('without naming the client workspace, the client assessment is simply not found', async () => {
      const env = partnerSeed();
      const res = await call(env, { assessmentId: 'asm-1', dueDate: '2027-01-15' }, { uid: 'user-1' }, {}, true);
      expect(res.statusCode).toBe(404);
      expect(env.rows.get('assessments/asm-1')).toEqual(openAssessment);
    });
  });

  it('refuses an assessment id that is not a plain id', async () => {
    for (const assessmentId of ['', 'a/b', 'a b', '../x', 'x'.repeat(129)]) {
      const res = await call(seed(), { assessmentId, dueDate: '2027-01-15' });
      expect(res.statusCode, assessmentId).toBe(400);
    }
  });

  it('parses days against the UTC calendar', () => {
    expect(parseNewDueDay(' 2026-12-24 ', NOW)).toBe('2026-12-24');
    expect(earliestDueDay(new Date('2026-12-31T23:30:00.000Z'))).toBe('2027-01-01');
    expect(dueAtForDay('2027-01-15')).toBe('2027-01-15T12:00:00.000Z');
  });
});

describe('reminder queue ids after a due date change', () => {
  it('keeps the old id while the date was never moved and gets a new id for each revision', () => {
    expect(assessmentReminderQueueId('asm_1', 'before_3')).toBe('assessment-reminder_asm_1_before_3');
    expect(assessmentReminderQueueId('asm_1', 'before_3', 0, undefined)).toBe('assessment-reminder_asm_1_before_3');
    expect(assessmentReminderQueueId('asm_1', 'before_3', 0, 2)).toBe('assessment-reminder_asm_1_before_3_d2');
    expect(assessmentReminderQueueId('asm_1', 'before_3', 4, 2)).toBe('assessment-reminder_asm_1_before_3_d2_v4');
    for (const bad of [0, -1, 1.5, '2', '2x', null, {}, Number.NaN]) expect(dueRevisionSuffix(bad)).toBe('');
  });
});
