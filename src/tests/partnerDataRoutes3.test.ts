import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HttpError,
  handleEvidenceDownload,
  recordPartnerEvidenceDownload,
  type EvidenceDeps,
} from '../../server/lib/evidenceAccess';
import { handleOrgVendorTriage } from '../../server/lib/vendorTriageMutation';
import {
  WORKSPACE_REFUSED_MESSAGE,
  resolveCallerWorkspace,
  type CallerWorkspace,
} from '../../server/lib/partner/callerWorkspace';
import { encodeTrustMapKey } from '../lib/vendor/evidenceTrust';
import { activityAction } from '../lib/activityHistory';

/**
 * Partner workspaces, slice P2b data routes part 3 (#354): assigned partner
 * staff may save a vendor's risk rating for a client, and every evidence file
 * they open is written into the client's audit journal before a link exists.
 */

let switchBefore: string | undefined;
beforeEach(() => {
  switchBefore = process.env.PARTNER_WORKSPACES_ENABLED;
  process.env.PARTNER_WORKSPACES_ENABLED = 'true';
});
afterEach(() => {
  if (switchBefore === undefined) delete process.env.PARTNER_WORKSPACES_ENABLED;
  else process.env.PARTNER_WORKSPACES_ENABLED = switchBefore;
});

const PARTNER = 'partner-co';
const CLIENT = 'client-co';
const OTHER = 'other-co';
const UID = 'staff1';

type Rows = Map<string, Record<string, any>>;

function fakeDb(seed: Record<string, Record<string, any>>) {
  const rows: Rows = new Map(Object.entries(seed));
  const snap = (key: string) => {
    const data = rows.get(key);
    return { exists: Boolean(data), data: () => (data ? { ...data } : undefined) };
  };
  let duringTx: (() => void) | null = null;
  const order: string[] = [];
  const db: any = {
    collection: (name: string) => ({
      doc: (id: string) => ({ id, key: `${name}/${id}`, get: async () => snap(`${name}/${id}`) }),
    }),
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const writes: Array<() => void> = [];
      let first = true;
      const tx = {
        async get(ref: any) {
          if (first) {
            first = false;
            duringTx?.();
            duringTx = null;
          }
          order.push('read');
          return snap(ref.key);
        },
        create(ref: any, data: Record<string, unknown>) {
          order.push('write');
          writes.push(() => {
            if (rows.has(ref.key)) throw new Error('already exists');
            rows.set(ref.key, { ...data });
          });
        },
        set(ref: any, patch: Record<string, unknown>, opts?: { merge?: boolean }) {
          order.push('write');
          writes.push(() => rows.set(ref.key, opts?.merge ? { ...(rows.get(ref.key) || {}), ...patch } : { ...patch }));
        },
      };
      const result = await fn(tx);
      writes.forEach((w) => w());
      return result;
    },
  };
  return { db, rows, order, onNextTransaction: (fn: () => void) => (duringTx = fn) };
}

const membership = () => ({ uid: UID, organizationId: CLIENT, partnerOrgId: PARTNER, role: 'member', status: 'active' });
const link = () => ({ partnerOrgId: PARTNER, clientOrgId: CLIENT, status: 'active' });

const seed = (extra: Record<string, Record<string, any>> = {}) =>
  fakeDb({
    [`users/${UID}`]: { organizationId: PARTNER, role: 'admin', displayName: 'Pat Partner', email: 'pat@partner.example' },
    [`org_memberships/${UID}_${CLIENT}`]: membership(),
    [`partner_links/${PARTNER}_${CLIENT}`]: link(),
    'vendors/vendor-1': { organizationId: CLIENT, name: 'Vendor One' },
    'vendors/vendor-home': { organizationId: PARTNER, name: 'Own Vendor' },
    'vendors/vendor-other': { organizationId: OTHER, name: 'Elsewhere' },
    ...extra,
  });

const auditRows = (rows: Rows) =>
  [...rows.entries()].filter(([k]) => k.startsWith('audit_material_intents/')).map(([, v]) => v);

function mockRes() {
  const res: any = {
    statusCode: 200,
    body: null,
    status(n: number) {
      this.statusCode = n;
      return this;
    },
    json(b: unknown) {
      this.body = b;
      return this;
    },
  };
  return res;
}

const answers = {
  dataExposure: ['public'],
  accessLevel: 'none',
  businessCriticality: 'low',
  requirements: ['none'],
  reviewCadence: 'annual',
};

const triageReq = (vendorId: string, workspace?: string) =>
  ({
    headers: { authorization: 'Bearer t', ...(workspace ? { 'x-guardentra-workspace': workspace } : {}) },
    body: { vendorId, answers },
  }) as any;

