import { describe, expect, it, vi } from 'vitest';
import {
  WORKSPACE_REFUSED_MESSAGE,
  WorkspaceRefusedError,
  actingAuditFields,
  requestedWorkspaceId,
  resolveCallerWorkspace,
  type CallerWorkspace,
} from '../../server/lib/partner/callerWorkspace';
import {
  createVendorWithDurableAudit,
  handleOrgVendorArchive,
  handleOrgVendorCreate,
  type VendorCreateInput,
  type VendorMutationDeps,
} from '../../server/lib/vendorMutation';
import { handleAssessmentCreate } from '../../server/lib/assessmentCreate';

/**
 * Partner workspaces, slice P2b data routes (#354): partner staff may add a
 * vendor and start an assessment in a client that accepted their company and
 * to which they are assigned. Everything else stays closed.
 */

type Rows = Map<string, Record<string, any>>;

function fakeDb(seed: Record<string, Record<string, any>>) {
  const rows: Rows = new Map(Object.entries(seed));
  const snap = (key: string, id: string) => {
    const data = rows.get(key);
    return { exists: Boolean(data), data: () => (data ? { ...data } : undefined), id };
  };
  const makeRef = (collection: string, id: string) => {
    const key = `${collection}/${id}`;
    return { id, key, collection, get: async () => snap(key, id) };
  };
  /** Runs once after the transaction's first read, to model a change made meanwhile. */
  let duringTx: (() => void) | null = null;
  const db: any = {
    collection: (name: string) => ({ doc: (id: string) => makeRef(name, id) }),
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
          return snap(ref.key, ref.id);
        },
        create(ref: any, data: Record<string, unknown>) {
          writes.push(() => {
            if (rows.has(ref.key)) throw new Error('already exists');
            rows.set(ref.key, { ...data });
          });
        },
        update(ref: any, patch: Record<string, unknown>) {
          writes.push(() => rows.set(ref.key, { ...(rows.get(ref.key) || {}), ...patch }));
        },
        set(ref: any, patch: Record<string, unknown>, opts?: { merge?: boolean }) {
          writes.push(() =>
            rows.set(ref.key, opts?.merge ? { ...(rows.get(ref.key) || {}), ...patch } : { ...patch }),
          );
        },
      };
      const result = await fn(tx);
      writes.forEach((write) => write());
      return result;
    },
  };
  return { db, rows, onNextTransaction: (fn: () => void) => (duringTx = fn) };
}

const PARTNER = 'partner-co';
const CLIENT = 'client-co';
const OTHER = 'other-co';
const UID = 'staff1';

const membership = () => ({
  uid: UID,
  organizationId: CLIENT,
  partnerOrgId: PARTNER,
  role: 'member',
  status: 'active',
});
const link = () => ({ partnerOrgId: PARTNER, clientOrgId: CLIENT, status: 'active' });

function seed(extra: Record<string, Record<string, any>> = {}) {
  return fakeDb({
    [`users/${UID}`]: { organizationId: PARTNER, role: 'admin', displayName: 'Pat Partner' },
    [`organizations/${PARTNER}`]: { name: 'Partner Co', vendorCount: 0 },
    [`organizations/${CLIENT}`]: { name: 'Client Co', vendorCount: 0, planId: 'growth', subscriptionStatus: 'active' },
    [`organizations/${OTHER}`]: { name: 'Other Co', vendorCount: 0 },
    [`org_memberships/${UID}_${CLIENT}`]: membership(),
    [`partner_links/${PARTNER}_${CLIENT}`]: link(),
    ...extra,
  });
}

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

const loaders = (rows: Rows) => ({
  loadMembership: vi.fn(async (id: string) => rows.get(`org_memberships/${id}`) ?? null),
  loadPartnerLink: vi.fn(async (id: string) => rows.get(`partner_links/${id}`) ?? null),
});

