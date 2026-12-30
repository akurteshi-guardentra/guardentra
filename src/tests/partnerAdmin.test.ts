// @vitest-environment node
import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  acceptPartner,
  assignPartnerStaff,
  confirmPartnerLink,
  declinePartnerLink,
  MAX_PARTNER_STAFF_PER_CLIENT,
  partnerOverview,
  removePartner,
  unassignPartnerStaff,
  type PartnerAuditEvent,
  type PartnerDeps,
  type PartnerStore,
  type PartnerTx,
} from '../../server/lib/partner/partnerAdmin';
import { resolveWorkspaceAccess } from '../../server/lib/partner/workspaceAccess';
import { createPartnerRouter, firestorePartnerStore, PartnerAuditCollisionError } from '../../server/routes/partner';

type Data = Record<string, unknown>;

function memoryStore(seed: { users?: Record<string, Data>; orgs?: Record<string, Data> } = {}) {
  const users = new Map(Object.entries(seed.users || {}));
  const orgs = new Map(Object.entries(seed.orgs || {}));
  const links = new Map<string, Data>();
  const memberships = new Map<string, Data>();
  const byPair = (p: string, c: string, limit: number) =>
    [...memberships.entries()]
      .filter(([, d]) => d.partnerOrgId === p && d.organizationId === c && d.status === 'active')
      .slice(0, limit)
      .map(([id, data]) => ({ id, data }));
  const audits: PartnerAuditEvent[] = [];
  let wrote = false;
  const tx: PartnerTx = {
    audit: async (event) => {
      // The real store reads here; a read after a write fails a Firestore transaction.
      if (wrote) throw new Error('audit() called after a write');
      audits.push(event);
    },
    getUser: async (uid) => users.get(uid) || null,
    getLink: async (id) => links.get(id) || null,
    getMembership: async (id) => memberships.get(id) || null,
    listActiveMembershipsByPair: async (p, c, limit) => byPair(p, c, limit),
    setLink: (id, data) => { wrote = true; links.set(id, data); },
    setMembership: (id, data) => { wrote = true; memberships.set(id, data); },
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
    transaction: (run) => { wrote = false; return run(tx); },
  };
  return { store, users, orgs, links, memberships, audits };
}

const SEED = {
  users: {
    clientAdmin: { organizationId: 'client1', role: 'admin' },
    clientMember: { organizationId: 'client1', role: 'member' },
    client2Admin: { organizationId: 'client2', role: 'admin' },
    partnerAdmin: { organizationId: 'partner1', role: 'admin' },
    partnerStaff: { organizationId: 'partner1', role: 'member' },
    partnerStaff2: { organizationId: 'partner1', role: 'member' },
    partnerUnclaimed: { organizationId: 'partner1', role: 'member', seatCountApplied: false },
    otherPartnerAdmin: { organizationId: 'partner2', role: 'admin' },
    otherPartnerStaff: { organizationId: 'partner2', role: 'member' },
    stranger: { organizationId: 'elsewhere', role: 'admin' },
  },
  orgs: {
    client1: { name: 'Client One' },
    client2: { name: 'Client Two' },
    partner1: { name: 'Partner One' },
    partner2: { name: 'Partner Two' },
    elsewhere: { name: 'Elsewhere' },
  },
};

function setup(enabled = true) {
  const mem = memoryStore(SEED);
  const deps: PartnerDeps = { store: mem.store, enabled, now: () => new Date('2026-12-20T16:00:00.000Z') };
  return { ...mem, deps };
}
const as = (uid: string) => ({ uid });
const ADMIN_OF: Record<string, string> = { partner1: 'partnerAdmin', partner2: 'otherPartnerAdmin' };
const CLIENT_OF: Record<string, string> = { clientAdmin: 'client1', client2Admin: 'client2' };
/** The whole connection: the client admin asks, the partner's own admin confirms. */
async function connect(deps: PartnerDeps, clientAdminUid: string, partnerOrgId: string) {
  await acceptPartner(as(clientAdminUid), { partnerOrgId }, deps);
  const confirmed = await confirmPartnerLink(as(ADMIN_OF[partnerOrgId]), { clientOrgId: CLIENT_OF[clientAdminUid] }, deps);
  expect(confirmed.status).toBe(200);
}
const canAct = (mem: ReturnType<typeof setup>, uid: string, home: string, org: string) =>
  resolveWorkspaceAccess({
    uid, homeOrganizationId: home, requestedOrganizationId: org, enabled: true,
    loadMembership: (id) => mem.store.getMembership(id), loadPartnerLink: (id) => mem.store.getLink(id),
  }).then((a) => a.allowed);