const triageDeps = (db: any, enabled = true) => ({
  db,
  verifyIdToken: vi.fn(async () => ({ uid: UID, email: 'pat@partner.example' }) as any),
  now: () => new Date('2026-12-21T09:00:00.000Z'),
  partnerWorkspacesEnabled: () => enabled,
});

describe('vendor risk rating by partner staff', () => {
  it('saves the rating in the client with both companies in the audit entry and no address', async () => {
    const { db, rows, order } = seed();
    const res = mockRes();
    await handleOrgVendorTriage(triageReq('vendor-1', CLIENT), res, triageDeps(db));
    expect(res.statusCode).toBe(200);
    expect(rows.get('vendor_triage/vendor-1')).toMatchObject({ organizationId: CLIENT, vendorId: 'vendor-1', completedBy: UID });
    const audit = auditRows(rows);
    expect(audit).toHaveLength(1);
    expect(audit[0].envelope).toMatchObject({ tenantId: CLIENT, actorId: UID, eventType: 'triage.completed' });
    expect(audit[0].envelope.payload).toMatchObject({
      homeOrganizationId: PARTNER,
      actingOrganizationId: CLIENT,
      partnerOrgId: PARTNER,
    });
    expect(JSON.stringify([rows.get('vendor_triage/vendor-1'), audit])).not.toContain('@');
    // Firestore transactions: every read comes before the first write.
    expect(order.lastIndexOf('read')).toBeLessThan(order.indexOf('write'));
  });

  it('a partner rating always gets its own entry, even when the same answers were journalled before', async () => {
    const { db, rows } = seed({ 'users/member1': { organizationId: CLIENT, role: 'member' } });
    const { saveVendorTriageWithDurableAudit } = await import('../../server/lib/vendorTriageMutation');
    const other = { ...answers, businessCriticality: 'high' } as any;
    // A client member saves A, then B.
    await saveVendorTriageWithDurableAudit({ db, organizationId: CLIENT, actorId: 'member1', vendorId: 'vendor-1', answers: answers as any, now: new Date('2026-12-21T08:00:00.000Z') });
    await saveVendorTriageWithDurableAudit({ db, organizationId: CLIENT, actorId: 'member1', vendorId: 'vendor-1', answers: other, now: new Date('2026-12-21T08:10:00.000Z') });
    expect(auditRows(rows)).toHaveLength(2);

    // The partner person saves A again: the client's data changes, so an entry naming the partner must exist.
    const res = mockRes();
    await handleOrgVendorTriage(triageReq('vendor-1', CLIENT), res, triageDeps(db));
    expect(res.statusCode).toBe(200);
    expect(rows.get('vendor_triage/vendor-1')?.completedBy).toBe(UID);
    const partnerEntries = () => auditRows(rows).filter((a) => a.envelope.payload?.actingOrganizationId === CLIENT);
    expect(auditRows(rows)).toHaveLength(3);
    expect(partnerEntries()).toHaveLength(1);
    expect(partnerEntries()[0].envelope).toMatchObject({ tenantId: CLIENT, actorId: UID });
    expect(rows.get('vendor_triage/vendor-1')?.auditEventId).toBe(partnerEntries()[0].eventId);

    // An exact retry by the same person writes nothing new.
    const retry = mockRes();
    await handleOrgVendorTriage(triageReq('vendor-1', CLIENT), retry, triageDeps(db));
    expect(retry.statusCode).toBe(200);
    expect(retry.body.deduplicated).toBe(true);
    expect(auditRows(rows)).toHaveLength(3);

    // Member changes it to B, the partner person saves A once more: a second partner entry.
    await saveVendorTriageWithDurableAudit({ db, organizationId: CLIENT, actorId: 'member1', vendorId: 'vendor-1', answers: { ...other, reviewCadence: 'quarterly' }, now: new Date('2026-12-21T08:30:00.000Z') });
    const again = mockRes();
    await handleOrgVendorTriage(triageReq('vendor-1', CLIENT), again, { ...triageDeps(db), now: () => new Date('2026-12-21T09:30:00.000Z') });
    expect(again.statusCode).toBe(200);
    expect(partnerEntries()).toHaveLength(2);
    expect(rows.get('vendor_triage/vendor-1')?.completedBy).toBe(UID);

    // #406: a repeat of that save by the same person (a double click) adds no third entry and moves no date.
    const before = rows.get('vendor_triage/vendor-1');
    const repeat = mockRes();
    await handleOrgVendorTriage(triageReq('vendor-1', CLIENT), repeat, { ...triageDeps(db), now: () => new Date('2026-12-21T09:31:00.000Z') });
    expect(repeat.statusCode).toBe(200);
    expect(repeat.body.deduplicated).toBe(true);
    expect(partnerEntries()).toHaveLength(2);
    expect(rows.get('vendor_triage/vendor-1')?.completedAt).toBe(before?.completedAt);
  });

  it('a home rating keeps its exact audit payload and reads no partner record', async () => {
    const { db, rows } = seed();
    const res = mockRes();
    await handleOrgVendorTriage(triageReq('vendor-home'), res, triageDeps(db));
    expect(res.statusCode).toBe(200);
    expect(rows.get('vendor_triage/vendor-home')?.organizationId).toBe(PARTNER);
    expect(JSON.stringify(auditRows(rows))).not.toContain('actingOrganizationId');
  });

  it('refuses and writes nothing: no header, switch off, removed link or membership, other company, wrong vendor', async () => {
    const cases: Array<[string, string | undefined, boolean, (r: Rows) => void, number]> = [
      ['vendor-1', undefined, true, () => {}, 403],
      ['vendor-1', CLIENT, false, () => {}, 403],
      ['vendor-1', CLIENT, true, (r) => r.set(`partner_links/${PARTNER}_${CLIENT}`, { ...link(), status: 'removed' }), 403],
      ['vendor-1', CLIENT, true, (r) => r.delete(`org_memberships/${UID}_${CLIENT}`), 403],
      ['vendor-other', OTHER, true, () => {}, 403],
      ['vendor-other', CLIENT, true, () => {}, 403],
      ['vendor-home', CLIENT, true, () => {}, 403],
      ['vendor-1', 'a/b', true, () => {}, 403],
    ];
    for (const [vendorId, workspace, enabled, mutate, status] of cases) {
      const { db, rows } = seed();
      mutate(rows);
      const res = mockRes();
      await handleOrgVendorTriage(triageReq(vendorId, workspace), res, triageDeps(db, enabled));
      expect(res.statusCode, `${vendorId} ${workspace}`).toBe(status);
      expect([...rows.keys()].some((k) => k.startsWith('vendor_triage/'))).toBe(false);
      expect(auditRows(rows)).toHaveLength(0);
    }
  });

  it('stops the write when access is taken away between the check and the transaction', async () => {
    for (const revoke of [
      (r: Rows) => r.set(`org_memberships/${UID}_${CLIENT}`, { ...membership(), status: 'removed' }),
      (r: Rows) => r.set(`partner_links/${PARTNER}_${CLIENT}`, { ...link(), status: 'removed' }),
      (r: Rows) => r.set(`users/${UID}`, { organizationId: OTHER, role: 'admin' }),
    ]) {
      const { db, rows, onNextTransaction } = seed();
      onNextTransaction(() => revoke(rows));
      const res = mockRes();
      await handleOrgVendorTriage(triageReq('vendor-1', CLIENT), res, triageDeps(db));
      expect(res.statusCode).toBe(403);
      expect([...rows.keys()].some((k) => k.startsWith('vendor_triage/'))).toBe(false);
      expect(auditRows(rows)).toHaveLength(0);
    }
  });
});

