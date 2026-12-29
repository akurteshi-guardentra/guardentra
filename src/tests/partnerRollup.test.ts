// @vitest-environment node
import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  acceptPartner,
  confirmPartnerLink,
  assignPartnerStaff,
  removePartner,
  unassignPartnerStaff,
  type PartnerDeps,
  type PartnerStore,
  type PartnerTx,
} from '../../server/lib/partner/partnerAdmin';
import {
  partnerRollup,
  ROLLUP_ASSESSMENT_FIELDS,
  ROLLUP_CLIENT_LIMIT,
  ROLLUP_SCAN_LIMIT,
  ROLLUP_VENDOR_FIELDS,
  summarizeClient,
  type RollupDeps,
  type RollupStore,
} from '../../server/lib/partner/partnerRollup';
import { createPartnerRouter, firestoreRollupStore } from '../../server/routes/partner';

type Data = Record<string, unknown>;

function world() {
  const users = new Map<string, Data>(Object.entries({
    clientAdmin: { organizationId: 'client1', role: 'admin' },
    client2Admin: { organizationId: 'client2', role: 'admin' },
    partnerAdmin: { organizationId: 'partner1', role: 'admin' },
    partnerStaff: { organizationId: 'partner1', role: 'member' },
    partnerStaff2: { organizationId: 'partner1', role: 'member' },
    stranger: { organizationId: 'elsewhere', role: 'admin' },
  }));
  const orgs = new Map<string, Data>(Object.entries({
    client1: { name: 'Client One' },
    client2: { name: 'Client Two' },
    partner1: { name: 'Partner One' },
    elsewhere: { name: 'Elsewhere' },
  }));
  const links = new Map<string, Data>();
  const memberships = new Map<string, Data>();
  const byPair = (p: string, c: string, limit: number) =>
    [...memberships.entries()]
      .filter(([, d]) => d.partnerOrgId === p && d.organizationId === c && d.status === 'active')
      .slice(0, limit)
      .map(([id, data]) => ({ id, data }));
  const tx: PartnerTx = {
    audit: async () => {},
    getUser: async (uid) => users.get(uid) || null,
    getLink: async (id) => links.get(id) || null,
    getMembership: async (id) => memberships.get(id) || null,
    listActiveMembershipsByPair: async (p, c, limit) => byPair(p, c, limit),
    setLink: (id, data) => { links.set(id, data); },
    setMembership: (id, data) => { memberships.set(id, data); },
  };
  const store: PartnerStore = {
    getUser: async (uid) => users.get(uid) || null,
    getOrganization: async (id) => orgs.get(id) || null,
    getLink: tx.getLink,
    getMembership: tx.getMembership,
    listLinksByClient: async (c, limit, status = 'active') => [...links.values()].filter((l) => l.clientOrgId === c && l.status === status).slice(0, limit),
    listLinksByPartner: async (p, limit, status = 'active') => [...links.values()].filter((l) => l.partnerOrgId === p && l.status === status).slice(0, limit),
    listActiveMembershipsByPair: async (p, c, limit) => byPair(p, c, limit),
    listMembershipsByUid: async (uid, limit) => [...memberships.values()].filter((m) => m.uid === uid).slice(0, limit),
    transaction: (run) => run(tx),
  };
  const vendors: Record<string, Data[]> = {
    client1: [{ status: 'Active' }, { status: 'Pending' }, { status: 'Archived' }],
    client2: [{ status: 'Active' }],
    partner1: [{ status: 'Active' }, { status: 'Active' }, { status: 'Active' }, { status: 'Active' }],
  };
  const assessments: Record<string, Data[]> = {
    client1: [
      { status: 'Under Review' },
      { status: 'Under Review', decisionOutcome: 'remediate', dueDate: '2026-12-01' },
      { status: 'Sent', dueDate: '2026-12-10' },
      { status: 'In Progress', dueAt: '2026-12-21T09:00:00.000Z' },
      { status: 'Not Started', dueDate: '2027-01-15' },
      { status: 'Completed', dueDate: '2026-11-01' },
    ],
    client2: [{ status: 'Under Review' }, { status: 'Under Review' }],
  };
  const reads: string[] = [];
  const data: RollupStore = {
    listVendorFields: async (org, limit) => { reads.push(`vendors:${org}`); return (vendors[org] || []).slice(0, limit); },
    listAssessmentFields: async (org, limit) => { reads.push(`assessments:${org}`); return (assessments[org] || []).slice(0, limit); },
  };
  const now = () => new Date('2026-12-21T10:00:00.000Z');
  const admin: PartnerDeps = { store, enabled: true, now };
  const deps: RollupDeps = { store, data, enabled: true, now };
  return { users, orgs, links, memberships, vendors, assessments, reads, admin, deps };
}

const as = (uid: string) => ({ uid });