describe('partner links: the client decides', () => {
  it('a client admin asks for a partner; the link is the pair, pending, unnamed, and idempotent', async () => {
    const t = setup();
    const r = await acceptPartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    // No name: a code alone does not tell the caller whose it is.
    expect(r).toEqual({ status: 200, body: { ok: true, partnerOrgId: 'partner1', status: 'pending' } });
    expect(JSON.stringify(r.body)).not.toContain('Partner One');
    expect(t.links.get('partner1_client1')).toMatchObject({
      partnerOrgId: 'partner1', clientOrgId: 'client1', status: 'pending', acceptedBy: 'clientAdmin',
    });
    const first = t.links.get('partner1_client1');
    await acceptPartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    expect(t.links.get('partner1_client1')).toBe(first);
    expect(t.links.size).toBe(1);
    expect(t.audits.map((a) => a.eventType)).toEqual(['partner.accepted']);
  });

  it('a pending request opens nothing: no assignment, no access, even with a planted membership', async () => {
    const t = setup();
    await acceptPartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    expect((await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps)).status).toBe(404);
    t.memberships.set('partnerStaff_client1', {
      uid: 'partnerStaff', organizationId: 'client1', partnerOrgId: 'partner1', role: 'member', status: 'active',
    });
    expect(await canAct(t, 'partnerStaff', 'partner1', 'client1')).toBe(false);
    expect(((await partnerOverview(as('partnerStaff'), t.deps)).body.workspaces as Data[])).toEqual([]);
  });

  it('only an admin of the partner organization confirms, and only a request made to it', async () => {
    const t = setup();
    await acceptPartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    for (const [who, status] of [
      ['partnerStaff', 403], ['clientAdmin', 400], ['otherPartnerAdmin', 404], ['stranger', 404], ['nobody', 403],
    ] as const) {
      expect((await confirmPartnerLink(as(who), { clientOrgId: 'client1' }, t.deps)).status).toBe(status);
    }
    expect((await confirmPartnerLink({ uid: 'partnerAdmin', portalAssessmentId: 'a1' }, { clientOrgId: 'client1' }, t.deps)).status).toBe(403);
    expect((await confirmPartnerLink({}, { clientOrgId: 'client1' }, t.deps)).status).toBe(401);
    // A client that never asked, and odd input.
    expect((await confirmPartnerLink(as('partnerAdmin'), { clientOrgId: 'client2' }, t.deps)).body.code).toBe('no_partner_request');
    for (const bad of ['', 'a/b', 'partner1', 5, null]) {
      expect((await confirmPartnerLink(as('partnerAdmin'), { clientOrgId: bad }, t.deps)).body.code).toBe('invalid_client');
    }
    expect(t.links.get('partner1_client1')).toMatchObject({ status: 'pending' });
    expect(t.audits.map((a) => a.eventType)).toEqual(['partner.accepted']);

    const ok = await confirmPartnerLink(as('partnerAdmin'), { clientOrgId: 'client1' }, t.deps);
    expect(ok).toEqual({ status: 200, body: { ok: true, clientOrgId: 'client1', status: 'active' } });
    expect(t.links.get('partner1_client1')).toMatchObject({
      status: 'active', acceptedBy: 'clientAdmin', confirmedAt: '2026-12-20T16:00:00.000Z',
    });
    // Admins of both sides can read the link: it never carries the partner admin's account id.
    expect(JSON.stringify(t.links.get('partner1_client1'))).not.toContain('partnerAdmin');
    expect(t.audits.at(-1)).toMatchObject({
      eventType: 'partner.confirmed', tenantId: 'client1', actorId: 'partnerAdmin', objectId: 'partner1_client1',
      payload: { homeOrganizationId: 'partner1', actingOrganizationId: 'client1', partnerOrgId: 'partner1' },
    });
    // A repeat changes and records nothing; the client now gets the name.
    const before = t.links.get('partner1_client1');
    await confirmPartnerLink(as('partnerAdmin'), { clientOrgId: 'client1' }, t.deps);
    expect(t.links.get('partner1_client1')).toBe(before);
    expect(t.audits).toHaveLength(2);
    expect((await acceptPartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps)).body)
      .toEqual({ ok: true, partnerOrgId: 'partner1', status: 'active', partnerName: 'Partner One' });
  });

  it('the partner declines a request; nothing was opened and a withdrawn or removed link cannot be confirmed', async () => {
    const t = setup();
    await acceptPartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    expect((await declinePartnerLink(as('partnerStaff'), { clientOrgId: 'client1' }, t.deps)).status).toBe(403);
    expect((await declinePartnerLink(as('otherPartnerAdmin'), { clientOrgId: 'client1' }, t.deps)).status).toBe(404);
    const declined = await declinePartnerLink(as('partnerAdmin'), { clientOrgId: 'client1' }, t.deps);
    expect(declined.body).toEqual({ ok: true, clientOrgId: 'client1', status: 'declined', membershipsEnded: 0 });
    expect(t.links.get('partner1_client1')).toMatchObject({ status: 'declined', declinedFrom: 'pending', declinedAt: '2026-12-20T16:00:00.000Z' });
    expect(JSON.stringify(t.links.get('partner1_client1'))).not.toContain('partnerAdmin');
    expect(t.audits.at(-1)).toMatchObject({ eventType: 'partner.declined', tenantId: 'client1', actorId: 'partnerAdmin', payload: { previousStatus: 'pending' } });
    // Declined: cannot be confirmed, a repeat records nothing, the client may ask again.
    expect((await confirmPartnerLink(as('partnerAdmin'), { clientOrgId: 'client1' }, t.deps)).status).toBe(404);
    await declinePartnerLink(as('partnerAdmin'), { clientOrgId: 'client1' }, t.deps);
    expect(t.audits).toHaveLength(2);
    // The client is told: the declined request stays in its list, by code only, until it clears it or asks again.
    expect(((await partnerOverview(as('clientAdmin'), t.deps)).body.partners as Data[])).toEqual([
      { partnerOrgId: 'partner1', partnerName: null, status: 'declined', acceptedAt: '2026-12-20T16:00:00.000Z', staffCount: 0 },
    ]);
    expect((await acceptPartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps)).body.status).toBe('pending');
    // Asking again keeps when and by whom it was declined before.
    expect(t.links.get('partner1_client1')).toMatchObject({ status: 'pending', lastDeclinedAt: '2026-12-20T16:00:00.000Z' });
    expect(t.links.get('partner1_client1')).not.toHaveProperty('declinedAt');
    expect(t.links.get('partner1_client1')).not.toHaveProperty('declinedFrom');
    // The partner's admins see that they said no before.
    expect((await partnerOverview(as('partnerAdmin'), t.deps)).body.requests).toEqual([
      { clientOrgId: 'client1', clientName: 'Client One', requestedAt: '2026-12-20T16:00:00.000Z', declinedBefore: true },
    ]);

    // The client withdraws its request: the partner can no longer confirm it.
    const withdrawn = await removePartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    expect(withdrawn.body).toMatchObject({ ok: true, status: 'removed', membershipsEnded: 0 });
    expect(t.audits.at(-1)).toMatchObject({ eventType: 'partner.removed', payload: { previousStatus: 'pending', change: 'request_withdrawn' } });
    expect((await confirmPartnerLink(as('partnerAdmin'), { clientOrgId: 'client1' }, t.deps)).status).toBe(404);
    expect((await declinePartnerLink(as('partnerAdmin'), { clientOrgId: 'client1' }, t.deps)).status).toBe(404);
    expect(t.links.get('partner1_client1')).toMatchObject({ status: 'removed' });

    // A declined request can be cleared from the client's list; that is recorded once.
    await acceptPartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    await declinePartnerLink(as('partnerAdmin'), { clientOrgId: 'client1' }, t.deps);
    await removePartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    await removePartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    expect(((await partnerOverview(as('clientAdmin'), t.deps)).body.partners as Data[])).toEqual([]);
    expect(t.audits.map((a) => a.eventType).slice(-3)).toEqual(['partner.accepted', 'partner.declined', 'partner.removed']);
    expect(t.audits.at(-1)?.payload).toMatchObject({ previousStatus: 'declined', change: 'declined_cleared', membershipsEnded: 0 });
  });

  it('the partner ends an active connection from its side; every membership through it ends', async () => {
    const t = setup();
    await connect(t.deps, 'clientAdmin', 'partner1');
    await connect(t.deps, 'client2Admin', 'partner1');
    await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps);
    await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client2', uid: 'partnerStaff' }, t.deps);
    const ended = await declinePartnerLink(as('partnerAdmin'), { clientOrgId: 'client1' }, t.deps);
    expect(ended.body).toMatchObject({ status: 'declined', membershipsEnded: 1 });
    expect(t.audits.at(-1)).toMatchObject({ eventType: 'partner.declined', payload: { previousStatus: 'active', membershipsEnded: 1 } });
    expect(await canAct(t, 'partnerStaff', 'partner1', 'client1')).toBe(false);
    expect(await canAct(t, 'partnerStaff', 'partner1', 'client2')).toBe(true);
    // The client already knew this partner by name, and is told it ended the connection.
    expect(((await partnerOverview(as('clientAdmin'), t.deps)).body.partners as Data[])).toEqual([
      { partnerOrgId: 'partner1', partnerName: 'Partner One', status: 'declined', wasConnected: true, acceptedAt: '2026-12-20T16:00:00.000Z', staffCount: 0 },
    ]);
    // A new request does not bring the old memberships back.
    await connect(t.deps, 'clientAdmin', 'partner1');
    expect(await canAct(t, 'partnerStaff', 'partner1', 'client1')).toBe(false);
  });

  it('the client organization always comes from the caller, never from the request', async () => {
    const t = setup();
    await acceptPartner(as('clientAdmin'), { partnerOrgId: 'partner1', clientOrgId: 'client2', organizationId: 'client2' } as never, t.deps);
    expect([...t.links.keys()]).toEqual(['partner1_client1']);
  });

  it('refuses members, portal sessions, unknown people, unclaimed seats, self and unknown partners', async () => {
    const t = setup();
    expect((await acceptPartner(as('clientMember'), { partnerOrgId: 'partner1' }, t.deps)).status).toBe(403);
    expect((await acceptPartner({ uid: 'clientAdmin', portalAssessmentId: 'a1' }, { partnerOrgId: 'partner1' }, t.deps)).status).toBe(403);
    expect((await acceptPartner(as('nobody'), { partnerOrgId: 'partner1' }, t.deps)).status).toBe(403);
    expect((await acceptPartner({}, { partnerOrgId: 'partner1' }, t.deps)).status).toBe(401);
    t.users.set('clientAdmin2', { organizationId: 'client1', role: 'admin', seatCountApplied: false });
    expect((await acceptPartner(as('clientAdmin2'), { partnerOrgId: 'partner1' }, t.deps)).status).toBe(403);
    expect((await acceptPartner(as('clientAdmin'), { partnerOrgId: 'client1' }, t.deps)).body.code).toBe('self_partner');
    for (const bad of ['', 'no-such-org', 'a/b', 'a_b', 5, null]) {
      const r = await acceptPartner(as('clientAdmin'), { partnerOrgId: bad }, t.deps);
      expect(r.status).toBe(400);
      expect(r.body.code).toBe('invalid_partner');
    }
    expect(t.links.size).toBe(0);
  });

  it('a partner cannot connect itself to a client', async () => {
    const t = setup();
    // The only way to create a link is as the client. A partner admin calling accept
    // makes ITS organization the client of the named one, never the reverse.
    await acceptPartner(as('partnerAdmin'), { partnerOrgId: 'client1' }, t.deps);
    expect([...t.links.keys()]).toEqual(['client1_partner1']);
    expect((await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps)).status).toBe(404);
    expect(await canAct(t, 'partnerStaff', 'partner1', 'client1')).toBe(false);
  });
});

