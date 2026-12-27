// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import type { OutsideCheckResult } from '../lib/vendor/outsideChecks';
import type { CheckDeps } from '../../server/lib/vendorSignals/checks';
import type { RawHttpsResult } from '../../server/lib/vendorSignals/web';
import {
  SIGNALS_COLLECTION,
  MANUAL_CHECK_MIN_GAP_MS,
  checkVendor,
  detailForVendor,
  listForOrganization,
  setVendorWebsite,
} from '../../server/lib/vendorSignals/service';
import { BATCH_SIZE, processVendorSignals } from '../../server/lib/vendorSignals/worker';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

const NOW = Date.parse('2026-12-26T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

/** A fake internet: every site is healthy unless told otherwise. Records every name that was asked for. */
function internet(options: { spf?: boolean; breached?: string[]; down?: boolean } = {}) {
  const asked: string[] = [];
  const state = { spf: options.spf ?? true, down: options.down ?? false, certDaysLeft: 90 };
  const deps: CheckDeps = {
    resolve4: async (name) => {
      asked.push(name);
      return ['93.184.216.34'];
    },
    resolveTxt: async (name) => {
      asked.push(name);
      if (state.down) throw Object.assign(new Error('x'), { code: 'ETIMEOUT' });
      if (name.startsWith('_dmarc.')) return [['v=DMARC1; p=reject']];
      return state.spf ? [['v=spf1 -all']] : [];
    },
    rawGet: async ({ path }): Promise<RawHttpsResult> => {
      if (state.down) return { ok: false, failure: 'timeout' };
      return path === '/'
        ? { ok: true, status: 200, headers: { 'strict-transport-security': 'max-age=600' }, body: '', certValidToMs: NOW + state.certDaysLeft * DAY }
        : { ok: true, status: 200, headers: { 'content-type': 'text/plain' }, body: 'Contact: mailto:s@x.test', certValidToMs: null };
    },
    loadBreachCatalogue: async () =>
      (options.breached || []).map((domain) => ({ title: 'Breach', domain, breachDate: '2026-06-01' })),
  };
  return { deps, asked, state };
}

describe.skipIf(!host)('outside checks, real Firestore (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  let n = 0;
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'outside-checks-tests');
    db = getFirestore(app);
  });
  afterAll(async () => {
    await db.terminate();
    await deleteApp(app);
  });

  const newOrg = () => `oc-${run}-${n++}`;
  async function vendor(org: string, extra: Record<string, unknown> = {}) {
    const vendorId = `ocv-${run}-${n++}`;
    await db.doc(`vendors/${vendorId}`).set({
      organizationId: org, name: 'Vendor Co', status: 'Active', riskScore: 70, residualRiskLevel: 'Low',
      primaryContactEmail: `jane@v${n}-${run}.example.org`, ...extra,
    });
    return vendorId;
  }
  const record = async (vendorId: string) => (await db.doc(`${SIGNALS_COLLECTION}/${vendorId}`).get()).data();
  const status = (checks: OutsideCheckResult[], id: string) => checks.find((c) => c.id === id)?.status;

  it('the list enrols the workspace’s vendors once, and leaves archived ones and other workspaces alone', async () => {
    const org = newOrg();
    const other = newOrg();
    const a = await vendor(org);
    const freeMail = await vendor(org, { primaryContactEmail: 'someone@gmail.com' });
    const archived = await vendor(org, { status: 'Archived' });
    const theirs = await vendor(other);

    const first = await listForOrganization(db, org, NOW);
    expect(first.map((s) => s.vendorId).sort()).toEqual([a, freeMail].sort());
    expect(first.find((s) => s.vendorId === a)).toMatchObject({ state: 'pending', attention: 0, checkedAt: null });
    expect(first.find((s) => s.vendorId === freeMail)).toMatchObject({ state: 'no_website', domain: '' });
    expect(await record(a)).toMatchObject({ organizationId: org, nextCheckAt: new Date(NOW).toISOString(), checks: [] });
    expect(await record(archived)).toBeUndefined();
    expect(await record(theirs)).toBeUndefined();

    // A second call changes nothing that exists.
    await db.doc(`${SIGNALS_COLLECTION}/${a}`).update({ marker: 'kept' });
    await listForOrganization(db, org, NOW + 1000);
    expect((await record(a))?.marker).toBe('kept');
  });

  it('with the narrower scope the daily job leaves contact-address domains alone; a set website and "Check now" still work', async () => {
    const org = newOrg();
    const byContact = await vendor(org);
    const bySetting = await vendor(org);
    await listForOrganization(db, org, NOW);
    await setVendorWebsite({ db, organizationId: org, actorId: 'admin-1', vendorId: bySetting, website: 'vendor.com', nowMs: NOW });
    const net = internet({});
    const common = { db, deps: net.deps, nowMs: NOW, onlyWebsiteSet: true, random: () => 0, clock: () => NOW };
    expect(await checkVendor({ ...common, vendorId: byContact })).toBe('skipped');
    const skipped = await record(byContact);
    expect(skipped).toMatchObject({ checks: [], checkedAt: null, claimId: null });
    expect(Date.parse(String(skipped?.nextCheckAt))).toBeGreaterThan(NOW);
    expect(await checkVendor({ ...common, vendorId: bySetting })).toBe('checked');
    expect(await checkVendor({ ...common, vendorId: byContact, manual: { organizationId: org } })).toBe('checked');
  });

  it('vendors outside the narrower scope take no place in a pass', async () => {
    const org = newOrg();
    const early = new Date(NOW - 1000).toISOString();
    const skipped: string[] = [];
    for (let i = 0; i < BATCH_SIZE * 2 + 1; i += 1) skipped.push(await vendor(org));
    const watched = await vendor(org);
    await listForOrganization(db, org, NOW);
    await Promise.all(skipped.map((id) => db.doc(`${SIGNALS_COLLECTION}/${id}`).update({ nextCheckAt: early })));
    await setVendorWebsite({ db, organizationId: org, actorId: 'admin-1', vendorId: watched, website: 'vendor.com', nowMs: NOW });
    const net = internet({});
    await processVendorSignals(NOW, { db, deps: net.deps, enabled: true, onlyWebsiteSet: true, clock: () => NOW });
    expect(await record(watched)).toMatchObject({ domain: 'vendor.com', checkedAt: new Date(NOW).toISOString() });
    for (const id of skipped) expect((await record(id))?.checkedAt).toBeNull();
  });

  it('a record the workspace query did not return is left alone and does not stop the others from being enrolled', async () => {
    const org = newOrg();
    const known = await vendor(org);
    const fresh = await vendor(org);
    // Not in the query's answer, as in a workspace above the read limit.
    await db.doc(`${SIGNALS_COLLECTION}/${known}`).set({ organizationId: newOrg(), marker: 'kept', checks: [{ id: 'https', status: 'alert', code: 'cert_expired' }] });
    const list = await listForOrganization(db, org, NOW);
    expect(list.map((s) => s.vendorId).sort()).toEqual([known, fresh].sort());
    // Another workspace's record is not shown.
    expect(list.find((s) => s.vendorId === known)).toMatchObject({ state: 'pending', attention: 0 });
    expect((await record(known))?.marker).toBe('kept');
    expect(await record(fresh)).toMatchObject({ organizationId: org, nextCheckAt: new Date(NOW).toISOString() });
  });

  it('a check stores its results apart from the vendor, whose rating stays exactly as it was', async () => {
    const org = newOrg();
    const vendorId = await vendor(org);
    const before = (await db.doc(`vendors/${vendorId}`).get()).data();
    const net = internet({ spf: false });
    expect(await checkVendor({ db, vendorId, deps: net.deps, nowMs: NOW, manual: { organizationId: org }, random: () => 0, clock: () => NOW })).toBe('checked');

    const detail = await detailForVendor(db, org, vendorId);
    expect(detail).toMatchObject({ state: 'checked', worst: 'warn', attention: 1, domainSource: 'contact_email', checkedAt: new Date(NOW).toISOString() });
    expect(status(detail.checks, 'spf')).toBe('warn');
    expect(status(detail.checks, 'https')).toBe('ok');
    expect(detail.changes).toEqual([]);
    expect((await record(vendorId))?.nextCheckAt).toBe(new Date(NOW + DAY).toISOString());
    expect((await db.doc(`vendors/${vendorId}`).get()).data()).toEqual(before);
  });

  it('records what changed between two checks, and keeps the last answer when a site goes silent', async () => {
    const org = newOrg();
    const vendorId = await vendor(org);
    const net = internet();
    const check = (at: number) => checkVendor({ db, vendorId, deps: net.deps, nowMs: at, random: () => 0, clock: () => at });
    await listForOrganization(db, org, NOW);
    expect(await check(NOW)).toBe('checked');
    net.state.certDaysLeft = 5;
    net.state.spf = false;
    expect(await check(NOW + DAY)).toBe('checked');
    let detail = await detailForVendor(db, org, vendorId);
    expect(detail.changes.map((c) => `${c.id}:${c.from}>${c.to}`).sort()).toEqual(['cert_expiry:ok>warn', 'spf:ok>warn']);
    expect(detail.lastChangeAt).toBe(new Date(NOW + DAY).toISOString());

    net.state.down = true;
    expect(await check(NOW + 2 * DAY)).toBe('checked');
    detail = await detailForVendor(db, org, vendorId);
    expect(status(detail.checks, 'spf')).toBe('warn');
    expect(detail.checks.find((c) => c.id === 'spf')?.facts?.stale).toBe(1);
    expect(detail.changes).toHaveLength(2);
  });

  it('"check now" is refused for another workspace’s vendor, and too soon after the last check', async () => {
    const org = newOrg();
    const vendorId = await vendor(org);
    const net = internet();
    await expect(checkVendor({ db, vendorId, deps: net.deps, nowMs: NOW, manual: { organizationId: 'someone-else' } })).rejects.toMatchObject({ status: 404, code: 'vendor_missing' });
    await expect(checkVendor({ db, vendorId: `missing-${run}`, deps: net.deps, nowMs: NOW, manual: { organizationId: org } })).rejects.toMatchObject({ status: 404 });
    expect(net.asked).toEqual([]);
    expect(await record(vendorId)).toBeUndefined();

    const manual = { organizationId: org };
    expect(await checkVendor({ db, vendorId, deps: net.deps, nowMs: NOW, manual, clock: () => NOW })).toBe('checked');
    const count = net.asked.length;
    expect(await checkVendor({ db, vendorId, deps: net.deps, nowMs: NOW + 60_000, manual, clock: () => NOW + 60_000 })).toBe('too_soon');
    expect(net.asked).toHaveLength(count);
    expect(await checkVendor({ db, vendorId, deps: net.deps, nowMs: NOW + MANUAL_CHECK_MIN_GAP_MS, manual, clock: () => NOW + MANUAL_CHECK_MIN_GAP_MS })).toBe('checked');
  });

  it('a vendor being checked is not checked a second time at the same moment', async () => {
    const org = newOrg();
    const vendorId = await vendor(org);
    await listForOrganization(db, org, NOW);
    const net = internet();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow: CheckDeps = { ...net.deps, loadBreachCatalogue: async () => { await gate; return []; } };
    const first = checkVendor({ db, vendorId, deps: slow, nowMs: NOW, clock: () => NOW });
    // Wait until the first check holds its claim.
    for (let i = 0; i < 50 && !(await record(vendorId))?.claimId; i += 1) await new Promise((r) => setTimeout(r, 20));
    expect(await checkVendor({ db, vendorId, deps: net.deps, nowMs: NOW + 1000, clock: () => NOW + 1000 })).toBe('busy');
    release();
    expect(await first).toBe('checked');
    expect((await record(vendorId))?.claimId).toBeNull();
  });

  it('an administrator’s website replaces the contact’s domain, drops the old results, and a running check for the old name is discarded', async () => {
    const org = newOrg();
    const vendorId = await vendor(org);
    const net = internet({ spf: false });
    await checkVendor({ db, vendorId, deps: net.deps, nowMs: NOW, manual: { organizationId: org }, clock: () => NOW });

    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow: CheckDeps = { ...net.deps, loadBreachCatalogue: async () => { await gate; return []; } };
    const running = checkVendor({ db, vendorId, deps: slow, nowMs: NOW + DAY, clock: () => NOW + DAY });
    for (let i = 0; i < 50 && !(await record(vendorId))?.claimId; i += 1) await new Promise((r) => setTimeout(r, 20));

    const saved = await setVendorWebsite({ db, organizationId: org, actorId: 'admin-1', vendorId, website: 'https://WWW.Real-Vendor.com/about', nowMs: NOW + DAY });
    expect(saved).toMatchObject({ domain: 'www.real-vendor.com', domainSource: 'manual', state: 'pending', checks: [], attention: 0 });
    expect(await record(vendorId)).toMatchObject({ manualDomain: 'www.real-vendor.com', manualSetBy: 'admin-1', claimId: null });
    release();
    expect(await running).toBe('superseded');
    expect((await detailForVendor(db, org, vendorId)).state).toBe('pending');

    net.asked.length = 0;
    await checkVendor({ db, vendorId, deps: net.deps, nowMs: NOW + DAY + 1000, clock: () => NOW + DAY + 1000 });
    expect(net.asked).toContain('www.real-vendor.com');
    expect(net.asked).toContain('real-vendor.com');
    expect((await detailForVendor(db, org, vendorId)).domain).toBe('www.real-vendor.com');

    // Clearing it goes back to the contact's domain.
    const cleared = await setVendorWebsite({ db, organizationId: org, actorId: 'admin-1', vendorId, website: '', nowMs: NOW + 2 * DAY });
    expect(cleared.domainSource).toBe('contact_email');
  });

  it.each(['localhost', '10.0.0.1', 'http://169.254.169.254/latest', 'vendor.internal', 'vendor.com:8080', 'not a site'])(
    'refuses the website "%s" and stores nothing',
    async (website) => {
      const org = newOrg();
      const vendorId = await vendor(org);
      await expect(setVendorWebsite({ db, organizationId: org, actorId: 'a', vendorId, website, nowMs: NOW })).rejects.toMatchObject({ status: 400, code: 'invalid_website' });
      expect(await record(vendorId)).toBeUndefined();
    },
  );

  it('the website of another workspace’s vendor cannot be set or read', async () => {
    const org = newOrg();
    const vendorId = await vendor(org);
    await expect(setVendorWebsite({ db, organizationId: 'someone-else', actorId: 'a', vendorId, website: 'evil.example.org', nowMs: NOW })).rejects.toMatchObject({ status: 404 });
    await expect(detailForVendor(db, 'someone-else', vendorId)).rejects.toMatchObject({ status: 404, code: 'vendor_missing' });
    expect(await record(vendorId)).toBeUndefined();
  });

  it('a vendor with only a mailbox-provider contact is not checked until a website is added', async () => {
    const org = newOrg();
    const vendorId = await vendor(org, { primaryContactEmail: 'owner@gmail.com' });
    const net = internet();
    expect(await checkVendor({ db, vendorId, deps: net.deps, nowMs: NOW, manual: { organizationId: org } })).toBe('no_website');
    expect(net.asked).toEqual([]);
    expect(await detailForVendor(db, org, vendorId)).toMatchObject({ state: 'no_website', domainSource: 'none' });
  });

  it('the worker checks what is due, stops watching an archived vendor, and does nothing when switched off', async () => {
    const org = newOrg();
    const due = await vendor(org);
    const later = await vendor(org);
    const leaving = await vendor(org);
    await listForOrganization(db, org, NOW);
    await db.doc(`${SIGNALS_COLLECTION}/${later}`).update({ nextCheckAt: new Date(NOW + 7 * DAY).toISOString() });
    await db.doc(`vendors/${leaving}`).update({ status: 'Archived' });

    const net = internet();
    expect(await processVendorSignals(NOW + 1000, { db, deps: net.deps, enabled: false })).toBe(0);
    expect(net.asked).toEqual([]);
    expect((await record(due))?.checkedAt).toBeNull();

    // Other suites' records may be due too; this one must be among those checked.
    expect(await processVendorSignals(NOW + 1000, { db, deps: net.deps, enabled: true })).toBeGreaterThanOrEqual(1);
    expect((await record(due))?.checkedAt).toBeTruthy();
    expect((await record(later))?.checkedAt).toBeNull();
    expect(await record(leaving)).toBeUndefined();
  });
});