const auditRows = (rows: Rows) =>
  [...rows.entries()].filter(([key]) => key.startsWith('audit_material_intents/')).map(([, v]) => v);

describe('requestedWorkspaceId', () => {
  it('reads one plain id and treats a missing or blank header as "own organization"', () => {
    expect(requestedWorkspaceId({ headers: {} })).toBe('');
    expect(requestedWorkspaceId({ headers: { 'x-guardentra-workspace': '  ' } })).toBe('');
    expect(requestedWorkspaceId({ headers: { 'x-guardentra-workspace': ` ${CLIENT} ` } })).toBe(CLIENT);
  });

  it('refuses a repeated header and anything that is not a plain id', () => {
    for (const bad of [[CLIENT, OTHER], 'a/b', 'a_b', '../x', 'a b', 'x'.repeat(129)]) {
      expect(() => requestedWorkspaceId({ headers: { 'x-guardentra-workspace': bad as any } })).toThrow(
        WorkspaceRefusedError,
      );
    }
  });
});

describe('resolveCallerWorkspace', () => {
  const user = { organizationId: PARTNER, role: 'admin' };

  it('home path reads nothing and keeps the home role, switch on or off', async () => {
    const { rows } = seed();
    for (const requested of ['', PARTNER]) {
      for (const enabled of [true, false]) {
        const l = loaders(rows);
        const ws = await resolveCallerWorkspace({ uid: UID, user, requestedOrganizationId: requested, enabled, ...l });
        expect(ws).toEqual({ via: 'home', organizationId: PARTNER, role: 'admin', homeOrganizationId: PARTNER });
        expect(l.loadMembership).not.toHaveBeenCalled();
        expect(l.loadPartnerLink).not.toHaveBeenCalled();
        expect(actingAuditFields(ws)).toEqual({});
      }
    }
  });

  it('assigned staff act in the client as a plain member, whatever their role at home', async () => {
    const { rows } = seed();
    const ws = await resolveCallerWorkspace({ uid: UID, user, requestedOrganizationId: CLIENT, enabled: true, ...loaders(rows) });
    expect(ws).toEqual({
      via: 'partner',
      organizationId: CLIENT,
      role: 'member',
      homeOrganizationId: PARTNER,
      partnerOrgId: PARTNER,
    });
    expect(actingAuditFields(ws)).toEqual({
      homeOrganizationId: PARTNER,
      actingOrganizationId: CLIENT,
      partnerOrgId: PARTNER,
    });
  });

  it('never falls back to the home organization when another one was named', async () => {
    const cases: Array<[string, (rows: Rows) => void, Record<string, unknown>?, boolean?]> = [
      ['switch off', () => {}, undefined, false],
      ['no membership', (r) => r.delete(`org_memberships/${UID}_${CLIENT}`)],
      ['membership removed', (r) => r.set(`org_memberships/${UID}_${CLIENT}`, { ...membership(), status: 'removed' })],
      ['membership of another person', (r) => r.set(`org_memberships/${UID}_${CLIENT}`, { ...membership(), uid: 'someone' })],
      ['membership via another partner', (r) => r.set(`org_memberships/${UID}_${CLIENT}`, { ...membership(), partnerOrgId: OTHER })],
      ['membership with admin role', (r) => r.set(`org_memberships/${UID}_${CLIENT}`, { ...membership(), role: 'admin' })],
      ['no link', (r) => r.delete(`partner_links/${PARTNER}_${CLIENT}`)],
      ['link removed by the client', (r) => r.set(`partner_links/${PARTNER}_${CLIENT}`, { ...link(), status: 'removed' })],
      ['link for another client', (r) => r.set(`partner_links/${PARTNER}_${CLIENT}`, { ...link(), clientOrgId: OTHER })],
      ['unassigned organization', () => {}, undefined, true],
      ['home role viewer', () => {}, { organizationId: PARTNER, role: 'viewer' }],
      ['unclaimed invite seat', () => {}, { organizationId: PARTNER, role: 'member', seatCountApplied: false }],
      ['no home organization', () => {}, { role: 'admin' }],
    ];
    for (const [name, mutate, altUser, enabled] of cases) {
      const { rows } = seed();
      mutate(rows);
      const requested = name === 'unassigned organization' ? OTHER : CLIENT;
      const attempt = resolveCallerWorkspace({
        uid: UID,
        user: altUser ?? user,
        requestedOrganizationId: requested,
        enabled: enabled ?? true,
        ...loaders(rows),
      });
      await expect(attempt, name).rejects.toBeInstanceOf(WorkspaceRefusedError);
      await expect(attempt, name).rejects.toMatchObject({ status: 403, message: WORKSPACE_REFUSED_MESSAGE });
    }
  });

  it('a failed read refuses instead of allowing', async () => {
    await expect(
      resolveCallerWorkspace({
        uid: UID,
        user,
        requestedOrganizationId: CLIENT,
        enabled: true,
        loadMembership: async () => {
          throw new Error('firestore down');
        },
        loadPartnerLink: async () => link(),
      }),
    ).rejects.toThrow('firestore down');
  });
});