async function linked() {
  const t = setup();
  await connect(t.deps, 'clientAdmin', 'partner1');
  return t;
}

describe('memberships: per person, per client, member only', () => {

  it('a partner admin assigns own staff to a client that accepted the partner', async () => {
    const t = await linked();
    const r = await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff', role: 'admin' } as never, t.deps);
    expect(r.status).toBe(200);
    expect(t.memberships.get('partnerStaff_client1')).toMatchObject({
      uid: 'partnerStaff', organizationId: 'client1', partnerOrgId: 'partner1', role: 'member', status: 'active', assignedBy: 'partnerAdmin',
    });
    expect(await canAct(t, 'partnerStaff', 'partner1', 'client1')).toBe(true);
    // Nobody else at the partner gets access by default, and no other client opens.
    expect(await canAct(t, 'partnerStaff2', 'partner1', 'client1')).toBe(false);
    expect(await canAct(t, 'partnerAdmin', 'partner1', 'client1')).toBe(false);
    expect(await canAct(t, 'partnerStaff', 'partner1', 'client2')).toBe(false);
  });

  it('a person removed from the partner while being assigned gets no assignment', async () => {
    const t = await linked();
    const { transaction } = t.store;
    // The first read still finds the person; the removal lands before the transaction reads.
    t.store.transaction = (run) => { t.users.delete('partnerStaff'); return transaction(run); };
    const r = await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps);
    expect(r).toMatchObject({ status: 400, body: { code: 'invalid_staff' } });
    expect(t.memberships.size).toBe(0);
    expect(t.audits.map((a) => a.eventType)).not.toContain('partner.staff_assigned');
  });

  it('refuses without an accepted link, for other organizations\' people, and for non-admins', async () => {
    const t = await linked();
    expect((await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client2', uid: 'partnerStaff' }, t.deps)).status).toBe(404);
    expect((await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'no-such', uid: 'partnerStaff' }, t.deps)).status).toBe(404);
    for (const uid of ['clientMember', 'otherPartnerStaff', 'stranger', 'nobody', 'partnerUnclaimed', '', 'a_b']) {
      const r = await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid }, t.deps);
      expect(r.status).toBe(400);
      expect(r.body.code).toBe('invalid_staff');
    }
    expect((await assignPartnerStaff(as('partnerStaff'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps)).status).toBe(403);
    // Another partner, not accepted by client1, cannot assign anyone there.
    expect((await assignPartnerStaff(as('otherPartnerAdmin'), { clientOrgId: 'client1', uid: 'otherPartnerStaff' }, t.deps)).status).toBe(404);
    // A client admin cannot assign people into its own or another organization this way.
    expect((await assignPartnerStaff(as('clientAdmin'), { clientOrgId: 'client1', uid: 'clientMember' }, t.deps)).status).toBe(400);
    expect(t.memberships.size).toBe(0);
  });

  it('caps the people assigned to one client', async () => {
    const t = await linked();
    for (let i = 0; i < MAX_PARTNER_STAFF_PER_CLIENT; i += 1) {
      t.users.set(`s${i}`, { organizationId: 'partner1', role: 'member' });
      expect((await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: `s${i}` }, t.deps)).status).toBe(200);
    }
    const over = await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps);
    expect(over.status).toBe(409);
    expect(over.body.code).toBe('staff_limit');
    // Assigning someone who is already assigned still answers ok.
    expect((await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 's0' }, t.deps)).status).toBe(200);
  });

  it('a partner admin takes a person off; only memberships through that partner', async () => {
    const t = await linked();
    await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps);
    expect((await unassignPartnerStaff(as('otherPartnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps)).status).toBe(404);
    expect((await unassignPartnerStaff(as('partnerStaff'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps)).status).toBe(403);
    expect(await canAct(t, 'partnerStaff', 'partner1', 'client1')).toBe(true);
    expect((await unassignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps)).status).toBe(200);
    expect(t.memberships.get('partnerStaff_client1')).toMatchObject({ status: 'removed', removedBy: 'partnerAdmin' });
    expect(await canAct(t, 'partnerStaff', 'partner1', 'client1')).toBe(false);
  });

  it('removing the partner ends every membership through it, and only those', async () => {
    const t = await linked();
    await connect(t.deps, 'client2Admin', 'partner1');
    await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps);
    await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff2' }, t.deps);
    await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client2', uid: 'partnerStaff' }, t.deps);
    // Not the client's admin: refused, nothing changes.
    expect((await removePartner(as('partnerAdmin'), { partnerOrgId: 'partner1' }, t.deps)).status).toBe(400);
    expect((await removePartner(as('client2Admin'), { partnerOrgId: 'partner2' }, t.deps)).status).toBe(404);
    expect((await removePartner(as('clientMember'), { partnerOrgId: 'partner1' }, t.deps)).status).toBe(403);
    expect(await canAct(t, 'partnerStaff', 'partner1', 'client1')).toBe(true);

    const r = await removePartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    expect(r.body).toMatchObject({ ok: true, status: 'removed', membershipsEnded: 2 });
    expect(await canAct(t, 'partnerStaff', 'partner1', 'client1')).toBe(false);
    expect(await canAct(t, 'partnerStaff2', 'partner1', 'client1')).toBe(false);
    expect(await canAct(t, 'partnerStaff', 'partner1', 'client2')).toBe(true);
    // The partner cannot assign again until the client accepts again, and a new
    // acceptance does not bring the old memberships back.
    expect((await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps)).status).toBe(404);
    await connect(t.deps, 'clientAdmin', 'partner1');
    expect(await canAct(t, 'partnerStaff', 'partner1', 'client1')).toBe(false);
  });
});

