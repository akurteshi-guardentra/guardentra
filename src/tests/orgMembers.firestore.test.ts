// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { liveMemberChangeStore, type MemberAction } from '../../server/lib/orgMembers';
import { resolveWorkspaceAccess } from '../../server/lib/partner/workspaceAccess';
import { MATERIAL_AUDIT_COLLECTION } from '../../server/lib/audit/materialIntent';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('removing a member and changing a role, real Firestore transaction (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  let n = 0;
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'org-member-tests');
    db = getFirestore(app);
  });
  afterAll(async () => { await db.terminate(); await deleteApp(app); });

  async function workspace(seatCount = 3) {
    const org = `om-${run}-${n++}`;
    await db.doc(`organizations/${org}`).set({ name: 'Customer Co', seatCount, seatCap: 3 });
    const person = async (role: string, extra: Record<string, unknown> = {}) => {
      const uid = `u-${run}-${n++}`;
      await db.doc(`users/${uid}`).set({ organizationId: org, role, email: `${uid}@example.test`, ...extra });
      return uid;
    };
    return { org, person };
  }
  const apply = (actorUid: string, targetUid: string, action: MemberAction, targetSignInEmail = `${targetUid}@example.test`) =>
    liveMemberChangeStore(() => db).apply({ actorUid, targetUid, action, at: new Date().toISOString(), targetSignInEmail });
  const profile = async (uid: string) => (await db.doc(`users/${uid}`).get()).data();
  const seats = async (org: string) => (await db.doc(`organizations/${org}`).get()).data()?.seatCount;
  const audits = async (org: string, eventType: string) =>
    (await db.collection(MATERIAL_AUDIT_COLLECTION).get()).docs
      .map((d) => d.data())
      .filter((d) => d.envelope?.tenantId === org && d.envelope?.eventType === eventType);

  it('changes a role and records it', async () => {
    const { org, person } = await workspace();
    const a = await person('admin');
    const m = await person('member');
    expect((await apply(a, m, { type: 'role', role: 'admin' })).outcome).toBe('changed');
    expect((await profile(m))?.role).toBe('admin');
    const journal = await audits(org, 'member.role_changed');
    expect(journal).toHaveLength(1);
    expect(journal[0].envelope.payload).toMatchObject({ memberUid: m, fromRole: 'member', toRole: 'admin' });
    expect(journal[0].envelope.actorId).toBe(a);
    expect((await apply(a, m, { type: 'role', role: 'admin' })).outcome).toBe('unchanged');
    expect(await audits(org, 'member.role_changed')).toHaveLength(1);
    expect(await seats(org)).toBe(3);
  });

  it('removes a member: profile gone, seat given back, invitations closed, one audit entry', async () => {
    const { org, person } = await workspace(3);
    const a = await person('admin');
    const m = await person('member', { inviteId: 'x', seatCountApplied: true });
    const email = `${m}@example.test`;
    await db.doc(`org_invites/acc-${m}`).set({ organizationId: org, email, status: 'accepted', acceptedByUid: m });
    await db.doc(`org_invites/pen-${m}`).set({ organizationId: org, email, status: 'pending' });
    await db.doc(`org_invites/rev-${m}`).set({ organizationId: org, email, status: 'revoked' });
    await db.doc(`org_invites/uid-${m}`).set({ organizationId: org, email: 'old.address@example.test', status: 'accepted', acceptedByUid: m });
    await db.doc(`org_invites/other-${m}`).set({ organizationId: 'another-org', email, status: 'pending' });
    await db.doc(`org_invites/else-${m}`).set({ organizationId: org, email: 'someone.else@example.test', status: 'pending' });

    expect((await apply(a, m, { type: 'remove' })).outcome).toBe('changed');
    expect(await profile(m)).toBeUndefined();
    expect(await seats(org)).toBe(2);
    const invite = async (id: string) => (await db.doc(`org_invites/${id}`).get()).data()!;
    // Every invitation of this person is closed and no longer carries an address.
    for (const id of [`acc-${m}`, `pen-${m}`, `rev-${m}`, `uid-${m}`]) {
      expect(await invite(id), id).toMatchObject({ status: 'removed', email: '', removedBy: a });
    }
    expect((await invite(`acc-${m}`)).removedEmail).toBe(email);
    expect(await invite(`other-${m}`)).toMatchObject({ status: 'pending', email });
    expect(await invite(`else-${m}`)).toMatchObject({ status: 'pending', email: 'someone.else@example.test' });
    const journal = await audits(org, 'member.removed');
    expect(journal).toHaveLength(1);
    expect(journal[0].envelope.payload).toMatchObject({ memberUid: m, memberEmail: email, role: 'member' });
    // A second request finds nobody.
    expect((await apply(a, m, { type: 'remove' })).outcome).toBe('not_found');
    expect(await seats(org)).toBe(2);
  });

  it('ends the client assignments a removed person had through this organization, so a new invitation opens nothing', async () => {
    const { org, person } = await workspace();
    const a = await person('admin');
    const m = await person('member');
    const colleague = await person('member');
    const clients = [`cl-${run}-${n++}`, `cl-${run}-${n++}`];
    const assignment = (uid: string, client: string) => db.doc(`org_memberships/${uid}_${client}`);
    const assign = (uid: string, client: string, extra: Record<string, unknown> = {}) =>
      assignment(uid, client).set({ uid, organizationId: client, partnerOrgId: org, role: 'member', status: 'active', assignedBy: a, ...extra });
    for (const client of clients) {
      await db.doc(`partner_links/${org}_${client}`).set({ partnerOrgId: org, clientOrgId: client, status: 'active' });
      await assign(m, client);
    }
    await assign(colleague, clients[0]);
    await assign(m, `ended-${clients[0]}`, { status: 'removed', removedBy: 'earlier' });
    await assign(m, `other-${clients[0]}`, { partnerOrgId: 'another-partner' });
    const access = async (uid: string, client: string) =>
      resolveWorkspaceAccess({
        uid,
        homeOrganizationId: org,
        requestedOrganizationId: client,
        enabled: true,
        loadMembership: async (id) => (await db.doc(`org_memberships/${id}`).get()).data() ?? null,
        loadPartnerLink: async (id) => (await db.doc(`partner_links/${id}`).get()).data() ?? null,
      }).then((r) => r.allowed);
    expect(await access(m, clients[0])).toBe(true);

    // A role change leaves the assignments alone.
    expect((await apply(a, m, { type: 'role', role: 'admin' })).outcome).toBe('changed');
    expect(await access(m, clients[0])).toBe(true);

    expect((await apply(a, m, { type: 'remove' })).outcome).toBe('changed');
    for (const client of clients) {
      expect((await assignment(m, client).get()).data()).toMatchObject({ status: 'removed', removedBy: a, assignedBy: a });
      const journal = await audits(client, 'partner.staff_removed');
      expect(journal).toHaveLength(1);
      expect(journal[0].envelope).toMatchObject({
        actorId: a,
        objectType: 'org_membership',
        objectId: `${m}_${client}`,
        payload: { staffUid: m, homeOrganizationId: org, actingOrganizationId: client, partnerOrgId: org },
      });
    }
    // Invited back: the old assignments stay ended.
    await db.doc(`users/${m}`).set({ organizationId: org, role: 'member' });
    expect(await access(m, clients[0])).toBe(false);
    expect(await access(m, clients[1])).toBe(false);
    // Nobody else's assignment, no ended one and no other partner's is touched.
    expect(await access(colleague, clients[0])).toBe(true);
    expect((await assignment(m, `ended-${clients[0]}`).get()).data()).toMatchObject({ status: 'removed', removedBy: 'earlier' });
    expect((await assignment(m, `other-${clients[0]}`).get()).data()?.status).toBe('active');
  });

  it('a refused removal ends no assignment', async () => {
    const { org, person } = await workspace();
    const m = await person('member');
    const colleague = await person('member');
    const ref = db.doc(`org_memberships/${colleague}_cl-refused-${run}`);
    await ref.set({ uid: colleague, organizationId: `cl-refused-${run}`, partnerOrgId: org, role: 'member', status: 'active' });
    expect((await apply(m, colleague, { type: 'remove' })).outcome).toBe('not_admin');
    expect((await ref.get()).data()?.status).toBe('active');
  });

  it('an invite seat that was never counted is not given back, and the count never drops below one', async () => {
    const { org, person } = await workspace(2);
    const a = await person('admin');
    const unclaimed = await person('member', { seatCountApplied: false });
    expect((await apply(a, unclaimed, { type: 'remove' })).outcome).toBe('changed');
    expect(await seats(org)).toBe(2);
    const low = await workspace(1);
    const la = await low.person('admin');
    const lm = await low.person('member');
    expect((await apply(la, lm, { type: 'remove' })).outcome).toBe('changed');
    expect(await seats(low.org)).toBe(1);
  });

  it('refuses a member, another organization, and oneself, and changes nothing', async () => {
    const one = await workspace();
    const two = await workspace();
    const a = await one.person('admin');
    const m = await one.person('member');
    const m2 = await one.person('member');
    const outsider = await two.person('admin');
    const victim = await two.person('member');
    expect((await apply(m, m2, { type: 'remove' })).outcome).toBe('not_admin');
    expect((await apply(m, a, { type: 'role', role: 'member' })).outcome).toBe('not_admin');
    expect((await apply(a, victim, { type: 'remove' })).outcome).toBe('not_found');
    expect((await apply(outsider, m, { type: 'role', role: 'admin' })).outcome).toBe('not_found');
    expect((await apply(a, a, { type: 'remove' })).outcome).toBe('self');
    expect((await apply(a, a, { type: 'role', role: 'member' })).outcome).toBe('self');
    expect((await apply('nobody', m, { type: 'remove' })).outcome).toBe('not_admin');
    for (const uid of [a, m, m2, victim]) expect(await profile(uid)).toBeDefined();
    expect((await profile(m))?.role).toBe('member');
    expect((await profile(a))?.role).toBe('admin');
    expect(await seats(one.org)).toBe(3);
    expect(await audits(one.org, 'member.removed')).toHaveLength(0);
    expect(await audits(two.org, 'member.removed')).toHaveLength(0);
  });

  it('two administrators acting on each other at the same moment cannot leave the organization without one', async () => {
    for (let round = 0; round < 2; round++) {
      const { person } = await workspace();
      const a = await person('admin');
      const b = await person('admin');
      const results = await Promise.all([
        apply(a, b, { type: 'role', role: 'member' }),
        apply(b, a, { type: 'role', role: 'member' }),
      ]);
      const roles = [(await profile(a))?.role, (await profile(b))?.role];
      expect(roles.filter((r) => r === 'admin')).toHaveLength(1);
      expect(results.filter((r) => r.outcome === 'changed')).toHaveLength(1);
      const c = await person('admin');
      const d = await person('admin');
      await Promise.all([apply(c, d, { type: 'remove' }), apply(d, c, { type: 'remove' })]);
      expect([await profile(c), await profile(d)].filter(Boolean)).toHaveLength(1);
    }
  }, 120_000);

  it('goes by the sign-in address, not by the address the member wrote on their own profile', async () => {
    const { org, person } = await workspace();
    const a = await person('admin');
    const m = await person('member', { email: 'ceo@example.test' });
    await db.doc(`org_invites/ceo-${m}`).set({ organizationId: org, email: 'ceo@example.test', status: 'pending' });
    await db.doc(`org_invites/real-${m}`).set({ organizationId: org, email: 'real@example.test', status: 'accepted' });
    expect((await apply(a, m, { type: 'remove' }, 'Real@Example.test')).outcome).toBe('changed');
    expect((await db.doc(`org_invites/ceo-${m}`).get()).data()).toMatchObject({ status: 'pending', email: 'ceo@example.test' });
    expect((await db.doc(`org_invites/real-${m}`).get()).data()).toMatchObject({ status: 'removed', email: '' });
    const journal = await audits(org, 'member.removed');
    expect(journal[0].envelope.payload.memberEmail).toBe('real@example.test');
  });
});
