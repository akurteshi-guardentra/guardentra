import { describe, expect, it, vi } from 'vitest';
import {
  handleOrgVendorTriage,
  parseTriageAnswers,
  saveVendorTriageWithDurableAudit,
} from '../../server/lib/vendorTriageMutation';

function fakeDb(seed: Record<string, Record<string, unknown>>) {
  const rows = new Map(Object.entries(seed));

  function ref(collection: string, id: string) {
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
    };
  }

  const db: any = {
    collection(name: string) {
      return {
        doc(id: string) {
          return ref(name, id);
        },
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const writes: Array<() => void> = [];
      const tx = {
        async get(target: any) {
          const data = rows.get(target.key);
          return {
            exists: Boolean(data),
            data: () => (data ? { ...data } : undefined),
            id: target.id,
          };
        },
        create(target: any, data: Record<string, unknown>) {
          writes.push(() => {
            if (rows.has(target.key)) throw new Error('already exists');
            rows.set(target.key, { ...data });
          });
        },
        set(target: any, patch: Record<string, unknown>, opts?: { merge?: boolean }) {
          writes.push(() => {
            const current = rows.get(target.key) || {};
            rows.set(target.key, opts?.merge ? { ...current, ...patch } : { ...patch });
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

const answers = {
  dataExposure: ['personal'],
  accessLevel: 'user',
  businessCriticality: 'high',
  requirements: ['soc2_customers'],
  reviewCadence: 'semi_annual',
} as const;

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

describe('#168 server-authoritative FastTrack triage', () => {
  it('normalizes and validates the five authoritative signals', () => {
    const parsed = parseTriageAnswers({
      ...answers,
      dataExposure: ['personal', 'personal'],
      requirements: ['soc2_customers'],
    });
    expect(parsed.dataExposure).toEqual(['personal']);
    expect(parsed.reviewCadence).toBe('semi_annual');
    expect(() =>
      parseTriageAnswers({ ...answers, accessLevel: 'root-everywhere' }),
    ).toThrow('accessLevel is invalid');
  });

  it('commits triage, vendor review date and durable audit intent atomically', async () => {
    const { db, rows } = fakeDb({
      'users/user-1': { organizationId: 'org-1', role: 'admin' },
      'vendors/vendor-1': { organizationId: 'org-1', name: 'Vendor One' },
    });

    const result = await saveVendorTriageWithDurableAudit({
      db,
      organizationId: 'org-1',
      actorId: 'user-1',
      vendorId: 'vendor-1',
      answers: parseTriageAnswers(answers),
      now: new Date('2026-10-08T00:00:00.000Z'),
    });

    expect(result.deduplicated).toBe(false);
    expect(result.recommendation.tier).toBe('Standard');
    expect(rows.get('vendor_triage/vendor-1')).toMatchObject({
      organizationId: 'org-1',
      vendorId: 'vendor-1',
      tier: 'Standard',
      completedBy: 'user-1',
    });
    expect(rows.get('vendors/vendor-1')?.nextReviewAt).toBeTruthy();

    const audits = [...rows.entries()].filter(([key]) =>
      key.startsWith('audit_material_intents/'),
    );
    expect(audits).toHaveLength(1);
    expect((audits[0][1] as any).envelope).toMatchObject({
      tenantId: 'org-1',
      eventType: 'triage.completed',
      objectType: 'vendor',
      objectId: 'vendor-1',
    });
  });

  it('retries the same normalized triage without a second audit or timestamp mutation', async () => {
    const { db, rows } = fakeDb({
      'users/user-1': { organizationId: 'org-1', role: 'admin' },
      'vendors/vendor-1': { organizationId: 'org-1', name: 'Vendor One' },
    });
    const normalized = parseTriageAnswers(answers);

    const first = await saveVendorTriageWithDurableAudit({
      db,
      organizationId: 'org-1',
      actorId: 'user-1',
      vendorId: 'vendor-1',
      answers: normalized,
      now: new Date('2026-10-08T00:00:00.000Z'),
    });
    const second = await saveVendorTriageWithDurableAudit({
      db,
      organizationId: 'org-1',
      actorId: 'user-1',
      vendorId: 'vendor-1',
      answers: normalized,
      now: new Date('2026-10-09T00:00:00.000Z'),
    });

    expect(second.deduplicated).toBe(true);
    expect(second.completedAt).toBe(first.completedAt);
    expect(
      [...rows.keys()].filter((key) => key.startsWith('audit_material_intents/')),
    ).toHaveLength(1);
    expect(rows.get('vendor_triage/vendor-1')?.completedAt).toBe(
      '2026-10-08T00:00:00.000Z',
    );
  });

  it('records the return to an earlier rating (A, B, A), and keeps exact retries silent (#406)', async () => {
    const { db, rows } = fakeDb({
      'users/user-1': { organizationId: 'org-1', role: 'admin' },
      'users/user-2': { organizationId: 'org-1', role: 'member' },
      'vendors/vendor-1': { organizationId: 'org-1', name: 'Vendor One' },
    });
    const a = parseTriageAnswers(answers);
    const b = parseTriageAnswers({ ...answers, businessCriticality: 'low' });
    const journal = () =>
      [...rows.entries()].filter(([key]) => key.startsWith('audit_material_intents/')).map(([, row]) => row as any);
    const save = (actorId: string, value: typeof a, at: string) =>
      saveVendorTriageWithDurableAudit({ db, organizationId: 'org-1', actorId, vendorId: 'vendor-1', answers: value, now: new Date(at) });

    await save('user-1', a, '2026-12-01T00:00:00.000Z');
    await save('user-1', b, '2026-12-02T00:00:00.000Z');
    expect(journal()).toHaveLength(2);

    // Back to A, by someone else: the stored rating changes, so the trail must say so.
    const back = await save('user-2', a, '2026-12-03T00:00:00.000Z');
    expect(back.deduplicated).toBe(false);
    expect(back.completedAt).toBe('2026-12-03T00:00:00.000Z');
    expect(journal()).toHaveLength(3);
    const entry = journal().find((row) => row.envelope.actorId === 'user-2');
    expect(entry.envelope).toMatchObject({ eventType: 'triage.completed', tenantId: 'org-1', objectId: 'vendor-1', createdAt: '2026-12-03T00:00:00.000Z' });
    expect(entry.envelope.payload.businessCriticality).toBe(a.businessCriticality);
    expect(rows.get('vendor_triage/vendor-1')).toMatchObject({ completedBy: 'user-2', auditEventId: entry.eventId });
    expect(new Set(journal().map((row) => row.eventId)).size).toBe(3);

    // The same answers again, a double click or a later repeat: nothing new, nothing moves.
    const retry = await save('user-2', a, '2026-12-04T00:00:00.000Z');
    expect(retry.deduplicated).toBe(true);
    expect(retry.completedAt).toBe('2026-12-03T00:00:00.000Z');
    expect(journal()).toHaveLength(3);
    expect(rows.get('vendor_triage/vendor-1')?.completedAt).toBe('2026-12-03T00:00:00.000Z');

    // And on to B again: a fourth entry.
    await save('user-1', b, '2026-12-05T00:00:00.000Z');
    expect(journal()).toHaveLength(4);
    expect(rows.get('vendor_triage/vendor-1')?.completedBy).toBe('user-1');

    // The first save's id is on record twice over by now: A once more still gets its own entry.
    const third = await save('user-1', a, '2026-12-06T00:00:00.000Z');
    expect(third.deduplicated).toBe(false);
    expect(journal()).toHaveLength(5);
    expect(rows.get('vendor_triage/vendor-1')?.answers).toEqual(a);
  });

  it('fails closed on a cross-tenant vendor before writing triage or audit state', async () => {
    const { db, rows } = fakeDb({
      'users/user-1': { organizationId: 'org-1', role: 'admin' },
      'vendors/vendor-1': { organizationId: 'org-2', name: 'Other Tenant' },
    });

    await expect(
      saveVendorTriageWithDurableAudit({
        db,
        organizationId: 'org-1',
        actorId: 'user-1',
        vendorId: 'vendor-1',
        answers: parseTriageAnswers(answers),
      }),
    ).rejects.toMatchObject({ status: 403, code: 'cross_tenant_vendor' });

    expect(rows.has('vendor_triage/vendor-1')).toBe(false);
    expect(
      [...rows.keys()].some((key) => key.startsWith('audit_material_intents/')),
    ).toBe(false);
  });

  it('derives tenant and recommendation server-side through the HTTP handler', async () => {
    const { db } = fakeDb({
      'users/user-1': {
        organizationId: 'org-1',
        role: 'member',
        email: 'member@example.com',
      },
      'vendors/vendor-1': { organizationId: 'org-1', name: 'Vendor One' },
    });
    const res = mockRes();

    await handleOrgVendorTriage(
      {
        headers: { authorization: 'Bearer good' },
        body: {
          vendorId: 'vendor-1',
          answers,
          tier: 'Enhanced',
          frameworks: ['hipaa'],
        },
      } as any,
      res,
      {
        db,
        verifyIdToken: vi.fn(async () => ({ uid: 'user-1' } as any)),
        now: () => new Date('2026-10-08T00:00:00.000Z'),
      },
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.recommendation.tier).toBe('Standard');
    expect(res.body.recommendation.frameworks).not.toEqual(['hipaa']);
  });

  it('rejects an unclaimed invite seat before triage or audit writes', async () => {
    const { db, rows } = fakeDb({
      'users/user-1': { organizationId: 'org-1', role: 'member', seatCountApplied: false },
      'vendors/vendor-1': { organizationId: 'org-1', name: 'Vendor One' },
    });
    const res = mockRes();

    await handleOrgVendorTriage(
      {
        headers: { authorization: 'Bearer good' },
        body: { vendorId: 'vendor-1', answers },
      } as any,
      res,
      {
        db,
        verifyIdToken: vi.fn(async () => ({ uid: 'user-1' } as any)),
      },
    );

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('seat_unclaimed');
    expect(rows.has('vendor_triage/vendor-1')).toBe(false);
    expect([...rows.keys()].some((key) => key.startsWith('audit_material_intents/'))).toBe(false);
  });
});