describe('ended records are kept and never get in the way', () => {
  it('many ended memberships do not hide active ones from the cap, the removal or a new acceptance', async () => {
    const t = await linked();
    // 300 people assigned and taken off again, ahead of the active ones in store order.
    for (let i = 0; i < 300; i += 1) {
      t.memberships.set(`old${i}_client1`, {
        uid: `old${i}`, organizationId: 'client1', partnerOrgId: 'partner1', role: 'member', status: 'removed',
      });
    }
    for (let i = 0; i < MAX_PARTNER_STAFF_PER_CLIENT; i += 1) {
      t.users.set(`s${i}`, { organizationId: 'partner1', role: 'member' });
      expect((await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: `s${i}` }, t.deps)).status).toBe(200);
    }
    expect((await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps)).body.code).toBe('staff_limit');
    const overview = await partnerOverview(as('clientAdmin'), t.deps);
    expect((overview.body.partners as Data[])[0].staffCount).toBe(MAX_PARTNER_STAFF_PER_CLIENT);

    const removed = await removePartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    expect(removed.body.membershipsEnded).toBe(MAX_PARTNER_STAFF_PER_CLIENT);
    expect([...t.memberships.values()].filter((m) => m.status === 'active')).toHaveLength(0);
    await connect(t.deps, 'clientAdmin', 'partner1');
    expect(await canAct(t, 's0', 'partner1', 'client1')).toBe(false);
    expect(await canAct(t, 's49', 'partner1', 'client1')).toBe(false);
  });

  it('many removed links do not hide an active one in the overview', async () => {
    const t = setup();
    for (let i = 0; i < 150; i += 1) {
      t.links.set(`gone${i}_client1`, { partnerOrgId: `gone${i}`, clientOrgId: 'client1', status: 'removed' });
      t.links.set(`partner1_gone${i}`, { partnerOrgId: 'partner1', clientOrgId: `gone${i}`, status: 'removed' });
    }
    await connect(t.deps, 'clientAdmin', 'partner1');
    expect(((await partnerOverview(as('clientAdmin'), t.deps)).body.partners as Data[]).map((p) => p.partnerOrgId)).toEqual(['partner1']);
    expect(((await partnerOverview(as('partnerAdmin'), t.deps)).body.clients as Data[]).map((c) => c.clientOrgId)).toEqual(['client1']);
  });

  it('accepting or assigning again keeps when and by whom the earlier one was ended', async () => {
    const t = await linked();
    await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps);
    await unassignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps);
    await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps);
    expect(t.memberships.get('partnerStaff_client1')).toMatchObject({
      status: 'active', lastRemovedBy: 'partnerAdmin', lastRemovedAt: '2026-12-20T16:00:00.000Z',
    });
    expect(t.memberships.get('partnerStaff_client1')).not.toHaveProperty('removedAt');
    expect(await canAct(t, 'partnerStaff', 'partner1', 'client1')).toBe(true);

    await removePartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    await connect(t.deps, 'clientAdmin', 'partner1');
    expect(t.links.get('partner1_client1')).toMatchObject({ status: 'active', lastRemovedBy: 'clientAdmin' });
    expect(t.links.get('partner1_client1')).not.toHaveProperty('removedAt');
  });

  it('a person who moved to another partner can be assigned by the new one; the old record granted nothing', async () => {
    const t = await linked();
    await connect(t.deps, 'clientAdmin', 'partner2');
    await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps);
    // The person leaves partner1 and joins partner2.
    t.users.set('partnerStaff', { organizationId: 'partner2', role: 'member' });
    expect(await canAct(t, 'partnerStaff', 'partner2', 'client1')).toBe(false);
    // The old partner can no longer assign them; the new one can.
    expect((await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps)).status).toBe(400);
    expect((await assignPartnerStaff(as('otherPartnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps)).status).toBe(200);
    expect(t.memberships.get('partnerStaff_client1')).toMatchObject({
      partnerOrgId: 'partner2', previousPartnerOrgId: 'partner1', status: 'active',
    });
    expect(await canAct(t, 'partnerStaff', 'partner2', 'client1')).toBe(true);
    // Removing the old partner does not touch the new partner's membership.
    await removePartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    expect(await canAct(t, 'partnerStaff', 'partner2', 'client1')).toBe(true);
  });
});

