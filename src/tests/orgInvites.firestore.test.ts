// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { INVITE_COLLECTION, liveOrgInviteStore, type InviteRole } from '../../server/lib/orgInvites';
import { MATERIAL_AUDIT_COLLECTION } from '../../server/lib/audit/materialIntent';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('#436 B4: inviting a teammate, real Firestore transaction (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  let n = 0;
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'org-invite-tests');
    db = getFirestore(app);
  });
  afterAll(async () => { await db.terminate(); await deleteApp(app); });

  async function workspace(seatCount = 1, seatCap: number | undefined = 3) {
    const org = `oi-${run}-${n++}`;
    await db.doc(`organizations/${org}`).set({ name: 'Customer Co', seatCount, ...(seatCap === undefined ? {} : { seatCap }) });
    const person = async (role: string, extra: Record<string, unknown> = {}) => {
      const uid = `u-${run}-${n++}`;
      await db.doc(`users/${uid}`).set({ organizationId: org, role, ...extra });
      return uid;
    };
    return { org, person };
  }
  const store = () => liveOrgInviteStore(() => db);
  const AT = '2026-12-23T12:00:00.000Z';
  const invite = (actorUid: string, email = 'new@example.test', role: InviteRole = 'member') =>
    store().create({ actorUid, actorEmail: 'admin@example.test', email, role, at: AT });
  const invitesOf = async (org: string) =>
    (await db.collection(INVITE_COLLECTION).where('organizationId', '==', org).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  const audits = async (org: string, eventType?: string) =>
    (await db.collection(MATERIAL_AUDIT_COLLECTION).get()).docs
      .map((d) => d.data())
      .filter((d) => d.envelope?.tenantId === org && (!eventType || d.envelope?.eventType === eventType));

  it('saves the invitation and one audit entry together', async () => {
    const { org, person } = await workspace();
    const a = await person('admin');
    const result = await invite(a, 'new@example.test', 'admin');
    expect(result.outcome).toBe('created');
    const rows = await invitesOf(org);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      email: 'new@example.test', role: 'admin', status: 'pending', createdAt: AT, invitedByUid: a, invitedByEmail: 'admin@example.test',
    });
    const journal = await audits(org, 'member.invited');
    expect(journal).toHaveLength(1);
    expect(journal[0].state).toBe('pending');
    expect(journal[0].envelope).toMatchObject({
      actorId: a, actorType: 'user', objectType: 'organization', objectId: org, createdAt: AT,
      payload: { inviteId: rows[0].id, memberEmail: 'new@example.test', toRole: 'admin' },
    });
  });

  it('does not make a second invitation or a second entry for the same open address', async () => {
    const { org, person } = await workspace();
    const a = await person('admin');
    const first = await invite(a);
    const second = await invite(a);
    expect(second).toMatchObject({ outcome: 'already_pending', inviteId: (first as any).inviteId, role: 'member' });
    expect(await invitesOf(org)).toHaveLength(1);
    expect(await audits(org)).toHaveLength(1);
  });

  it('two requests at the same moment make one invitation', async () => {
    const { org, person } = await workspace();
    const a = await person('admin');
    const results = await Promise.all([invite(a), invite(a)]);
    expect(results.map((r) => r.outcome).sort()).toEqual(['already_pending', 'created']);
    expect(await invitesOf(org)).toHaveLength(1);
    expect(await audits(org)).toHaveLength(1);
  });

  it('writes nothing for a member, an unseated administrator or a stranger', async () => {
    const { org, person } = await workspace();
    for (const uid of [
      await person('member'),
      await person('admin', { seatCountApplied: false }),
      await person('viewer'),
      `nobody-${run}`,
    ]) {
      expect((await invite(uid)).outcome).toBe('not_admin');
    }
    expect(await invitesOf(org)).toHaveLength(0);
    expect(await audits(org)).toHaveLength(0);
  });

  it('always invites into the administrator\'s own organization', async () => {
    const mine = await workspace();
    const other = await workspace();
    const a = await mine.person('admin');
    await invite(a);
    expect(await invitesOf(mine.org)).toHaveLength(1);
    expect(await invitesOf(other.org)).toHaveLength(0);
    expect(await audits(other.org)).toHaveLength(0);
  });

  it('an open invitation holds a seat: no more invitations than free seats, also when sent at the same moment', async () => {
    const mine = await workspace(1, 3);
    const admin = await mine.person('admin');
    expect((await invite(admin, 'one@example.test')).outcome).toBe('created');
    expect((await invite(admin, 'two@example.test')).outcome).toBe('created');
    expect((await invite(admin, 'three@example.test')).outcome).toBe('no_seat');
    expect(await invitesOf(mine.org)).toHaveLength(2);

    // A withdrawn invitation gives its seat back.
    const [first] = await invitesOf(mine.org);
    await store().revoke({ actorUid: admin, inviteId: first.id, at: AT });
    expect((await invite(admin, 'three@example.test')).outcome).toBe('created');

    const burst = await workspace(2, 3);
    const burstAdmin = await burst.person('admin');
    const results = await Promise.all(
      ['a', 'b', 'c', 'd', 'e'].map((name) => invite(burstAdmin, `${name}@example.test`)),
    );
    expect(results.filter((r) => r.outcome === 'created')).toHaveLength(1);
    expect(results.filter((r) => r.outcome === 'no_seat')).toHaveLength(4);
    expect((await invitesOf(burst.org)).filter((i) => (i as { status?: string }).status === 'pending')).toHaveLength(1);
  });

  it('writes nothing when every seat is in use, with the default cap of 3 too', async () => {
    const full = await workspace(3, 3);
    expect((await invite(await full.person('admin'))).outcome).toBe('no_seat');
    const defaultCap = await workspace(3, undefined);
    expect((await invite(await defaultCap.person('admin'))).outcome).toBe('no_seat');
    for (const org of [full.org, defaultCap.org]) {
      expect(await invitesOf(org)).toHaveLength(0);
      expect(await audits(org)).toHaveLength(0);
    }
  });

  it('withdraws an open invitation once, with one entry', async () => {
    const { org, person } = await workspace();
    const a = await person('admin');
    const { inviteId } = (await invite(a)) as { inviteId: string };
    expect((await store().revoke({ actorUid: a, inviteId, at: AT })).outcome).toBe('revoked');
    expect((await db.doc(`${INVITE_COLLECTION}/${inviteId}`).get()).data()).toMatchObject({
      status: 'revoked', revokedAt: AT, revokedByUid: a, email: 'new@example.test', role: 'member',
    });
    expect((await store().revoke({ actorUid: a, inviteId, at: AT })).outcome).toBe('unchanged');
    const journal = await audits(org, 'member.invite_revoked');
    expect(journal).toHaveLength(1);
    expect(journal[0].envelope.payload).toMatchObject({ inviteId, memberEmail: 'new@example.test', toRole: 'member' });
    // The address can be invited again afterwards, as a new invitation.
    expect((await invite(a)).outcome).toBe('created');
  });

  it('an administrator of another organization cannot withdraw it and learns nothing', async () => {
    const mine = await workspace();
    const other = await workspace();
    const a = await mine.person('admin');
    const stranger = await other.person('admin');
    const { inviteId } = (await invite(a)) as { inviteId: string };
    expect((await store().revoke({ actorUid: stranger, inviteId, at: AT })).outcome).toBe('not_found');
    expect((await store().revoke({ actorUid: stranger, inviteId: 'does-not-exist', at: AT })).outcome).toBe('not_found');
    expect((await db.doc(`${INVITE_COLLECTION}/${inviteId}`).get()).data()?.status).toBe('pending');
    expect(await audits(other.org)).toHaveLength(0);
    expect(await audits(mine.org, 'member.invite_revoked')).toHaveLength(0);
  });

  it('a member cannot withdraw, and an accepted invitation stays accepted', async () => {
    const { org, person } = await workspace();
    const a = await person('admin');
    const m = await person('member');
    const { inviteId } = (await invite(a)) as { inviteId: string };
    expect((await store().revoke({ actorUid: m, inviteId, at: AT })).outcome).toBe('not_admin');
    await db.doc(`${INVITE_COLLECTION}/${inviteId}`).update({ status: 'accepted' });
    expect((await store().revoke({ actorUid: a, inviteId, at: AT })).outcome).toBe('closed');
    expect((await db.doc(`${INVITE_COLLECTION}/${inviteId}`).get()).data()?.status).toBe('accepted');
    expect(await audits(org, 'member.invite_revoked')).toHaveLength(0);
  });
});
