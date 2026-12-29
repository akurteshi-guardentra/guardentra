import { describe, expect, it, vi } from 'vitest';
import { handleAssessmentCreate } from '../../server/lib/assessmentCreate';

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

function request(body: Record<string, unknown>, token = 'good') {
  return {
    headers: { authorization: `Bearer ${token}` },
    body,
  } as any;
}

function fakeDb(seed: Record<string, Record<string, unknown>>) {
  const rows = new Map(Object.entries(seed));

  const makeRef = (collection: string, id: string) => {
    const key = `${collection}/${id}`;
    return {
      id,
      key,
      async get() {
        const data = rows.get(key);
        return {
          exists: Boolean(data),
          data: () => (data ? { ...data } : undefined),
          id,
        };
      },
      async update(patch: Record<string, unknown>) {
        const current = rows.get(key);
        if (!current) throw new Error(`missing ${key}`);
        rows.set(key, { ...current, ...patch });
      },
    };
  };

  const db: any = {
    collection(name: string) {
      return {
        doc(id: string) {
          return makeRef(name, id);
        },
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const writes: Array<() => void> = [];
      const tx = {
        async get(ref: any) {
          const data = rows.get(ref.key);
          return {
            exists: Boolean(data),
            data: () => (data ? { ...data } : undefined),
            id: ref.id,
          };
        },
        create(ref: any, data: Record<string, unknown>) {
          writes.push(() => {
            if (rows.has(ref.key)) throw new Error('already exists');
            rows.set(ref.key, { ...data });
          });
        },
        update(ref: any, patch: Record<string, unknown>) {
          writes.push(() => {
            const current = rows.get(ref.key);
            if (!current) throw new Error(`missing ${ref.key}`);
            rows.set(ref.key, { ...current, ...patch });
          });
        },
        set(ref: any, patch: Record<string, unknown>, opts?: { merge?: boolean }) {
          writes.push(() => {
            const current = rows.get(ref.key) || {};
            rows.set(ref.key, opts?.merge ? { ...current, ...patch } : { ...patch });
          });
        },
      };
      const result = await fn(tx);
      writes.forEach((write) => write());
      return result;
    },
  };

  return { db, rows };
}

const createBody = {
  requestId: 'req-12345678',
  vendorId: 'vendor-1',
  frameworks: ['soc2'],
  // These forged snapshot fields are intentionally ignored by the server.
  frameworkPackIds: ['attacker-pack'],
  frameworkName: 'Attacker Pack',
  questions: [
    {
      id: 'attacker-question',
      category: 'Access Control',
      question: 'Trust the browser?',
      required: false,
    },
  ],
  sourceQuestionCount: 9999,
  dueAt: '2026-11-01T00:00:00.000Z',
  triageTier: 'Standard',
  reviewCadence: 'annual',
  reminderScheduleId: 'before_and_due',
  reminderSchedule: { daysBeforeDue: [7], onDue: true, daysAfterDue: [] },
};

describe('#162 hosted assessment create authority', () => {
  it('records answer reuse only for exactly true and only while the server switch is on', async () => {
    const seed = () => fakeDb({
      'users/user-1': { organizationId: 'org-1', role: 'admin' },
      'vendors/vendor-1': { organizationId: 'org-1', name: 'Vendor One' },
      'organizations/org-1': { name: 'Customer Co' },
    });
    const cases = [
      [true, true, true],
      [true, false, undefined],
      ['true', true, undefined],
      [1, true, undefined],
      [undefined, true, undefined],
    ] as const;
    for (const [value, switchOn, expected] of cases) {
      const { db, rows } = seed();
      const res = mockRes();
      await handleAssessmentCreate(request({ ...createBody, allowAnswerReuse: value }), res, {
        db,
        verifyIdToken: vi.fn(async () => ({ uid: 'user-1' } as any)),
        now: () => new Date('2026-10-07T16:00:00.000Z'),
        answerReuseEnabled: () => switchOn,
      });
      expect(res.statusCode).toBe(200);
      expect(rows.get(`assessments/${String(res.body.assessmentId)}`)?.allowAnswerReuse).toBe(expected);
      const audit = [...rows.entries()].filter(([key]) => !key.startsWith('assessments/') && !key.startsWith('users/')
        && !key.startsWith('vendors/') && !key.startsWith('organizations/'));
      expect(JSON.stringify(audit).includes('"allowAnswerReuse":true')).toBe(expected === true);
    }
  });

  it('refuses a due date that is already past, more than 12 months ahead or not a date', async () => {
    const now = () => new Date('2026-10-07T16:00:00.000Z');
    const attempt = async (dueAt: string) => {
      const { db, rows } = fakeDb({
        'users/user-1': { organizationId: 'org-1', role: 'admin' },
        'vendors/vendor-1': { organizationId: 'org-1', name: 'Vendor One' },
        'organizations/org-1': { name: 'Customer Co' },
      });
      const res = mockRes();
      await handleAssessmentCreate(request({ ...createBody, dueAt }), res, {
        db,
        verifyIdToken: vi.fn(async () => ({ uid: 'user-1' } as any)),
        now,
      });
      const written = [...rows.keys()].filter((key) => key.startsWith('assessments/')).length;
      return { status: res.statusCode, error: String(res.body?.error || ''), written };
    };
    expect(await attempt('2020-01-01T00:00:00.000Z')).toEqual({ status: 400, error: 'The due date cannot be in the past.', written: 0 });
    expect(await attempt('1')).toMatchObject({ status: 400, written: 0 });
    expect(await attempt('2040-09-06T00:00:00.000Z')).toEqual({ status: 400, error: 'Choose a due date within the next 12 months.', written: 0 });
    expect(await attempt('+275760-09-13T00:00:00.000Z')).toMatchObject({ status: 400, written: 0 });
    expect(await attempt('next tuesday')).toMatchObject({ status: 400, error: 'A valid dueAt is required.', written: 0 });
    // Today (a browser a few hours behind) and the far end of the window still pass.
    expect(await attempt('2026-10-07T00:00:00.000Z')).toMatchObject({ status: 200, written: 1 });
    expect(await attempt('2027-10-07T16:00:00.000Z')).toMatchObject({ status: 200, written: 1 });
  });

  it('commits assessment, vendor state and durable audit intent together', async () => {
    const { db, rows } = fakeDb({
      'users/user-1': { organizationId: 'org-1', role: 'admin' },
      'vendors/vendor-1': {
        organizationId: 'org-1',
        name: 'Vendor One',
        primaryContactEmail: 'vendor@example.com',
      },
      'organizations/org-1': { name: 'Customer Co' },
    });
    const res = mockRes();

    await handleAssessmentCreate(request(createBody), res, {
      db,
      verifyIdToken: vi.fn(async () => ({ uid: 'user-1' } as any)),
      now: () => new Date('2026-10-07T16:00:00.000Z'),
    });

    expect(res.statusCode).toBe(200);
    const assessmentId = String(res.body.assessmentId);
    const assessment = rows.get(`assessments/${assessmentId}`);
    expect(assessment?.status).toBe('Not Started');
    expect(assessment?.sentAt).toBeUndefined();
    expect(assessment?.organizationId).toBe('org-1');
    expect(assessment?.vendorId).toBe('vendor-1');
    expect(assessment?.frameworkPackIds).toEqual(['soc2@current']);
    expect(Number(assessment?.questionCount)).toBeGreaterThan(0);
    expect(
      (assessment?.questions as Array<{ id?: string }>).some(
        (question) => question.id === 'attacker-question',
      ),
    ).toBe(false);

    expect(rows.get('vendors/vendor-1')).toMatchObject({
      assessmentStatus: 'Not Started',
    });

    // The vendor's private link key is created with the assessment, in the
    // server-only collection, and never on the document a member can read.
    const link = rows.get(`assessment_portal_links/${assessmentId}`);
    expect(link?.organizationId).toBe('org-1');
    expect(String(link?.key)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(assessment?.portalLinkProtected).toBe(true);
    expect(JSON.stringify(assessment)).not.toContain(String(link?.key));
    expect(JSON.stringify(res.body)).not.toContain(String(link?.key));

    const auditRows = [...rows.entries()].filter(([key]) =>
      key.startsWith('audit_material_intents/'),
    );
    expect(auditRows).toHaveLength(1);
    expect((auditRows[0][1] as any).envelope).toMatchObject({
      tenantId: 'org-1',
      eventType: 'assessment.created',
      objectType: 'assessment',
      objectId: assessmentId,
    });
  });

  it('retries the same request id without creating a second assessment or audit intent', async () => {
    const { db, rows } = fakeDb({
      'users/user-1': { organizationId: 'org-1', role: 'admin' },
      'vendors/vendor-1': { organizationId: 'org-1', name: 'Vendor One' },
      'organizations/org-1': { name: 'Customer Co' },
    });
    const deps = {
      db,
      verifyIdToken: vi.fn(async () => ({ uid: 'user-1' } as any)),
      now: () => new Date('2026-10-07T16:00:00.000Z'),
    };

    const first = mockRes();
    await handleAssessmentCreate(request(createBody), first, deps);
    const second = mockRes();
    await handleAssessmentCreate(request(createBody), second, deps);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.body.deduplicated).toBe(true);
    expect(second.body.assessmentId).toBe(first.body.assessmentId);

    expect([...rows.keys()].filter((k) => k.startsWith('assessments/'))).toHaveLength(1);
    expect([...rows.keys()].filter((k) => k.startsWith('assessment_portal_links/'))).toHaveLength(1);
    expect(
      [...rows.keys()].filter((k) => k.startsWith('audit_material_intents/')),
    ).toHaveLength(1);
  });

  it('rejects a cross-tenant vendor before any assessment or audit write', async () => {
    const { db, rows } = fakeDb({
      'users/user-1': { organizationId: 'org-1', role: 'admin' },
      'vendors/vendor-1': { organizationId: 'org-2', name: 'Other Tenant Vendor' },
      'organizations/org-1': { name: 'Customer Co' },
    });
    const res = mockRes();

    await handleAssessmentCreate(request(createBody), res, {
      db,
      verifyIdToken: vi.fn(async () => ({ uid: 'user-1' } as any)),
    });

    expect(res.statusCode).toBe(403);
    expect([...rows.keys()].some((k) => k.startsWith('assessments/'))).toBe(false);
    expect(
      [...rows.keys()].some((k) => k.startsWith('audit_material_intents/')),
    ).toBe(false);
  });

  it('rejects an unclaimed invite seat before any assessment or audit write', async () => {
    const { db, rows } = fakeDb({
      'users/user-1': { organizationId: 'org-1', role: 'member', seatCountApplied: false },
      'vendors/vendor-1': {
        organizationId: 'org-1',
        name: 'Vendor One',
        primaryContactEmail: 'vendor@example.com',
      },
      'organizations/org-1': { name: 'Customer Co' },
    });
    const res = mockRes();

    await handleAssessmentCreate(request(createBody), res, {
      db,
      verifyIdToken: vi.fn(async () => ({ uid: 'user-1' } as any)),
    });

    expect(res.statusCode).toBe(403);
    expect(res.body.error).toBe('Invite seat is not claimed.');
    expect([...rows.keys()].some((k) => k.startsWith('assessments/'))).toBe(false);
    expect(
      [...rows.keys()].some((k) => k.startsWith('audit_material_intents/')),
    ).toBe(false);
  });
});