describe('audit trail: every change is journalled with the change', () => {
  it('records accept, assign, take off and remove in the client trail with both organizations', async () => {
    const t = await linked();
    await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps);
    await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff2' }, t.deps);
    await unassignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff2' }, t.deps);
    await removePartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    expect(t.audits.map((a) => a.eventType)).toEqual([
      'partner.accepted', 'partner.confirmed', 'partner.staff_assigned', 'partner.staff_assigned', 'partner.staff_removed', 'partner.removed',
    ]);
    // Always the client's trail, whoever acted.
    expect(new Set(t.audits.map((a) => a.tenantId))).toEqual(new Set(['client1']));
    expect(t.audits[0]).toMatchObject({
      actorId: 'clientAdmin', objectType: 'partner_link', objectId: 'partner1_client1',
      payload: { homeOrganizationId: 'client1', actingOrganizationId: 'client1', partnerOrgId: 'partner1' },
    });
    expect(t.audits[2]).toMatchObject({
      actorId: 'partnerAdmin', objectType: 'org_membership', objectId: 'partnerStaff_client1',
      payload: { homeOrganizationId: 'partner1', actingOrganizationId: 'client1', partnerOrgId: 'partner1', staffUid: 'partnerStaff', role: 'member' },
    });
    expect(t.audits[5].payload).toMatchObject({ membershipsEnded: 1, previousStatus: 'active', change: 'partner_removed' });
    // The time of the action travels in the payload: the trail orders by arrival.
    expect(t.audits.every((a) => a.payload.occurredAt === '2026-12-20T16:00:00.000Z' && a.at === a.payload.occurredAt)).toBe(true);
  });

  it('a repeat removal leaves the record exactly as it was', async () => {
    const t = await linked();
    await removePartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    const before = t.links.get('partner1_client1');
    const later: PartnerDeps = { ...t.deps, now: () => new Date('2026-12-21T09:00:00.000Z') };
    const again = await removePartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, later);
    expect(again.body).toMatchObject({ ok: true, membershipsEnded: 0 });
    expect(t.links.get('partner1_client1')).toBe(before);
    expect(t.audits.filter((a) => a.eventType === 'partner.removed')).toHaveLength(1);
  });

  it('an assignment that replaces another partner\'s record names the earlier partner in the event', async () => {
    const t = await linked();
    await connect(t.deps, 'clientAdmin', 'partner2');
    await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps);
    t.users.set('partnerStaff', { organizationId: 'partner2', role: 'member' });
    await assignPartnerStaff(as('otherPartnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps);
    expect(t.audits.at(-1)).toMatchObject({
      eventType: 'partner.staff_assigned', actorId: 'otherPartnerAdmin',
      payload: { homeOrganizationId: 'partner2', partnerOrgId: 'partner2', previousPartnerOrgId: 'partner1' },
    });
  });

  it('records nothing for a refusal or for a repeat that changes nothing', async () => {
    const t = await linked();
    await acceptPartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    await acceptPartner(as('clientMember'), { partnerOrgId: 'partner1' }, t.deps);
    await assignPartnerStaff(as('otherPartnerAdmin'), { clientOrgId: 'client1', uid: 'otherPartnerStaff' }, t.deps);
    await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps);
    await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps);
    await unassignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps);
    await unassignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps);
    await removePartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    await removePartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    expect(t.audits.map((a) => a.eventType)).toEqual([
      'partner.accepted', 'partner.confirmed', 'partner.staff_assigned', 'partner.staff_removed', 'partner.removed',
    ]);
  });
});