const workspace: CallerWorkspace = {
  via: 'partner',
  organizationId: CLIENT,
  role: 'member',
  homeOrganizationId: PARTNER,
  partnerOrgId: PARTNER,
};
const download = { workspace, actorId: UID, assessmentId: 'asmA', storagePath: 'portal/asmA/secret-plan.pdf', generation: '7' };

describe('recordPartnerEvidenceDownload', () => {
  it('writes one entry into the client journal without the file name or path', async () => {
    const { db, rows, order } = seed();
    await recordPartnerEvidenceDownload(db, download, { now: new Date('2026-12-21T09:00:00.000Z') });
    const audit = auditRows(rows);
    expect(audit).toHaveLength(1);
    expect(audit[0].envelope).toMatchObject({
      tenantId: CLIENT,
      actorId: UID,
      eventType: 'evidence.partner_download',
      objectType: 'assessment',
      objectId: 'asmA',
    });
    expect(audit[0].envelope.payload).toMatchObject({
      generation: '7',
      homeOrganizationId: PARTNER,
      actingOrganizationId: CLIENT,
      partnerOrgId: PARTNER,
    });
    expect(String(audit[0].envelope.payload.fileRef)).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(audit)).not.toContain('secret-plan');
    expect(JSON.stringify(audit)).not.toContain('portal/');
    expect(order.lastIndexOf('read')).toBeLessThan(order.indexOf('write'));
  });

  it('two downloads at different times are two entries', async () => {
    const { db, rows } = seed();
    await recordPartnerEvidenceDownload(db, download, { now: new Date('2026-12-21T09:00:00.000Z') });
    await recordPartnerEvidenceDownload(db, download, { now: new Date('2026-12-21T09:00:01.000Z') });
    expect(auditRows(rows)).toHaveLength(2);
  });

  it('writes nothing and refuses when access is gone or the switch is off', async () => {
    for (const [mutate, enabled] of [
      [(r: Rows) => r.set(`org_memberships/${UID}_${CLIENT}`, { ...membership(), status: 'removed' }), true],
      [(r: Rows) => r.delete(`partner_links/${PARTNER}_${CLIENT}`), true],
      [(r: Rows) => r.set(`users/${UID}`, { organizationId: OTHER, role: 'admin' }), true],
      [() => {}, false],
    ] as Array<[(r: Rows) => void, boolean]>) {
      const { db, rows } = seed();
      mutate(rows);
      const attempt = recordPartnerEvidenceDownload(db, download, { enabled });
      await expect(attempt).rejects.toBeInstanceOf(HttpError);
      await expect(attempt).rejects.toMatchObject({ status: 403, message: WORKSPACE_REFUSED_MESSAGE });
      expect(auditRows(rows)).toHaveLength(0);
    }
  });

  it('does nothing for a home caller', async () => {
    const { db, rows } = seed();
    await recordPartnerEvidenceDownload(db, { ...download, workspace: { via: 'home', organizationId: PARTNER, role: 'admin', homeOrganizationId: PARTNER } });
    expect(auditRows(rows)).toHaveLength(0);
  });

  it('reads as plain words in the activity history', () => {
    expect(
      activityAction({ eventType: 'evidence.partner_download', detail: {}, actorType: 'user' } as any),
    ).toContain('opened an evidence file as partner staff');
  });
});