async function connected() {
  const w = world();
  await acceptPartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, w.admin);
  await confirmPartnerLink(as('partnerAdmin'), { clientOrgId: 'client1' }, w.admin);
  await acceptPartner(as('client2Admin'), { partnerOrgId: 'partner1' }, w.admin);
  await confirmPartnerLink(as('partnerAdmin'), { clientOrgId: 'client2' }, w.admin);
  await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, w.admin);
  return w;
}

describe('summarizeClient', () => {
  it('counts by the same rules as the client overview', () => {
    const w = world();
    expect(summarizeClient(w.vendors.client1, w.assessments.client1, '2026-12-21')).toEqual({
      vendors: 2,
      toReview: 1,
      // Sent and due 10 Dec is late; due today is not late yet; "remediate" is with the vendor and not counted late.
      overdue: 1,
      withVendor: 4,
    });
  });

  it('a row due today becomes late on the next UTC day; odd records never throw', () => {
    const rows = [{ status: 'In Progress', dueAt: '2026-12-21T09:00:00.000Z' }];
    expect(summarizeClient([], rows, '2026-12-21').overdue).toBe(0);
    expect(summarizeClient([], rows, '2026-12-22').overdue).toBe(1);
    expect(summarizeClient([{}, { status: 5 }], [{}, { status: null, dueDate: 'soon' }, { dueAt: 'x' }], '2026-12-21'))
      .toEqual({ vendors: 2, toReview: 0, overdue: 0, withVendor: 3 });
  });
});

describe('partnerRollup: who gets numbers', () => {
  it('assigned staff get counts for their client only, and nothing but counts and the name', async () => {
    const w = await connected();
    const r = await partnerRollup(as('partnerStaff'), w.deps);
    expect(r).toEqual({
      status: 200,
      body: {
        asOf: '2026-12-21',
        moreClients: 0,
        clients: [{
          organizationId: 'client1', name: 'Client One', vendors: 2, toReview: 1, overdue: 1, withVendor: 4, partial: false,
        }],
      },
    });
    // client2 accepted the partner but this person is not assigned there: not even read.
    expect(w.reads.sort()).toEqual(['assessments:client1', 'vendors:client1']);
  });

  it('a partner admin who is not assigned, a colleague, the client and a stranger get no client numbers', async () => {
    const w = await connected();
    for (const uid of ['partnerAdmin', 'partnerStaff2', 'clientAdmin', 'client2Admin', 'stranger']) {
      const r = await partnerRollup(as(uid), w.deps);
      expect(r.status).toBe(200);
      expect(r.body.clients).toEqual([]);
    }
    expect(w.reads).toEqual([]);
  });

  it('never reads the home organization, even with a planted record that names it', async () => {
    const w = await connected();
    w.memberships.set('partnerStaff_partner1', {
      uid: 'partnerStaff', organizationId: 'partner1', partnerOrgId: 'partner1', role: 'member', status: 'active',
    });
    const r = await partnerRollup(as('partnerStaff'), w.deps);
    expect((r.body.clients as Data[]).map((c) => c.organizationId)).toEqual(['client1']);
    expect(w.reads.some((x) => x.endsWith(':partner1'))).toBe(false);
  });

  it('a planted record without a link, or through another partner, gives nothing', async () => {
    const w = await connected();
    w.memberships.set('partnerStaff_elsewhere', {
      uid: 'partnerStaff', organizationId: 'elsewhere', partnerOrgId: 'partner1', role: 'member', status: 'active',
    });
    w.memberships.set('stranger_client1', {
      uid: 'stranger', organizationId: 'client1', partnerOrgId: 'partner1', role: 'member', status: 'active',
    });
    expect(((await partnerRollup(as('partnerStaff'), w.deps)).body.clients as Data[]).map((c) => c.organizationId)).toEqual(['client1']);
    expect((await partnerRollup(as('stranger'), w.deps)).body.clients).toEqual([]);
  });

  it('numbers stop the moment the person is taken off or the client removes the partner', async () => {
    const w = await connected();
    await unassignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, w.admin);
    expect((await partnerRollup(as('partnerStaff'), w.deps)).body.clients).toEqual([]);
    await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, w.admin);
    expect((await partnerRollup(as('partnerStaff'), w.deps)).body.clients).toHaveLength(1);
    await removePartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, w.admin);
    w.reads.length = 0;
    expect((await partnerRollup(as('partnerStaff'), w.deps)).body.clients).toEqual([]);
    expect(w.reads).toEqual([]);
  });

  it('a person who moved to another organization loses the numbers', async () => {
    const w = await connected();
    w.users.set('partnerStaff', { organizationId: 'elsewhere', role: 'member' });
    expect((await partnerRollup(as('partnerStaff'), w.deps)).body.clients).toEqual([]);
  });

  it('refuses when off, without a person, for portal sessions, unknown people and unclaimed seats', async () => {
    const w = await connected();
    expect((await partnerRollup(as('partnerStaff'), { ...w.deps, enabled: false })).status).toBe(404);
    expect((await partnerRollup({}, w.deps)).status).toBe(401);
    expect((await partnerRollup({ uid: 'partnerStaff', portalAssessmentId: 'a1' }, w.deps)).status).toBe(403);
    expect((await partnerRollup(as('nobody'), w.deps)).status).toBe(403);
    w.users.set('partnerStaff', { organizationId: 'partner1', role: 'member', seatCountApplied: false });
    expect((await partnerRollup(as('partnerStaff'), w.deps)).status).toBe(403);
    expect(w.reads).toEqual([]);
  });
});