/** A small stand-in for Firestore: writes of a transaction land only when it resolves. */
function fakeDb(seed: Record<string, Data> = {}) {
  const rows = new Map<string, Data>(Object.entries(seed));
  const ref = (collection: string, id: string) => ({
    id,
    path: `${collection}/${id}`,
    get: async () => ({ exists: rows.has(`${collection}/${id}`), data: () => rows.get(`${collection}/${id}`) }),
  });
  const query = (collection: string, filters: Array<[string, unknown]> = [], max = Infinity) => ({
    where: (field: string, _op: string, value: unknown) => query(collection, [...filters, [field, value]], max),
    limit: (n: number) => query(collection, filters, n),
    run: () => ({
      docs: [...rows.entries()]
        .filter(([path, data]) => path.startsWith(`${collection}/`) && filters.every(([f, v]) => data[f] === v))
        .slice(0, max)
        .map(([path, data]) => ({ id: path.slice(collection.length + 1), data: () => data })),
    }),
    get: async function get() { return this.run(); },
  });
  const db = {
    collection: (name: string) => ({ doc: (id: string) => ref(name, id), ...query(name) }),
    runTransaction: async <T,>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const writes: Array<() => void> = [];
      let wrote = false;
      const result = await fn({
        get: async (target: { path?: string; get?: () => Promise<unknown>; run?: () => unknown }) => {
          if (wrote) throw new Error('read after write');
          return target.path ? target.get!() : target.run!();
        },
        set: (r: { path: string }, data: Data) => { wrote = true; writes.push(() => rows.set(r.path, data)); },
        create: (r: { path: string }, data: Data) => {
          wrote = true;
          writes.push(() => {
            if (rows.has(r.path)) throw new Error('already exists');
            rows.set(r.path, data);
          });
        },
      });
      writes.forEach((w) => w());
      return result;
    },
  };
  return { db: db as never, rows };
}

