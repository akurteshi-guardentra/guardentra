// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { liveSsoStore, ssoDomainRef, ssoSettingsRef } from '../../server/lib/sso/ssoStore';
import { MATERIAL_AUDIT_COLLECTION } from '../../server/lib/audit/materialIntent';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('issue 532: company sign-in, real Firestore transactions (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  let n = 0;
  let clock = Date.parse('2027-01-10T12:00:00.000Z');
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const at = () => new Date((clock += 1000)).toISOString();
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'sso-tests');
    db = getFirestore(app);
  });
  afterAll(async () => { await db.terminate(); await deleteApp(app); });

  const store = () => liveSsoStore(() => db);
  const hexRun = Array.from({ length: 12 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  const providerId = () => `saml.ge-${(n++).toString(16).padStart(4, '0')}${hexRun}`;
  const spFor = (id: string) => `https://guardentra.com/sso/${id.slice(5)}`;

  async function workspace(orgExtra: Record<string, unknown> = {}) {
    const org = `sso-${run}-${n++}`;
    await db.doc(`organizations/${org}`).set({
      name: 'Acme', planId: 'enterprise', subscriptionStatus: 'active', seatCap: 100, seatCount: 1, vendorCap: 1000, vendorCount: 0, ...orgExtra,
    });
    const person = async (role: string, extra: Record<string, unknown> = {}) => {
      const uid = `u-${run}-${n++}`;
      await db.doc(`users/${uid}`).set({ organizationId: org, role, ...extra });
      return uid;
    };
    const domain = `d${n++}-${run}.example`;
    return { org, person, domain };
  }
  const settingsOf = async (org: string) => (await ssoSettingsRef(db, org).get()).data() || null;
  const domainOf = async (domain: string) => (await ssoDomainRef(db, domain).get()).data() || null;
  const orgDoc = async (org: string) => (await db.doc(`organizations/${org}`).get()).data()!;
  const journal = async (org: string) =>
    (await db.collection(MATERIAL_AUDIT_COLLECTION).get()).docs
      .map((d) => d.data())
      .filter((d) => d.envelope?.tenantId === org)
      .sort((a, b) => String(a.envelope.createdAt).localeCompare(String(b.envelope.createdAt)));
  const status = async (work: Promise<unknown>) => work.then(() => 200, (err) => (err as { status?: number }).status ?? `threw ${err}`);

  /** A workspace taken all the way to "on". */
  async function live(orgExtra: Record<string, unknown> = {}) {
    const w = await workspace(orgExtra);
    const admin = await w.person('admin');
    const provider = providerId();
    await store().setDomain({ actorUid: admin, domain: w.domain, token: 'tok', at: at() });
    await store().confirmDomain({ actorUid: admin, domain: w.domain, token: 'tok', newProviderId: provider, spEntityIdFor: spFor, at: at() });
    await store().saveProvider({ actorUid: admin, providerId: provider, idpEntityId: 'idp', ssoUrl: 'https://idp.example.test/sso', certificates: [], at: at() });
    await store().setState({ actorUid: admin, on: true, at: at() });
    return { ...w, admin, provider };
  }
  const join = (
    w: { domain: string; provider: string },
    uid: string,
    extra: Partial<{ email: string; signInProvider: string; displayName: string; onlySignInMethod: boolean }> = {},
  ) =>
    store().complete({ uid, email: `${uid}@${w.domain}`, displayName: 'Dana Lee', signInProvider: w.provider, onlySignInMethod: true, at: at(), ...extra });

  it('only an administrator of a paying Enterprise workspace can start the setup', async () => {
    const enterprise = await workspace();
    const member = await enterprise.person('member');
    const waiting = await enterprise.person('admin', { seatCountApplied: false });
    const business = await workspace({ planId: 'business' });
    const unpaid = await workspace({ subscriptionStatus: 'canceled' });
    const call = (actorUid: string, domain: string) => status(store().setDomain({ actorUid, domain, token: 't', at: at() }));
    expect(await call(member, enterprise.domain)).toBe(403);
    expect(await call(waiting, enterprise.domain)).toBe(403);
    expect(await call(`nobody-${run}`, enterprise.domain)).toBe(403);
    expect(await call(await business.person('admin'), business.domain)).toBe(403);
    expect(await call(await unpaid.person('admin'), unpaid.domain)).toBe(403);
    expect(await settingsOf(enterprise.org)).toBeNull();
    expect(await settingsOf(business.org)).toBeNull();
    expect(await domainOf(enterprise.domain)).toBeNull();
  });

  it('a typed domain claims nothing until it is confirmed, and keeps its record value', async () => {
    const w = await workspace();
    const admin = await w.person('admin');
    const first = await store().setDomain({ actorUid: admin, domain: w.domain, token: 'first', at: at() });
    expect(first).toMatchObject({ domain: w.domain, domainToken: 'first', domainStatus: 'pending' });
    expect(await domainOf(w.domain)).toBeNull();
    // Asked again for the same domain: the record already added to DNS must stay valid.
    expect((await store().setDomain({ actorUid: admin, domain: w.domain, token: 'second', at: at() })).domainToken).toBe('first');
    // Another domain gets a new value.
    const other = `other-${w.domain}`;
    expect(await store().setDomain({ actorUid: admin, domain: other, token: 'third', at: at() })).toMatchObject({ domain: other, domainToken: 'third' });
    expect(await journal(w.org)).toEqual([]);
  });

  it('confirming fixes the domain to this workspace, with one journal entry, and nobody else can take it', async () => {
    const a = await workspace();
    const adminA = await a.person('admin');
    const b = await workspace();
    const adminB = await b.person('admin');
    const provider = providerId();
    await store().setDomain({ actorUid: adminA, domain: a.domain, token: 'ta', at: at() });
    await store().setDomain({ actorUid: adminB, domain: a.domain, token: 'tb', at: at() });

    // The record that was checked must be the one the workspace is waiting for.
    expect(await status(store().confirmDomain({ actorUid: adminA, domain: a.domain, token: 'tb', newProviderId: provider, spEntityIdFor: spFor, at: at() }))).toBe(409);
    expect(await domainOf(a.domain)).toBeNull();

    const confirmed = await store().confirmDomain({ actorUid: adminA, domain: a.domain, token: 'ta', newProviderId: provider, spEntityIdFor: spFor, at: at() });
    expect(confirmed).toMatchObject({ domainStatus: 'verified', providerId: provider, spEntityId: spFor(provider) });
    expect(await domainOf(a.domain)).toMatchObject({ organizationId: a.org, providerId: null, open: false });
    expect((await journal(a.org)).map((e) => e.envelope.payload.change)).toEqual(['company_sign_in_domain_confirmed']);

    // The second workspace has the right record for its own token, and is still refused.
    expect(await status(store().confirmDomain({ actorUid: adminB, domain: a.domain, token: 'tb', newProviderId: providerId(), spEntityIdFor: spFor, at: at() }))).toBe(409);
    expect(await domainOf(a.domain)).toMatchObject({ organizationId: a.org });
    expect((await settingsOf(b.org))?.domainStatus).toBe('pending');
    expect(await journal(b.org)).toEqual([]);

    // A confirmed domain is not swapped for another one.
    expect(await status(store().setDomain({ actorUid: adminA, domain: `x-${a.domain}`, token: 't', at: at() }))).toBe(409);
    // Confirming again changes nothing and writes no second entry.
    await store().confirmDomain({ actorUid: adminA, domain: a.domain, token: 'ta', newProviderId: providerId(), spEntityIdFor: spFor, at: at() });
    expect((await settingsOf(a.org))?.providerId).toBe(provider);
    expect(await journal(a.org)).toHaveLength(1);
  });

  it('saving the provider never opens sign-in; switching on and off is recorded each time', async () => {
    const w = await workspace();
    const admin = await w.person('admin');
    const member = await w.person('member');
    const provider = providerId();
    const details = { providerId: provider, idpEntityId: 'idp', ssoUrl: 'https://idp.example.test/sso', certificates: [{ fingerprint: 'f', expiresAt: 'e' }] };
    // Not before the domain is confirmed.
    await store().setDomain({ actorUid: admin, domain: w.domain, token: 'tok', at: at() });
    expect(await status(store().saveProvider({ actorUid: admin, ...details, at: at() }))).toBe(409);
    expect(await status(store().setState({ actorUid: admin, on: true, at: at() }))).toBe(409);
    expect(await status(store().reserveProvider({ actorUid: admin, newProviderId: provider, spEntityIdFor: spFor, at: at() }))).toBe(409);

    await store().confirmDomain({ actorUid: admin, domain: w.domain, token: 'tok', newProviderId: provider, spEntityIdFor: spFor, at: at() });
    // The entry fixed at confirmation is the one that is used, whatever is offered later.
    expect(await store().reserveProvider({ actorUid: admin, newProviderId: providerId(), spEntityIdFor: spFor, at: at() })).toMatchObject({
      providerId: provider, spEntityId: spFor(provider), domain: w.domain, organizationId: w.org,
    });
    expect(await status(store().setState({ actorUid: admin, on: true, at: at() }))).toBe(409);
    expect(await status(store().saveProvider({ actorUid: admin, ...details, providerId: providerId(), at: at() }))).toBe(409);
    expect(await status(store().saveProvider({ actorUid: member, ...details, at: at() }))).toBe(403);

    expect(await store().saveProvider({ actorUid: admin, ...details, at: at() })).toMatchObject({ state: 'ready', idpEntityId: 'idp' });
    expect(await domainOf(w.domain)).toMatchObject({ providerId: provider, open: false });

    expect(await status(store().setState({ actorUid: member, on: true, at: at() }))).toBe(403);
    expect((await store().setState({ actorUid: admin, on: true, at: at() })).state).toBe('on');
    expect(await domainOf(w.domain)).toMatchObject({ open: true });
    // Already on: nothing new is written.
    await store().setState({ actorUid: admin, on: true, at: at() });
    // New details while on keep it on.
    expect((await store().saveProvider({ actorUid: admin, ...details, idpEntityId: 'idp2', at: at() })).state).toBe('on');
    expect(await domainOf(w.domain)).toMatchObject({ open: true });
    expect((await store().setState({ actorUid: admin, on: false, at: at() })).state).toBe('off');
    expect(await domainOf(w.domain)).toMatchObject({ providerId: provider, open: false });
    // New details after "off" do not switch it back on.
    expect((await store().saveProvider({ actorUid: admin, ...details, at: at() })).state).toBe('off');
    expect(await domainOf(w.domain)).toMatchObject({ open: false });

    expect((await journal(w.org)).map((e) => e.envelope.payload.change)).toEqual([
      'company_sign_in_domain_confirmed',
      'company_sign_in_provider_saved',
      'company_sign_in_on',
      'company_sign_in_provider_saved',
      'company_sign_in_off',
      'company_sign_in_provider_saved',
    ]);
    // A workspace that stops paying can change nothing more.
    await db.doc(`organizations/${w.org}`).update({ subscriptionStatus: 'canceled' });
    expect(await status(store().setState({ actorUid: admin, on: true, at: at() }))).toBe(403);
  });

  it('the first sign-in creates one member, takes one seat and writes one journal entry', async () => {
    const w = await live({ seatCount: 4 });
    const uid = `new-${run}-${n++}`;
    expect(await join(w, uid)).toEqual({ outcome: 'joined', organizationId: w.org });
    const profile = (await db.doc(`users/${uid}`).get()).data()!;
    expect(profile).toMatchObject({
      organizationId: w.org, role: 'member', email: `${uid}@${w.domain}`, displayName: 'Dana Lee', onboarded: true,
      joinedVia: 'sso', ssoProviderId: w.provider,
    });
    // Absent, so the security rules treat the seat as settled.
    expect('seatCountApplied' in profile).toBe(false);
    expect((await orgDoc(w.org)).seatCount).toBe(5);
    const joined = (await journal(w.org)).filter((e) => e.envelope.eventType === 'member.joined');
    expect(joined).toHaveLength(1);
    expect(joined[0].envelope).toMatchObject({ actorId: uid, payload: { memberUid: uid, toRole: 'member', change: 'company_sign_in' } });

    // Asked again (a second tab, a retry): nothing changes.
    expect(await join(w, uid)).toEqual({ outcome: 'member', organizationId: w.org });
    expect((await orgDoc(w.org)).seatCount).toBe(5);
    expect((await journal(w.org)).filter((e) => e.envelope.eventType === 'member.joined')).toHaveLength(1);
  });

  it('two sign-ins at the same moment never pass the seat limit', async () => {
    const w = await live({ seatCount: 2, seatCap: 3 });
    const results = await Promise.all([join(w, `r1-${run}`), join(w, `r2-${run}`), join(w, `r3-${run}`)]);
    expect(results.map((r) => r.outcome).sort()).toEqual(['joined', 'no_seat', 'no_seat']);
    expect((await orgDoc(w.org)).seatCount).toBe(3);
    expect((await db.collection('users').where('organizationId', '==', w.org).get()).size).toBe(2);
  });

  it('nobody gets in through another workspace\'s provider, an outside address, or a closed door', async () => {
    const a = await live();
    const b = await live();
    const before = (await orgDoc(a.org)).seatCount;
    const refused = async (uid: string, work: Promise<{ outcome: string }>, outcome: string) => {
      expect((await work).outcome, uid).toBe(outcome);
      expect((await db.doc(`users/${uid}`).get()).exists, uid).toBe(false);
    };
    // Workspace B's provider asserts an address in A's domain.
    await refused('x1', join(a, 'x1', { signInProvider: b.provider }), 'not_set_up');
    // A's provider asserts an address outside A's domain (B's, an unknown one, a subdomain).
    await refused('x2', join(a, 'x2', { email: `x2@${b.domain}` }), 'not_set_up');
    await refused('x3', join(a, 'x3', { email: 'x3@nowhere.example' }), 'not_set_up');
    await refused('x4', join(a, 'x4', { email: `x4@sub.${a.domain}` }), 'not_set_up');
    await refused('x5', join(a, 'x5', { signInProvider: 'password' }), 'not_set_up');
    await refused('x6', join(a, 'x6', { email: 'not-an-address' }), 'not_set_up');
    // An account made another way first, with A's provider attached afterwards.
    await refused('x8', join(a, 'x8', { onlySignInMethod: false }), 'not_set_up');
    // Switched off: nobody new.
    await store().setState({ actorUid: a.admin, on: false, at: at() });
    await refused('x7', join(a, 'x7'), 'not_open');
    expect((await orgDoc(a.org)).seatCount).toBe(before);
    expect((await orgDoc(b.org)).seatCount).toBe(1);
    expect((await journal(a.org)).filter((e) => e.envelope.eventType === 'member.joined')).toEqual([]);
  });

  it('a seat held by an open invitation for someone else is not given away', async () => {
    const w = await live({ seatCount: 2, seatCap: 4 });
    const invited = `held-${run}-${n++}`;
    await db.doc(`org_invites/held-${invited}`).set({ organizationId: w.org, email: `${invited}@${w.domain}`, role: 'member', status: 'pending' });
    // One seat is free beside the promised one.
    expect((await join(w, `walk1-${run}`)).outcome).toBe('joined');
    expect((await join(w, `walk2-${run}`)).outcome).toBe('no_seat');
    expect((await db.doc(`users/walk2-${run}`).get()).exists).toBe(false);
    // The invited person's own invitation does not count against them.
    expect((await join(w, invited)).outcome).toBe('joined');
    expect((await orgDoc(w.org)).seatCount).toBe(4);
    expect((await db.doc(`org_invites/held-${invited}`).get()).data()).toMatchObject({ status: 'accepted' });
  });

  it('a workspace that left the Enterprise plan can still switch off, and nothing else', async () => {
    const w = await live();
    await db.doc(`organizations/${w.org}`).update({ planId: 'business' });
    expect(await status(store().saveProvider({ actorUid: w.admin, providerId: w.provider, idpEntityId: 'idp2', ssoUrl: 'https://idp.example.test/sso', certificates: [], at: at() }))).toBe(403);
    const member = await w.person('member');
    expect(await status(store().setState({ actorUid: member, on: false, at: at() }))).toBe(403);
    expect((await store().setState({ actorUid: w.admin, on: false, at: at() })).state).toBe('off');
    expect(await domainOf(w.domain)).toMatchObject({ open: false });
    expect((await join(w, `late-${run}`)).outcome).toBe('not_open');
    // On again needs the plan.
    expect(await status(store().setState({ actorUid: w.admin, on: true, at: at() }))).toBe(403);
    expect(await domainOf(w.domain)).toMatchObject({ open: false });
  });

  it('new provider details do not bring back a sign-in that was switched off', async () => {
    const w = await live();
    await store().setState({ actorUid: w.admin, on: false, at: at() });
    const reserved = await store().reserveProvider({ actorUid: w.admin, newProviderId: providerId(), spEntityIdFor: spFor, at: at() });
    expect(reserved).toMatchObject({ providerId: w.provider, switchedOff: true });
    const saved = await store().saveProvider({ actorUid: w.admin, providerId: w.provider, idpEntityId: 'idp2', ssoUrl: 'https://idp.example.test/sso', certificates: [], at: at() });
    expect(saved.state).toBe('off');
    expect(await domainOf(w.domain)).toMatchObject({ open: false });
  });

  it('a person with a profile elsewhere is never moved', async () => {
    const a = await live();
    const b = await workspace();
    const elsewhere = await b.person('admin');
    expect(await join(a, elsewhere)).toEqual({ outcome: 'other_workspace' });
    expect((await db.doc(`users/${elsewhere}`).get()).data()).toEqual({ organizationId: b.org, role: 'admin' });
    expect((await orgDoc(a.org)).seatCount).toBe(1);
  });

  it('an open invitation for the same person in the same workspace is used up and its role kept', async () => {
    const a = await live();
    const b = await workspace();
    const uid = `inv-${run}-${n++}`;
    const email = `${uid}@${a.domain}`;
    await db.doc(`org_invites/mine-${uid}`).set({ organizationId: a.org, email, role: 'admin', status: 'pending' });
    await db.doc(`org_invites/other-${uid}`).set({ organizationId: b.org, email, role: 'admin', status: 'pending' });
    await db.doc(`org_invites/closed-${uid}`).set({ organizationId: a.org, email, role: 'admin', status: 'revoked' });
    expect((await join(a, uid, { email: email.toUpperCase() })).outcome).toBe('joined');
    expect((await db.doc(`users/${uid}`).get()).data()).toMatchObject({ organizationId: a.org, role: 'admin' });
    expect((await db.doc(`org_invites/mine-${uid}`).get()).data()).toMatchObject({ status: 'accepted', acceptedByUid: uid });
    expect((await db.doc(`org_invites/other-${uid}`).get()).data()).toMatchObject({ status: 'pending' });
    expect((await db.doc(`org_invites/closed-${uid}`).get()).data()).toMatchObject({ status: 'revoked' });

    // Without an invitation the role is always member, whatever the name says.
    const plain = `plain-${run}-${n++}`;
    await join(a, plain, { displayName: 'admin' });
    expect((await db.doc(`users/${plain}`).get()).data()).toMatchObject({ role: 'member' });
  });

  it('what a member can read is their own workspace only', async () => {
    const a = await live();
    const member = await a.person('member');
    const view = await store().readForMember(member);
    expect(view).toMatchObject({ role: 'member', organizationId: a.org, settings: { state: 'on', providerId: a.provider } });
    expect(await store().readForMember(`nobody-${run}`)).toBeNull();
    expect(await store().readForMember(await a.person('member', { seatCountApplied: false }))).toBeNull();
    expect(await store().getDomainRecord(a.domain)).toEqual({ organizationId: a.org, providerId: a.provider, open: true, verifiedAt: expect.any(String) });
    expect(await store().getDomainRecord('unknown.example')).toBeNull();
  });
});