describe('evidence download: the journal entry comes before the link', () => {
  const deps = (overrides: Partial<EvidenceDeps>, user: Record<string, unknown> = { organizationId: PARTNER, role: 'admin' }) =>
    ({
      verifyIdToken: vi.fn(async () => ({ uid: UID }) as any),
      getUser: vi.fn(async () => user),
      resolveWorkspace: (args: any) =>
        resolveCallerWorkspace({
          ...args,
          enabled: true,
          loadMembership: async () => membership(),
          loadPartnerLink: async () => link(),
        }),
      getAssessment: vi.fn(async () => ({
        organizationId: CLIENT,
        evidenceTrustByStoragePath: {
          [encodeTrustMapKey('portal/asmA/a.pdf')]: { state: 'clean', storagePath: 'portal/asmA/a.pdf', generation: '1' },
        },
      })),
      getStorageMetadata: vi.fn(async () => ({ contentType: 'application/pdf', size: 10, generation: '1' })),
      signReadUrl: vi.fn(async () => 'https://signed.example/tmp'),
      ...overrides,
    }) as unknown as EvidenceDeps;
  const req = (ws?: string) =>
    ({
      headers: { authorization: 'Bearer t', ...(ws ? { 'x-guardentra-workspace': ws } : {}) },
      body: {},
      query: { assessmentId: 'asmA', storagePath: 'portal/asmA/a.pdf' },
    }) as any;

  it('records first, then signs', async () => {
    const calls: string[] = [];
    const d = deps({
      recordPartnerDownload: vi.fn(async () => void calls.push('record')),
      signReadUrl: vi.fn(async () => (calls.push('sign'), 'https://signed.example/tmp')),
    });
    const res = mockRes();
    await handleEvidenceDownload(req(CLIENT), res, d, 'org');
    expect(res.statusCode).toBe(200);
    expect(calls).toEqual(['record', 'sign']);
    expect(d.recordPartnerDownload).toHaveBeenCalledWith({
      workspace: expect.objectContaining({ via: 'partner', organizationId: CLIENT }),
      actorId: UID,
      assessmentId: 'asmA',
      storagePath: 'portal/asmA/a.pdf',
      generation: '1',
    });
  });

  it('no link when the entry cannot be written or no recorder is wired', async () => {
    for (const recordPartnerDownload of [
      vi.fn(async () => {
        throw new Error('journal down');
      }),
      undefined,
    ]) {
      const d = deps({ recordPartnerDownload });
      const res = mockRes();
      await handleEvidenceDownload(req(CLIENT), res, d, 'org');
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      expect(d.signReadUrl).not.toHaveBeenCalled();
      expect(JSON.stringify(res.body)).not.toContain('signed.example');
    }
  });

  it('a member of the owning company downloads as before, with no journal entry', async () => {
    const recordPartnerDownload = vi.fn();
    const d = deps({ recordPartnerDownload }, { organizationId: CLIENT, role: 'member' });
    const res = mockRes();
    await handleEvidenceDownload(req(), res, d, 'org');
    expect(res.statusCode).toBe(200);
    expect(recordPartnerDownload).not.toHaveBeenCalled();
    expect(d.signReadUrl).toHaveBeenCalledTimes(1);
  });
});