describe('the Firestore store: the journal entry and the change are one write', () => {
  const seed = {
    'users/clientAdmin': { organizationId: 'client1', role: 'admin' },
    'users/partnerAdmin': { organizationId: 'partner1', role: 'admin' },
    'users/partnerStaff': { organizationId: 'partner1', role: 'member' },
    'organizations/client1': { name: 'Client One' },
    'organizations/partner1': { name: 'Partner One' },
  };
  const journalOf = (rows: Map<string, Data>) =>
    [...rows.entries()].filter(([path]) => path.startsWith('audit_material_intents/')).map(([, d]) => d);

  it('writes one pending journal entry per change, in the client trail', async () => {
    const f = fakeDb(seed);
    let clock = Date.parse('2026-12-20T16:00:00.000Z');
    const deps: PartnerDeps = { store: firestorePartnerStore(() => f.db), enabled: true, now: () => new Date((clock += 1000)) };
    expect((await acceptPartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, deps)).status).toBe(200);
    expect(f.rows.get('partner_links/partner1_client1')).toMatchObject({ status: 'pending' });
    expect((await confirmPartnerLink(as('partnerAdmin'), { clientOrgId: 'client1' }, deps)).status).toBe(200);
    expect(f.rows.get('partner_links/partner1_client1')).toMatchObject({ status: 'active' });
    expect((await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, deps)).status).toBe(200);
    expect((await removePartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, deps)).body).toMatchObject({ membershipsEnded: 1 });
    const journal = journalOf(f.rows) as Array<{ state: string; eventId: string; envelope: Data }>;
    expect(journal.map((j) => j.envelope.eventType).sort()).toEqual(['partner.accepted', 'partner.confirmed', 'partner.removed', 'partner.staff_assigned']);
    expect(journal.every((j) => j.state === 'pending' && j.envelope.tenantId === 'client1' && /^mat_[0-9a-f]{64}$/.test(j.eventId))).toBe(true);
    expect(f.rows.get('org_memberships/partnerStaff_client1')).toMatchObject({ status: 'removed' });

    // Decline through the same store: an active link and its membership end in one write, with one entry.
    await acceptPartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, deps);
    await confirmPartnerLink(as('partnerAdmin'), { clientOrgId: 'client1' }, deps);
    await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, deps);
    expect((await declinePartnerLink(as('partnerAdmin'), { clientOrgId: 'client1' }, deps)).body).toMatchObject({ status: 'declined', membershipsEnded: 1 });
    expect(f.rows.get('partner_links/partner1_client1')).toMatchObject({ status: 'declined', declinedFrom: 'active' });
    expect(f.rows.get('org_memberships/partnerStaff_client1')).toMatchObject({ status: 'removed' });
    const all = journalOf(f.rows) as Array<{ envelope: Data }>;
    expect(all.filter((j) => j.envelope.eventType === 'partner.declined')).toHaveLength(1);
    expect((await partnerOverview(as('clientAdmin'), deps)).body.partners).toEqual([
      expect.objectContaining({ partnerOrgId: 'partner1', partnerName: 'Partner One', status: 'declined', wasConnected: true }),
    ]);
  });

  it('counts the connected clients with the real store, inside the change, and writes nothing at the limit', async () => {
    const rows: Record<string, Data> = { ...seed, 'partner_plans/partner1': { planId: 'launch', status: 'active' } };
    for (let i = 0; i < 5; i += 1) {
      rows[`partner_links/partner1_c${i}`] = { partnerOrgId: 'partner1', clientOrgId: `c${i}`, status: 'active' };
    }
    rows['partner_links/partner1_client1'] = { partnerOrgId: 'partner1', clientOrgId: 'client1', status: 'pending' };
    const f = fakeDb(rows);
    // The plain read answers "no clients yet" here, so only the read that belongs
    // to the transaction (server/routes/partner.ts) can find the plan full.
    const store = firestorePartnerStore(() => f.db);
    store.listLinksByPartner = async () => [];
    const deps: PartnerDeps = { store, enabled: true, now: () => new Date('2026-12-30T13:00:00.000Z') };
    const refused = await confirmPartnerLink(as('partnerAdmin'), { clientOrgId: 'client1' }, deps);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'partner_client_limit' });
    expect(f.rows.get('partner_links/partner1_client1')).toMatchObject({ status: 'pending' });
    expect(journalOf(f.rows)).toHaveLength(0);
    // One place free: the same request goes through, with its journal entry.
    f.rows.set('partner_links/partner1_c4', { partnerOrgId: 'partner1', clientOrgId: 'c4', status: 'declined' });
    expect((await confirmPartnerLink(as('partnerAdmin'), { clientOrgId: 'client1' }, deps)).status).toBe(200);
    expect(f.rows.get('partner_links/partner1_client1')).toMatchObject({ status: 'active' });
    expect(journalOf(f.rows)).toHaveLength(1);
  });

  it('refuses a change whose journal entry already exists, and writes nothing', async () => {
    const f = fakeDb(seed);
    // A fixed clock: assign, take off, assign again all carry the same time.
    const deps: PartnerDeps = { store: firestorePartnerStore(() => f.db), enabled: true, now: () => new Date('2026-12-20T16:00:00.000Z') };
    await acceptPartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, deps);
    // Same clock, different event type: the confirmation gets its own journal entry.
    await confirmPartnerLink(as('partnerAdmin'), { clientOrgId: 'client1' }, deps);
    await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, deps);
    await unassignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, deps);
    const before = f.rows.get('org_memberships/partnerStaff_client1');
    await expect(assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, deps))
      .rejects.toBeInstanceOf(PartnerAuditCollisionError);
    // The membership stays ended and the trail still matches it.
    expect(f.rows.get('org_memberships/partnerStaff_client1')).toBe(before);
    expect(before).toMatchObject({ status: 'removed' });
    expect(journalOf(f.rows)).toHaveLength(4);
    // A later moment gives a new id, and the change goes through with its event.
    const later: PartnerDeps = { ...deps, now: () => new Date('2026-12-20T16:00:00.001Z') };
    expect((await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, later)).status).toBe(200);
    expect(journalOf(f.rows)).toHaveLength(5);
  });
});

describe('overview: each caller sees only its own side', () => {
  it('lists partners for the client admin, clients and staff for the partner admin, workspaces for the person', async () => {
    const t = setup();
    await connect(t.deps, 'clientAdmin', 'partner1');
    await connect(t.deps, 'client2Admin', 'partner2');
    // A second client asked for partner1 and waits for its answer.
    await acceptPartner(as('client2Admin'), { partnerOrgId: 'partner1' }, t.deps);
    await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps);

    const client = (await partnerOverview(as('clientAdmin'), t.deps)).body as any;
    expect(client.partners).toEqual([{ partnerOrgId: 'partner1', partnerName: 'Partner One', status: 'active', acceptedAt: '2026-12-20T16:00:00.000Z', staffCount: 1 }]);
    expect(client.clients).toEqual([]);
    expect(client.requests).toEqual([]);
    expect(client.workspaces).toEqual([]);
    expect(client.partnerCode).toBe('client1');
    expect(JSON.stringify(client)).not.toContain('partner2');
    expect(JSON.stringify(client)).not.toContain('partnerStaff');

    const partner = (await partnerOverview(as('partnerAdmin'), t.deps)).body as any;
    expect(partner.clients).toEqual([{ clientOrgId: 'client1', clientName: 'Client One', staff: [{ uid: 'partnerStaff', assignedAt: '2026-12-20T16:00:00.000Z' }] }]);
    // The waiting request is listed apart from the clients, and gives the partner nothing else.
    expect(partner.requests).toEqual([{ clientOrgId: 'client2', clientName: 'Client Two', requestedAt: '2026-12-20T16:00:00.000Z', declinedBefore: false }]);
    expect(partner.workspaces).toEqual([]);
    // The asking client sees the pending partner by its code only, never by name.
    const asking = (await partnerOverview(as('client2Admin'), t.deps)).body as any;
    expect(asking.partners).toEqual([
      { partnerOrgId: 'partner1', partnerName: null, status: 'pending', acceptedAt: '2026-12-20T16:00:00.000Z', staffCount: 0 },
      { partnerOrgId: 'partner2', partnerName: 'Partner Two', status: 'active', acceptedAt: '2026-12-20T16:00:00.000Z', staffCount: 0 },
    ]);
    expect(JSON.stringify(asking)).not.toContain('Partner One');

    const staff = (await partnerOverview(as('partnerStaff'), t.deps)).body as any;
    expect(staff.workspaces).toEqual([{ organizationId: 'client1', name: 'Client One', role: 'member' }]);
    expect(staff.partners).toEqual([]);
    expect(staff.clients).toEqual([]);
    expect(staff.requests).toEqual([]);
    expect(staff.partnerCode).toBeNull();

    const member = (await partnerOverview(as('clientMember'), t.deps)).body as any;
    expect(member).toMatchObject({ partners: [], clients: [], workspaces: [] });

    await removePartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps);
    expect(((await partnerOverview(as('partnerStaff'), t.deps)).body as any).workspaces).toEqual([]);
    expect(((await partnerOverview(as('partnerAdmin'), t.deps)).body as any).clients).toEqual([]);
  });
});