const vendor: VendorCreateInput = {
  name: 'Acme Cloud',
  category: 'SaaS',
  criticality: 'High',
  primaryContactName: 'Vera',
  primaryContactEmail: 'vendor@example.com',
  source: 'create',
};

function vendorDeps(db: any, rows: Rows, enabled = true): VendorMutationDeps {
  return {
    verifyIdToken: vi.fn(async () => ({ uid: UID, email: 'staff@example.test' }) as any),
    getUser: vi.fn(async (uid: string) => rows.get(`users/${uid}`) ?? null),
    resolveWorkspace: (args) => resolveCallerWorkspace({ ...args, enabled, ...loaders(rows) }),
    createVendor: (args) => createVendorWithDurableAudit({ db, ...args, nowIso: '2026-12-21T02:00:00.000Z' }),
    archiveVendor: vi.fn(async () => ({ vendorId: 'x', alreadyArchived: false })),
  };
}

const vendorReq = (workspace?: string, body: Record<string, unknown> = vendor) =>
  ({
    headers: { authorization: 'Bearer t', ...(workspace ? { 'x-guardentra-workspace': workspace } : {}) },
    body,
  }) as any;

describe('vendor create by partner staff', () => {
  // assertWorkspaceStillAllowed reads PARTNER_WORKSPACES_ENABLED inside the transaction.
  const withSwitch = async (value: string | undefined, fn: () => Promise<void>) => {
    const before = process.env.PARTNER_WORKSPACES_ENABLED;
    if (value === undefined) delete process.env.PARTNER_WORKSPACES_ENABLED;
    else process.env.PARTNER_WORKSPACES_ENABLED = value;
    try {
      await fn();
    } finally {
      if (before === undefined) delete process.env.PARTNER_WORKSPACES_ENABLED;
      else process.env.PARTNER_WORKSPACES_ENABLED = before;
    }
  };

  it('writes the vendor into the client, counts it on the client plan and names both companies in the audit entry', async () => {
    await withSwitch('true', async () => {
      const { db, rows } = seed();
      const res = mockRes();
      await handleOrgVendorCreate(vendorReq(CLIENT), res, vendorDeps(db, rows));
      expect(res.statusCode).toBe(200);
      const created = rows.get(`vendors/${res.body.vendorId}`);
      expect(created).toMatchObject({ organizationId: CLIENT, name: 'Acme Cloud', ownerName: 'Pat Partner (partner staff)' });
      expect(rows.get(`organizations/${CLIENT}`)?.vendorCount).toBe(1);
      expect(rows.get(`organizations/${PARTNER}`)?.vendorCount).toBe(0);
      const audit = auditRows(rows);
      expect(audit).toHaveLength(1);
      expect(JSON.stringify(audit[0])).toContain(`"tenantId":"${CLIENT}"`);
      expect(JSON.stringify(audit[0])).toContain(`"homeOrganizationId":"${PARTNER}"`);
      expect(JSON.stringify(audit[0])).toContain(`"actingOrganizationId":"${CLIENT}"`);
      expect(JSON.stringify(audit[0])).not.toContain(`"tenantId":"${PARTNER}"`);
    });
  });

  it('without the header the vendor goes to the home organization and the audit entry is unchanged', async () => {
    await withSwitch('true', async () => {
      const { db, rows } = seed();
      const res = mockRes();
      await handleOrgVendorCreate(vendorReq(), res, vendorDeps(db, rows));
      expect(res.statusCode).toBe(200);
      expect(rows.get(`vendors/${res.body.vendorId}`)?.organizationId).toBe(PARTNER);
      expect(JSON.stringify(auditRows(rows))).not.toContain('actingOrganizationId');
    });
  });

  it('a body field naming another organization is ignored; only the header counts', async () => {
    await withSwitch('true', async () => {
      const { db, rows } = seed();
      const res = mockRes();
      await handleOrgVendorCreate(vendorReq(undefined, { ...vendor, organizationId: CLIENT }), res, vendorDeps(db, rows));
      expect(rows.get(`vendors/${res.body.vendorId}`)?.organizationId).toBe(PARTNER);
    });
  });

  it('refuses with one generic answer and writes nothing when access is missing', async () => {
    await withSwitch('true', async () => {
      for (const [target, enabled, mutate] of [
        [OTHER, true, () => {}],
        [CLIENT, false, () => {}],
        [CLIENT, true, (r: Rows) => r.set(`partner_links/${PARTNER}_${CLIENT}`, { ...link(), status: 'removed' })],
        ['bad_id', true, () => {}],
      ] as const) {
        const { db, rows } = seed();
        mutate(rows);
        const before = rows.size;
        const res = mockRes();
        await handleOrgVendorCreate(vendorReq(target), res, vendorDeps(db, rows, enabled));
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({ error: WORKSPACE_REFUSED_MESSAGE, code: 'workspace_access_denied' });
        expect(rows.size).toBe(before);
        expect(rows.get(`organizations/${CLIENT}`)?.vendorCount).toBe(0);
        expect(rows.get(`organizations/${PARTNER}`)?.vendorCount).toBe(0);
      }
    });
  });

  it('stops the write when access is taken away between the check and the transaction', async () => {
    for (const revoke of [
      (r: Rows) => r.set(`org_memberships/${UID}_${CLIENT}`, { ...membership(), status: 'removed' }),
      (r: Rows) => r.set(`partner_links/${PARTNER}_${CLIENT}`, { ...link(), status: 'removed' }),
      (r: Rows) => r.set(`users/${UID}`, { organizationId: OTHER, role: 'admin' }),
    ]) {
      await withSwitch('true', async () => {
        const { db, rows, onNextTransaction } = seed();
        onNextTransaction(() => revoke(rows));
        const res = mockRes();
        await handleOrgVendorCreate(vendorReq(CLIENT), res, vendorDeps(db, rows));
        expect(res.statusCode).toBe(403);
        expect([...rows.keys()].some((k) => k.startsWith('vendors/'))).toBe(false);
        expect(auditRows(rows)).toHaveLength(0);
        expect(rows.get(`organizations/${CLIENT}`)?.vendorCount).toBe(0);
      });
    }
  });

  it('stops the write when the server switch is off at write time', async () => {
    await withSwitch(undefined, async () => {
      const { db, rows } = seed();
      const res = mockRes();
      await handleOrgVendorCreate(vendorReq(CLIENT), res, vendorDeps(db, rows, true));
      expect(res.statusCode).toBe(403);
      expect([...rows.keys()].some((k) => k.startsWith('vendors/'))).toBe(false);
    });
  });

  it('partner staff cannot restore an archived client vendor, even as admin at home', async () => {
    await withSwitch('true', async () => {
      const { db, rows } = seed();
      const first = mockRes();
      await handleOrgVendorCreate(vendorReq(CLIENT), first, vendorDeps(db, rows));
      const id = first.body.vendorId;
      rows.set(`vendors/${id}`, { ...rows.get(`vendors/${id}`), status: 'Archived' });
      const res = mockRes();
      await handleOrgVendorCreate(vendorReq(CLIENT), res, vendorDeps(db, rows));
      expect(res.statusCode).toBe(403);
      expect(res.body.code).toBe('vendor_restore_forbidden');
      expect(rows.get(`vendors/${id}`)?.status).toBe('Archived');
    });
  });

  it('never writes the partner person\'s email address into the client vendor', async () => {
    await withSwitch('true', async () => {
      const { db, rows } = seed({ [`users/${UID}`]: { organizationId: PARTNER, role: 'member', email: 'pat@partner.example' } });
      const res = mockRes();
      await handleOrgVendorCreate(vendorReq(CLIENT), res, vendorDeps(db, rows));
      expect(res.statusCode).toBe(200);
      expect(rows.get(`vendors/${res.body.vendorId}`)?.ownerName).toBe('Partner staff');
      expect(JSON.stringify([...rows.entries()].filter(([k]) => !k.startsWith('users/')))).not.toContain('@partner.example');
      expect(JSON.stringify([...rows.entries()].filter(([k]) => !k.startsWith('users/')))).not.toContain('staff@example.test');
    });
  });

  it('refuses a workspace that does not match the organization being written', async () => {
    const { db, rows } = seed();
    await expect(
      createVendorWithDurableAudit({
        db,
        organizationId: OTHER,
        actorId: UID,
        ownerName: 'x',
        vendor,
        workspace: { via: 'partner', organizationId: CLIENT, role: 'member', homeOrganizationId: PARTNER, partnerOrgId: PARTNER },
      }),
    ).rejects.toMatchObject({ code: 'workspace_mismatch' });
    expect([...rows.keys()].some((k) => k.startsWith('vendors/'))).toBe(false);
  });

  it('vendor archive does not read the header: it stays bound to the home organization', async () => {
    const { db, rows } = seed();
    const deps = vendorDeps(db, rows);
    const res = mockRes();
    await handleOrgVendorArchive(
      { headers: { authorization: 'Bearer t', 'x-guardentra-workspace': CLIENT }, body: { vendorId: 'v1' } } as any,
      res,
      deps,
    );
    const calls = (deps.archiveVendor as any).mock.calls;
    expect(calls).toHaveLength(1);
    for (const [args] of calls) expect(args.organizationId).toBe(PARTNER);
  });
});