describe('partnerRollup: limits', () => {
  it('marks a client whose list came back full, and says how many clients were left out', async () => {
    const w = await connected();
    w.vendors.client1 = Array.from({ length: ROLLUP_SCAN_LIMIT + 5 }, () => ({ status: 'Active' }));
    const first = (await partnerRollup(as('partnerStaff'), w.deps)).body.clients as Data[];
    expect(first[0]).toMatchObject({ vendors: ROLLUP_SCAN_LIMIT, partial: true });

    for (let i = 0; i < ROLLUP_CLIENT_LIMIT + 2; i += 1) {
      const org = `extra${i}`;
      w.orgs.set(org, { name: `Extra ${i}` });
      w.users.set(`${org}Admin`, { organizationId: org, role: 'admin' });
      await acceptPartner(as(`${org}Admin`), { partnerOrgId: 'partner1' }, w.admin);
      await confirmPartnerLink(as('partnerAdmin'), { clientOrgId: org }, w.admin);
      await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: org, uid: 'partnerStaff' }, w.admin);
    }
    const r = await partnerRollup(as('partnerStaff'), w.deps);
    expect(r.body.clients).toHaveLength(ROLLUP_CLIENT_LIMIT);
    expect(r.body.moreClients).toBe(3);
  });
});

describe('the Firestore reads for the roll-up', () => {
  it('ask for one organization, a field mask and a limit', async () => {
    const calls: unknown[][] = [];
    const chain = (name: string) => {
      const q = {
        where: (...a: unknown[]) => { calls.push([name, 'where', ...a]); return q; },
        select: (...a: unknown[]) => { calls.push([name, 'select', ...a]); return q; },
        limit: (n: number) => { calls.push([name, 'limit', n]); return q; },
        get: async () => ({ docs: [{ data: () => ({ status: 'Active' }) }] }),
      };
      return q;
    };
    const store = firestoreRollupStore(() => ({ collection: (name: string) => chain(name) }) as never);
    expect(await store.listVendorFields('client1', 7)).toEqual([{ status: 'Active' }]);
    await store.listAssessmentFields('client1', 9);
    expect(calls).toEqual([
      ['vendors', 'where', 'organizationId', '==', 'client1'],
      ['vendors', 'select', ...ROLLUP_VENDOR_FIELDS],
      ['vendors', 'limit', 7],
      ['assessments', 'where', 'organizationId', '==', 'client1'],
      ['assessments', 'select', ...ROLLUP_ASSESSMENT_FIELDS],
      ['assessments', 'limit', 9],
    ]);
  });
});

describe('GET /api/partner/rollup', () => {
  let close: (() => void) | null = null;
  afterEach(() => { close?.(); close = null; });

  async function serve(enabled: boolean) {
    const w = await connected();
    const app = express();
    app.use(express.json());
    app.use('/api/partner', createPartnerRouter({
      deps: () => ({ ...w.admin, enabled }),
      rollupData: () => w.deps.data,
      verifyIdToken: async (token) => {
        if (!token.startsWith('uid:')) throw new Error('bad token');
        return { uid: token.slice(4) };
      },
      perMinute: 1000,
    }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    close = () => server.close();
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/partner/rollup`;
    return { w, call: (token?: string) => fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} }) };
  }

  it('answers 503 with no numbers when a client read fails', async () => {
    const on = await serve(true);
    on.w.deps.data.listAssessmentFields = async () => { throw new Error('database unavailable'); };
    const res = await on.call('uid:partnerStaff');
    expect(res.status).toBe(503);
    expect(Object.keys(await res.json() as Data)).toEqual(['error']);
  });

  it('is 404 while off, 401 without a session, and answers the assigned person', async () => {
    const off = await serve(false);
    expect((await off.call('uid:partnerStaff')).status).toBe(404);
    expect(off.w.reads).toEqual([]);
    close?.();
    const on = await serve(true);
    expect((await on.call()).status).toBe(401);
    expect((await on.call('nonsense')).status).toBe(401);
    const res = await on.call('uid:partnerStaff');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json() as { clients: Data[] };
    expect(body.clients).toEqual([
      { organizationId: 'client1', name: 'Client One', vendors: 2, toReview: 1, overdue: 1, withVendor: 4, partial: false },
    ]);
  });
});