describe('switch off: nothing exists', () => {
  it('every operation answers 404 and writes nothing', async () => {
    const t = setup(false);
    for (const r of [
      await acceptPartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps),
      await removePartner(as('clientAdmin'), { partnerOrgId: 'partner1' }, t.deps),
      await confirmPartnerLink(as('partnerAdmin'), { clientOrgId: 'client1' }, t.deps),
      await declinePartnerLink(as('partnerAdmin'), { clientOrgId: 'client1' }, t.deps),
      await assignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps),
      await unassignPartnerStaff(as('partnerAdmin'), { clientOrgId: 'client1', uid: 'partnerStaff' }, t.deps),
      await partnerOverview(as('clientAdmin'), t.deps),
    ]) expect(r.status).toBe(404);
    expect(t.links.size + t.memberships.size).toBe(0);
  });
});

describe('/api/partner over HTTP', () => {
  let close: (() => void) | undefined;
  afterEach(() => close?.());

  async function serve(enabled: boolean) {
    const t = setup(enabled);
    let verified = 0;
    const app = express();
    app.use(express.json());
    app.use('/api/partner', createPartnerRouter({
      deps: () => t.deps,
      verifyIdToken: async (token) => {
        verified += 1;
        if (!token.startsWith('uid:')) throw new Error('bad token');
        return { uid: token.slice(4) };
      },
      perMinute: 1000,
    }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    close = () => server.close();
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/partner`;
    const call = (path: string, uid?: string, body?: unknown) =>
      fetch(base + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', ...(uid ? { Authorization: `Bearer ${uid}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    return { t, call, verified: () => verified };
  }

  it('answers 404 for every route while off, before looking at the token', async () => {
    const s = await serve(false);
    expect((await s.call('/overview', 'uid:clientAdmin')).status).toBe(404);
    expect((await s.call('/links/accept', 'uid:clientAdmin', { partnerOrgId: 'partner1' })).status).toBe(404);
    expect((await s.call('/links/accept', undefined, { partnerOrgId: 'partner1' })).status).toBe(404);
    expect((await s.call('/links/confirm', 'uid:partnerAdmin', { clientOrgId: 'client1' })).status).toBe(404);
    expect((await s.call('/links/decline', 'uid:partnerAdmin', { clientOrgId: 'client1' })).status).toBe(404);
    expect(s.verified()).toBe(0);
  });

  it('needs a valid token, then runs the whole flow', async () => {
    const s = await serve(true);
    expect((await s.call('/overview')).status).toBe(401);
    expect((await s.call('/overview', 'nonsense')).status).toBe(401);
    const accept = await s.call('/links/accept', 'uid:clientAdmin', { partnerOrgId: 'partner1' });
    expect(accept.status).toBe(200);
    expect(accept.headers.get('cache-control')).toBe('no-store');
    expect(await accept.json()).toEqual({ ok: true, partnerOrgId: 'partner1', status: 'pending' });
    // Not confirmed yet: the partner cannot assign anyone.
    expect((await s.call('/memberships/assign', 'uid:partnerAdmin', { clientOrgId: 'client1', uid: 'partnerStaff' })).status).toBe(404);
    expect((await s.call('/links/confirm', 'uid:partnerStaff', { clientOrgId: 'client1' })).status).toBe(403);
    expect((await s.call('/links/confirm', 'uid:partnerAdmin', { clientOrgId: 'client1' })).status).toBe(200);
    expect((await s.call('/memberships/assign', 'uid:partnerAdmin', { clientOrgId: 'client1', uid: 'partnerStaff' })).status).toBe(200);
    const overview = await (await s.call('/overview', 'uid:partnerStaff')).json();
    expect(overview.workspaces).toEqual([{ organizationId: 'client1', name: 'Client One', role: 'member' }]);
    expect((await s.call('/memberships/remove', 'uid:partnerAdmin', { clientOrgId: 'client1', uid: 'partnerStaff' })).status).toBe(200);
    expect((await s.call('/links/decline', 'uid:partnerAdmin', { clientOrgId: 'client1' })).status).toBe(200);
    expect((await s.call('/links/remove', 'uid:clientAdmin', { partnerOrgId: 'partner1' })).status).toBe(200);
    expect((await s.call('/links/accept', 'uid:clientAdmin', [1, 2])).status).toBe(400);
  });
});