const createBody = {
  requestId: 'req-12345678',
  vendorId: 'vendor-1',
  frameworks: ['soc2'],
  dueAt: '2027-01-15T00:00:00.000Z',
  triageTier: 'Standard',
};

const assessmentReq = (workspace?: string) =>
  ({
    headers: { authorization: 'Bearer t', ...(workspace ? { 'x-guardentra-workspace': workspace } : {}) },
    body: createBody,
  }) as any;

const assessmentDeps = (db: any, enabled = true) => ({
  db,
  verifyIdToken: vi.fn(async () => ({ uid: UID }) as any),
  now: () => new Date('2026-12-21T02:00:00.000Z'),
  partnerWorkspacesEnabled: () => enabled,
});

describe('assessment create by partner staff', () => {
  const clientVendor = { 'vendors/vendor-1': { organizationId: CLIENT, name: 'Vendor One', primaryContactEmail: 'v@example.com' } };

  it('creates the assessment in the client with the client name and both companies in the audit entry', async () => {
    const { db, rows } = seed(clientVendor);
    const res = mockRes();
    await handleAssessmentCreate(assessmentReq(CLIENT), res, assessmentDeps(db));
    expect(res.statusCode).toBe(200);
    const id = String(res.body.assessmentId);
    expect(rows.get(`assessments/${id}`)).toMatchObject({
      organizationId: CLIENT,
      vendorId: 'vendor-1',
      requesterOrgName: 'Client Co',
      portalLinkProtected: true,
    });
    expect(rows.get(`assessment_portal_links/${id}`)?.organizationId).toBe(CLIENT);
    const audit = JSON.stringify(auditRows(rows));
    expect(audit).toContain(`"tenantId":"${CLIENT}"`);
    expect(audit).toContain(`"homeOrganizationId":"${PARTNER}"`);
    expect(audit).toContain(`"actingOrganizationId":"${CLIENT}"`);
  });

  it('without the header a client vendor stays out of reach', async () => {
    const { db, rows } = seed(clientVendor);
    const res = mockRes();
    await handleAssessmentCreate(assessmentReq(), res, assessmentDeps(db));
    expect(res.statusCode).toBe(403);
    expect([...rows.keys()].some((k) => k.startsWith('assessments/'))).toBe(false);
  });

  it('a vendor of a third company stays out of reach inside the client workspace', async () => {
    const { db, rows } = seed({ 'vendors/vendor-1': { organizationId: OTHER, name: 'Elsewhere' } });
    const res = mockRes();
    await handleAssessmentCreate(assessmentReq(CLIENT), res, assessmentDeps(db));
    expect(res.statusCode).toBe(403);
    expect([...rows.keys()].some((k) => k.startsWith('assessments/'))).toBe(false);
  });

  it('refuses with the generic answer when the switch is off, the link is gone or the organization is not assigned', async () => {
    for (const [target, enabled, mutate] of [
      [CLIENT, false, () => {}],
      [CLIENT, true, (r: Rows) => r.delete(`partner_links/${PARTNER}_${CLIENT}`)],
      [CLIENT, true, (r: Rows) => r.delete(`org_memberships/${UID}_${CLIENT}`)],
      [OTHER, true, () => {}],
    ] as const) {
      const { db, rows } = seed(clientVendor);
      mutate(rows);
      const res = mockRes();
      await handleAssessmentCreate(assessmentReq(target), res, assessmentDeps(db, enabled));
      expect(res.statusCode).toBe(403);
      expect(res.body).toEqual({ error: WORKSPACE_REFUSED_MESSAGE, code: 'workspace_access_denied' });
      expect([...rows.keys()].some((k) => k.startsWith('assessments/'))).toBe(false);
      expect(auditRows(rows)).toHaveLength(0);
    }
  });

  it('stops the write when access is taken away between the check and the transaction', async () => {
    for (const revoke of [
      (r: Rows) => r.set(`org_memberships/${UID}_${CLIENT}`, { ...membership(), status: 'removed' }),
      (r: Rows) => r.set(`partner_links/${PARTNER}_${CLIENT}`, { ...link(), status: 'removed' }),
    ]) {
      const { db, rows, onNextTransaction } = seed(clientVendor);
      onNextTransaction(() => revoke(rows));
      const res = mockRes();
      await handleAssessmentCreate(assessmentReq(CLIENT), res, assessmentDeps(db));
      expect(res.statusCode).toBe(403);
      expect([...rows.keys()].some((k) => k.startsWith('assessments/'))).toBe(false);
      expect(auditRows(rows)).toHaveLength(0);
      expect(rows.get('vendors/vendor-1')?.assessmentStatus).toBeUndefined();
    }
  });
});

// Keeps the type import used and documents the shape other routes will receive.
const _shape: CallerWorkspace = { via: 'home', organizationId: 'a', role: 'member', homeOrganizationId: 'a' };
void _shape;
