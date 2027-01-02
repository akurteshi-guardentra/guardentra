// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import {
  API_KEYS_COLLECTION,
  API_KEY_CLOSED_KEPT,
  API_KEY_MAX_ACTIVE,
  liveApiKeyAdminStore,
  parseApiKey,
} from '../../server/lib/publicApi/apiKeys';
import {
  authenticateApiKey,
  firestoreApiAuthLoaders,
  liveApiUseRecorder,
  type ApiCaller,
} from '../../server/lib/publicApi/apiAccess';
import { firestoreApiDataStore } from '../../server/lib/publicApi/resources';
import { MATERIAL_AUDIT_COLLECTION } from '../../server/lib/audit/materialIntent';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('#529 API keys and API reads on real Firestore (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  let n = 0;
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const AT = '2027-01-10T10:00:00.000Z';
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'public-api-tests');
    db = getFirestore(app);
  });
  afterAll(async () => { await db.terminate(); await deleteApp(app); });

  const ENTERPRISE = { planId: 'enterprise', subscriptionStatus: 'active' };
  const NO_PLAN = { planId: 'starter' };
  /** `plan` is what the organization document says; `partnerPlan` is the partner's own plan record, if any. */
  async function workspace(plan: Record<string, unknown> = ENTERPRISE, partnerPlan?: Record<string, unknown>) {
    const org = `api-${run}-${n++}`;
    await db.doc(`organizations/${org}`).set({ name: `Org ${org}`, ...plan });
    if (partnerPlan) await db.doc(`partner_plans/${org}`).set(partnerPlan);
    const person = async (role: string, extra: Record<string, unknown> = {}) => {
      const uid = `u-${run}-${n++}`;
      await db.doc(`users/${uid}`).set({ organizationId: org, role, ...extra });
      return uid;
    };
    return { org, person };
  }
  const store = () => liveApiKeyAdminStore(() => db);
  const journal = async (org: string) =>
    (await db.collection(MATERIAL_AUDIT_COLLECTION).get()).docs
      .map((d) => d.data())
      .filter((d) => d.envelope?.tenantId === org);
  const auth = (key: string, requested = '', now = new Date(AT)) =>
    authenticateApiKey(key, requested, { now: () => now, partnerEnabled: true, ...firestoreApiAuthLoaders(db) });

  it('an administrator creates a key: only the hash is stored, and one journal entry names the key without the secret', async () => {
    const { org, person } = await workspace();
    const admin = await person('admin');
    const result = await store().create({ actorUid: admin, name: 'Reporting', at: AT });
    if (result.outcome !== 'created') throw new Error(result.outcome);
    const { keyId, secret } = parseApiKey(result.key)!;
    const stored = (await db.doc(`${API_KEYS_COLLECTION}/${keyId}`).get()).data()!;
    expect(stored).toMatchObject({ organizationId: org, createdBy: admin, name: 'Reporting', createdAt: AT, expiresAt: '2028-01-10T10:00:00.000Z', revokedAt: null, lastUsedOn: null });
    expect(JSON.stringify(stored)).not.toContain(secret);
    expect(stored.secretHash).toMatch(/^[a-f0-9]{64}$/);
    const entries = await journal(org);
    expect(entries).toHaveLength(1);
    expect(entries[0].envelope).toMatchObject({ eventType: 'api_key.created', actorId: admin, objectType: 'api_key', objectId: keyId, payload: { keyName: 'Reporting', keyHint: stored.hint } });
    expect(JSON.stringify(entries[0])).not.toContain(secret);
    expect(JSON.stringify(entries[0])).not.toContain(stored.secretHash);

    const listed = await store().list({ actorUid: admin, at: AT });
    expect(listed).toMatchObject({ outcome: 'ok', keys: [{ id: keyId, name: 'Reporting', mine: true, active: true }] });
    expect(JSON.stringify(listed)).not.toContain(stored.secretHash);
  });

  it('refuses members, unclaimed seats, people without a workspace and workspaces without API access; nothing is written', async () => {
    const { org, person } = await workspace();
    const member = await person('member');
    const unclaimed = await person('admin', { seatCountApplied: false });
    for (const uid of [member, unclaimed, `nobody-${run}`]) {
      expect(await store().create({ actorUid: uid, name: 'x', at: AT })).toEqual({ outcome: 'not_admin' });
      expect(await store().list({ actorUid: uid, at: AT })).toEqual({ outcome: 'not_admin' });
    }
    const notIncluded: Array<[Record<string, unknown>, Record<string, unknown>?]> = [
      [NO_PLAN],
      [{ planId: 'business', subscriptionStatus: 'active' }],
      // The Enterprise plan counts only while it is paid.
      [{ planId: 'enterprise' }],
      [{ planId: 'enterprise', subscriptionStatus: 'canceled' }],
      [{ planId: 'enterprise', subscriptionStatus: 'incomplete' }],
      // A hand-written field on the organization document counts for nothing.
      [{ planId: 'starter', apiAccess: true, apiIntegrations: true, enabled: true }],
      // Partner plans below Elite, and an Elite plan that has ended.
      [NO_PLAN, { planId: 'scale', status: 'active' }],
      [NO_PLAN, { planId: 'elite', status: 'ended' }],
      [NO_PLAN, { planId: 'elite' }],
    ];
    for (const [plan, partnerPlan] of notIncluded) {
      const w = await workspace(plan, partnerPlan);
      const admin = await w.person('admin');
      expect(await store().create({ actorUid: admin, name: 'x', at: AT })).toEqual({ outcome: 'no_api_access' });
      expect(await store().list({ actorUid: admin, at: AT })).toEqual({ outcome: 'ok', keys: [], maxActive: API_KEY_MAX_ACTIVE, canCreate: false });
      expect(await journal(w.org)).toEqual([]);
    }
    expect((await db.collection(API_KEYS_COLLECTION).where('organizationId', '==', org).get()).size).toBe(0);
    expect(await journal(org)).toEqual([]);
  });

  it('at most five working keys; a revoked one frees a place', async () => {
    const { person } = await workspace();
    const admin = await person('admin');
    const made: string[] = [];
    for (let i = 0; i < API_KEY_MAX_ACTIVE; i += 1) {
      const r = await store().create({ actorUid: admin, name: `k${i}`, at: AT });
      if (r.outcome !== 'created') throw new Error(r.outcome);
      made.push(r.view.id);
    }
    expect(await store().create({ actorUid: admin, name: 'one more', at: AT })).toEqual({ outcome: 'too_many' });
    expect(await store().revoke({ actorUid: admin, keyId: made[0], at: AT })).toEqual({ outcome: 'revoked' });
    expect((await store().create({ actorUid: admin, name: 'one more', at: AT })).outcome).toBe('created');
  });

  it('five working keys also when several administrators create at the same moment', async () => {
    const { org, person } = await workspace();
    const admins = await Promise.all(Array.from({ length: 4 }, () => person('admin')));
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => store().create({ actorUid: admins[i % admins.length], name: `k${i}`, at: AT })),
    );
    expect(results.filter((r) => r.outcome === 'created')).toHaveLength(API_KEY_MAX_ACTIVE);
    expect(results.filter((r) => r.outcome === 'too_many')).toHaveLength(12 - API_KEY_MAX_ACTIVE);
    expect((await db.collection(API_KEYS_COLLECTION).where('organizationId', '==', org).get()).size).toBe(API_KEY_MAX_ACTIVE);
    expect((await journal(org)).filter((e) => e.envelope.eventType === 'api_key.created')).toHaveLength(API_KEY_MAX_ACTIVE);
  });

  it('without API access the keys are still listed and can be revoked; a key whose creator was demoted is marked', async () => {
    const { org, person } = await workspace();
    const first = await person('admin');
    const second = await person('admin');
    const a = await store().create({ actorUid: first, name: 'By first', at: AT });
    const b = await store().create({ actorUid: second, name: 'By second', at: '2027-01-10T11:00:00.000Z' });
    if (a.outcome !== 'created' || b.outcome !== 'created') throw new Error('setup');
    await db.doc(`users/${first}`).update({ role: 'member' });
    await db.doc(`organizations/${org}`).update({ subscriptionStatus: 'canceled' });

    const listed = await store().list({ actorUid: second, at: AT });
    expect(listed).toMatchObject({
      outcome: 'ok', canCreate: false,
      keys: [
        { id: b.view.id, mine: true, active: true, creatorActive: true },
        { id: a.view.id, mine: false, active: true, creatorActive: false },
      ],
    });
    expect(await store().revoke({ actorUid: second, keyId: a.view.id, at: AT })).toEqual({ outcome: 'revoked' });
    expect(await store().create({ actorUid: second, name: 'no', at: AT })).toEqual({ outcome: 'no_api_access' });
  });

  it('revoking: one entry, at once, only inside the own workspace; a second revoke changes nothing', async () => {
    const a = await workspace();
    const adminA = await a.person('admin');
    const memberA = await a.person('member');
    const b = await workspace();
    const adminB = await b.person('admin');
    const created = await store().create({ actorUid: adminA, name: 'A key', at: AT });
    if (created.outcome !== 'created') throw new Error(created.outcome);
    const keyId = created.view.id;
    expect((await auth(created.key)).ok).toBe(true);

    expect(await store().revoke({ actorUid: adminB, keyId, at: AT })).toEqual({ outcome: 'not_found' });
    expect(await store().revoke({ actorUid: memberA, keyId, at: AT })).toEqual({ outcome: 'not_admin' });
    expect((await auth(created.key)).ok).toBe(true);
    expect(await journal(b.org)).toEqual([]);

    const later = '2027-01-11T08:00:00.000Z';
    expect(await store().revoke({ actorUid: adminA, keyId, at: later })).toEqual({ outcome: 'revoked' });
    expect(await auth(created.key, '', new Date(later))).toMatchObject({ ok: false, refusal: { status: 401 } });
    expect(await store().revoke({ actorUid: adminA, keyId, at: later })).toEqual({ outcome: 'already_revoked' });
    const types = (await journal(a.org)).map((e) => e.envelope.eventType).sort();
    expect(types).toEqual(['api_key.created', 'api_key.revoked']);
    const stored = (await db.doc(`${API_KEYS_COLLECTION}/${keyId}`).get()).data()!;
    expect(stored).toMatchObject({ revokedAt: later, revokedBy: adminA });
  });

  it('a key stops at its end date, when the plan is no longer paid, and when its creator is no longer an administrator', async () => {
    const { org, person } = await workspace();
    const admin = await person('admin');
    const created = await store().create({ actorUid: admin, name: 'k', at: AT });
    if (created.outcome !== 'created') throw new Error(created.outcome);
    expect(await auth(created.key)).toMatchObject({ ok: true, caller: { uid: admin, workspace: { via: 'home', organizationId: org } } });
    expect(await auth(created.key, '', new Date('2028-01-10T10:00:00.000Z'))).toMatchObject({ ok: false, refusal: { status: 401 } });

    await db.doc(`organizations/${org}`).update({ subscriptionStatus: 'canceled' });
    expect(await auth(created.key)).toMatchObject({ ok: false, refusal: { status: 403, code: 'plan_feature_required' } });
    await db.doc(`organizations/${org}`).update({ subscriptionStatus: 'past_due' });
    expect(await auth(created.key)).toMatchObject({ ok: true });

    await db.doc(`users/${admin}`).update({ role: 'member' });
    expect(await auth(created.key)).toMatchObject({ ok: false, refusal: { code: 'key_owner_inactive' } });
    await db.doc(`users/${admin}`).delete();
    expect(await auth(created.key)).toMatchObject({ ok: false, refusal: { code: 'key_owner_inactive' } });
  });

  it('a partner on its own Enterprise plan reads its own workspace through a key, but a client only with the Elite partner plan', async () => {
    const partner = await workspace(ENTERPRISE, { planId: 'scale', status: 'active' });
    const partnerAdmin = await partner.person('admin');
    const client = await workspace(NO_PLAN);
    await db.doc(`partner_links/${partner.org}_${client.org}`).set({ partnerOrgId: partner.org, clientOrgId: client.org, status: 'active' });
    await db.doc(`org_memberships/${partnerAdmin}_${client.org}`).set({ uid: partnerAdmin, organizationId: client.org, partnerOrgId: partner.org, role: 'member', status: 'active' });
    const created = await store().create({ actorUid: partnerAdmin, name: 'k', at: AT });
    if (created.outcome !== 'created') throw new Error(created.outcome);
    expect(await auth(created.key)).toMatchObject({ ok: true, caller: { workspace: { via: 'home' } } });
    expect(await auth(created.key, client.org)).toMatchObject({ ok: false, refusal: { status: 403, code: 'plan_feature_required' } });
    await db.doc(`partner_plans/${partner.org}`).set({ planId: 'elite', status: 'active' });
    expect(await auth(created.key, client.org)).toMatchObject({ ok: true, caller: { workspace: { via: 'partner', organizationId: client.org } } });
  });

  it('many keys over time: old closed records are trimmed when a key is created, so rotation never locks a workspace out', async () => {
    const { org, person } = await workspace();
    const admin = await person('admin');
    let last = '';
    for (let i = 0; i < API_KEY_CLOSED_KEPT + 8; i++) {
      const at = new Date(Date.parse(AT) + i * 60_000).toISOString();
      const made = await store().create({ actorUid: admin, name: `k${i}`, at });
      if (made.outcome !== 'created') throw new Error(`${i}: ${made.outcome}`);
      last = made.view.id;
      expect(await store().revoke({ actorUid: admin, keyId: made.view.id, at })).toEqual({ outcome: 'revoked' });
    }
    const records = await db.collection(API_KEYS_COLLECTION).where('organizationId', '==', org).get();
    // The last creation saw 27 closed records and kept the newest 20; its own record was added and then revoked.
    expect(records.size).toBe(API_KEY_CLOSED_KEPT + 1);
    expect(records.docs.some((d) => d.id === last)).toBe(true);
    expect(records.docs.some((d) => d.data().name === 'k0')).toBe(false);
    // The journal still has every creation and revocation.
    const types = (await journal(org)).map((e) => e.envelope.eventType);
    expect(types.filter((t) => t === 'api_key.created')).toHaveLength(API_KEY_CLOSED_KEPT + 8);
    expect(types.filter((t) => t === 'api_key.revoked')).toHaveLength(API_KEY_CLOSED_KEPT + 8);
  });

  it('use is journalled once per key, workspace and day, in the workspace that is read; a revoked key records nothing', async () => {
    // The partner holds the Elite partner plan and no direct plan; the client has no plan with the API.
    const partner = await workspace(NO_PLAN, { planId: 'elite', status: 'active' });
    const partnerAdmin = await partner.person('admin');
    const client = await workspace(NO_PLAN);
    await db.doc(`partner_links/${partner.org}_${client.org}`).set({ partnerOrgId: partner.org, clientOrgId: client.org, status: 'active' });
    await db.doc(`org_memberships/${partnerAdmin}_${client.org}`).set({ uid: partnerAdmin, organizationId: client.org, partnerOrgId: partner.org, role: 'member', status: 'active' });
    const created = await store().create({ actorUid: partnerAdmin, name: 'Partner key', at: AT });
    if (created.outcome !== 'created') throw new Error(created.outcome);

    const own = await auth(created.key);
    const inClient = await auth(created.key, client.org);
    if (!own.ok || !inClient.ok) throw new Error('expected access');
    expect(inClient.caller.workspace).toMatchObject({ via: 'partner', organizationId: client.org, partnerOrgId: partner.org });

    // Two server processes, each with its own memory.
    const first = liveApiUseRecorder(() => db);
    const second = liveApiUseRecorder(() => db);
    const day1 = new Date('2027-01-10T23:59:00.000Z');
    await first(inClient.caller, day1);
    await first(inClient.caller, day1);
    await second(inClient.caller, day1);
    await first(own.caller, day1);
    await first(inClient.caller, new Date('2027-01-11T00:01:00.000Z'));

    const clientEntries = (await journal(client.org)).filter((e) => e.envelope.eventType === 'api_key.used');
    expect(clientEntries.map((e) => e.envelope.payload.day).sort()).toEqual(['2027-01-10', '2027-01-11']);
    expect(clientEntries[0].envelope).toMatchObject({
      actorId: partnerAdmin, objectId: created.view.id,
      payload: { keyName: 'Partner key', via: 'api_key', homeOrganizationId: partner.org, actingOrganizationId: client.org, partnerOrgId: partner.org },
    });
    const ownEntries = (await journal(partner.org)).filter((e) => e.envelope.eventType === 'api_key.used');
    expect(ownEntries).toHaveLength(1);
    expect(ownEntries[0].envelope.payload.actingOrganizationId).toBeUndefined();
    expect((await db.doc(`${API_KEYS_COLLECTION}/${created.view.id}`).get()).data()!.lastUsedOn).toBe('2027-01-11');

    // Removing the partner ends the key's access to the client.
    await db.doc(`partner_links/${partner.org}_${client.org}`).update({ status: 'removed' });
    expect(await auth(created.key, client.org)).toMatchObject({ ok: false, refusal: { status: 403, code: 'workspace_access_denied' } });

    // Revoked between the key check and the entry: the recorder throws and writes nothing.
    await store().revoke({ actorUid: partnerAdmin, keyId: created.view.id, at: '2027-01-12T00:00:00.000Z' });
    const fresh = liveApiUseRecorder(() => db);
    await expect(fresh(own.caller as ApiCaller, new Date('2027-01-12T09:00:00.000Z'))).rejects.toThrow();
    expect((await journal(partner.org)).filter((e) => e.envelope.eventType === 'api_key.used')).toHaveLength(1);
  });

  it('data reads: bound to one workspace, in id order with a cursor, and cut down to the listed fields', async () => {
    const a = await workspace();
    const b = await workspace();
    const ids = ['v-a', 'v-b', 'v-c'].map((x) => `${x}-${a.org}`);
    for (const id of ids) {
      await db.doc(`vendors/${id}`).set({ organizationId: a.org, name: id, status: 'Active', primaryContactEmail: 'x@example.test', riskScore: 50, attachments: [{ storagePath: 'p' }] });
    }
    await db.doc(`vendors/v-other-${b.org}`).set({ organizationId: b.org, name: 'Other' });
    await db.doc(`assessments/as-1-${a.org}`).set({ organizationId: a.org, vendorId: ids[0], status: 'Completed', decisionOutcome: 'approved', decisionNotes: 'private', answers: { q: 'a' }, inviteEmail: 'v@example.test' });
    await db.doc(`assessments/as-2-${a.org}`).set({ organizationId: a.org, vendorId: ids[1], status: 'Sent' });
    await db.doc(`assessments/as-3-${b.org}`).set({ organizationId: b.org, vendorId: ids[0], status: 'Sent' });

    const data = firestoreApiDataStore(() => db);
    const page1 = await data.listVendors({ organizationId: a.org, limit: 2, after: '' });
    expect(page1.map((r) => r.id)).toEqual(ids.slice(0, 2));
    const page2 = await data.listVendors({ organizationId: a.org, limit: 2, after: ids[1] });
    expect(page2.map((r) => r.id)).toEqual([ids[2]]);
    for (const row of [...page1, ...page2]) {
      expect(Object.keys(row.data).sort()).toEqual(['name', 'organizationId', 'status']);
    }
    expect(Object.keys((await data.getVendor(ids[0]))!).sort()).toEqual(['name', 'organizationId', 'status']);
    expect(await data.getVendor(`missing-${a.org}`)).toBeNull();

    const byVendor = await data.listAssessments({ organizationId: a.org, limit: 10, after: '', vendorId: ids[0] });
    expect(byVendor.map((r) => r.id)).toEqual([`as-1-${a.org}`]);
    expect(JSON.stringify(byVendor)).not.toMatch(/private|example\.test|answers/);
    expect((await data.listAssessments({ organizationId: a.org, limit: 10, after: '' })).map((r) => r.id)).toEqual([`as-1-${a.org}`, `as-2-${a.org}`]);
    const one = (await data.getAssessment(`as-1-${a.org}`))!;
    expect(one).toEqual({ organizationId: a.org, vendorId: ids[0], status: 'Completed', decisionOutcome: 'approved' });
    expect(await data.getOrganizationName(a.org)).toBe(`Org ${a.org}`);
  });
});
