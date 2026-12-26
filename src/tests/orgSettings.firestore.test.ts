// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { FRAMEWORK_PACKS } from '../lib/vendor/frameworkPacks';
import {
  aiReviewSettingsRef,
  liveOrgSettingsStore,
  readOrgAiFileReading,
  type OrgSettingsInput,
} from '../../server/lib/orgSettings';
import { readOrgWeeklySummary, weeklySummarySettingsRef } from '../../server/lib/reminders/weeklySummarySettings';
import { MATERIAL_AUDIT_COLLECTION } from '../../server/lib/audit/materialIntent';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('#436 B4: saving workspace settings, real Firestore transaction (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  let n = 0;
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const pack = FRAMEWORK_PACKS[0];
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'org-settings-tests');
    db = getFirestore(app);
  });
  afterAll(async () => { await db.terminate(); await deleteApp(app); });

  async function workspace(orgExtra: Record<string, unknown> = {}) {
    const org = `os-${run}-${n++}`;
    await db.doc(`organizations/${org}`).set({
      name: 'Old Name', industry: 'SaaS', planId: 'starter', seatCap: 3, seatCount: 1, vendorCap: 25, vendorCount: 4,
      dataRegion: 'eu', autoCreated: true, ...orgExtra,
    });
    const person = async (role: string, extra: Record<string, unknown> = {}) => {
      const uid = `u-${run}-${n++}`;
      await db.doc(`users/${uid}`).set({ organizationId: org, role, ...extra });
      return uid;
    };
    return { org, person };
  }
  const apply = (actorUid: string, settings: OrgSettingsInput, at = '2026-12-23T12:00:00.000Z') =>
    liveOrgSettingsStore(() => db).apply({ actorUid, settings, at });
  const orgDoc = async (org: string) => (await db.doc(`organizations/${org}`).get()).data()!;
  const journal = async (org: string) =>
    (await db.collection(MATERIAL_AUDIT_COLLECTION).get()).docs
      .map((d) => d.data())
      .filter((d) => d.envelope?.tenantId === org);

  it('changes name and industry with one entry that holds before and after, and nothing else on the organization', async () => {
    const { org, person } = await workspace();
    const a = await person('admin');
    const result = await apply(a, { profile: { name: 'New Name', industry: 'FinTech' } });
    expect(result).toEqual({ outcome: 'changed', changed: ['name', 'industry'] });
    expect(await orgDoc(org)).toMatchObject({
      name: 'New Name', industry: 'FinTech', autoCreated: false,
      planId: 'starter', seatCap: 3, seatCount: 1, vendorCap: 25, vendorCount: 4, dataRegion: 'eu',
    });
    const entries = await journal(org);
    expect(entries).toHaveLength(1);
    expect(entries[0].envelope).toMatchObject({
      eventType: 'organization.settings_changed', actorId: a, actorType: 'user', objectType: 'organization', objectId: org,
      payload: {
        changed: ['name', 'industry'], previousName: 'Old Name', name: 'New Name', previousIndustry: 'SaaS', industry: 'FinTech',
      },
    });
  });

  it('records nothing when nothing changed, and still confirms a made-up sign-up name', async () => {
    const { org, person } = await workspace();
    const a = await person('admin');
    expect((await apply(a, { profile: { name: 'Old Name', industry: 'SaaS' } })).outcome).toBe('unchanged');
    expect((await orgDoc(org)).autoCreated).toBe(false);
    expect(await journal(org)).toHaveLength(0);
  });

  it('changes the question set versions with before and after', async () => {
    const { org, person } = await workspace();
    const a = await person('admin');
    const next = { [pack.frameworkId]: pack.packId };
    expect(await apply(a, { frameworkPackDefaults: next })).toEqual({ outcome: 'changed', changed: ['questionSetVersions'] });
    expect((await orgDoc(org)).frameworkPackDefaults).toEqual(next);
    expect((await apply(a, { frameworkPackDefaults: next }, '2026-12-23T12:01:00.000Z')).outcome).toBe('unchanged');
    const entries = await journal(org);
    expect(entries).toHaveLength(1);
    expect(entries[0].envelope.payload).toMatchObject({ previousQuestionSetVersions: {}, questionSetVersions: next });
    expect(await apply(a, { frameworkPackDefaults: {} }, '2026-12-23T12:02:00.000Z')).toMatchObject({ outcome: 'changed' });
    expect(await journal(org)).toHaveLength(2);
  });

  it('writes nothing for a member, an unseated administrator, a stranger or another organization', async () => {
    const mine = await workspace();
    const other = await workspace();
    for (const uid of [
      await mine.person('member'),
      await mine.person('admin', { seatCountApplied: false }),
      await mine.person('viewer'),
      `nobody-${run}`,
    ]) {
      expect((await apply(uid, { profile: { name: 'Hacked', industry: 'SaaS' } })).outcome).toBe('not_admin');
    }
    // An administrator elsewhere changes only their own organization.
    const stranger = await other.person('admin');
    await apply(stranger, { profile: { name: 'Theirs', industry: 'SaaS' } });
    expect((await orgDoc(mine.org)).name).toBe('Old Name');
    expect(await journal(mine.org)).toHaveLength(0);
    expect((await orgDoc(other.org)).name).toBe('Theirs');
  });

  it('refuses a second change in the same millisecond instead of saving it unrecorded', async () => {
    const { org, person } = await workspace();
    const a = await person('admin');
    await apply(a, { profile: { name: 'First', industry: 'SaaS' } });
    await expect(apply(a, { profile: { name: 'Second', industry: 'SaaS' } })).rejects.toMatchObject({ status: 409 });
    expect((await orgDoc(org)).name).toBe('First');
    expect(await journal(org)).toHaveLength(1);
  });

  it('an administrator without an organization record gets not found and nothing is written', async () => {
    const uid = `u-${run}-${n++}`;
    const org = `missing-${run}`;
    await db.doc(`users/${uid}`).set({ organizationId: org, role: 'admin' });
    expect((await apply(uid, { profile: { name: 'X', industry: 'SaaS' } })).outcome).toBe('not_found');
    expect((await db.doc(`organizations/${org}`).get()).exists).toBe(false);
    expect(await journal(org)).toHaveLength(0);
  });
  it('#437: turns AI file reading on and off in the server-only document, each with its own entry; a member changes nothing', async () => {
    const { org, person } = await workspace({ aiFileReading: true });
    const a = await person('admin');
    const m = await person('member');
    const choice = async () => (await aiReviewSettingsRef(db, org).get()).data();
    // A field of that name on the organization itself (which a browser could write) counts for nothing.
    expect(await readOrgAiFileReading(db, org)).toBe(false);
    expect((await apply(m, { aiFileReading: true })).outcome).toBe('not_admin');
    expect((await apply(a, { aiFileReading: false })).outcome).toBe('unchanged');
    expect(await choice()).toBeUndefined();
    expect(await journal(org)).toHaveLength(0);

    expect(await apply(a, { aiFileReading: true })).toEqual({ outcome: 'changed', changed: ['aiFileReading'] });
    expect(await choice()).toEqual({ aiFileReading: true, updatedAt: '2026-12-23T12:00:00.000Z', updatedBy: a });
    expect(await readOrgAiFileReading(db, org)).toBe(true);
    expect(await orgDoc(org)).toMatchObject({ name: 'Old Name', planId: 'starter', dataRegion: 'eu', autoCreated: true });
    expect((await apply(a, { aiFileReading: true }, '2026-12-23T12:01:00.000Z')).outcome).toBe('unchanged');
    expect((await apply(a, { aiFileReading: false }, '2026-12-23T12:02:00.000Z')).outcome).toBe('changed');
    expect(await readOrgAiFileReading(db, org)).toBe(false);

    const entries = (await journal(org)).map((e) => e.envelope.payload);
    expect(entries).toHaveLength(2);
    expect(entries).toContainEqual({
      changed: ['aiFileReading'], previousAiFileReading: false, aiFileReading: true, change: 'ai_file_reading_on',
    });
    expect(entries).toContainEqual({
      changed: ['aiFileReading'], previousAiFileReading: true, aiFileReading: false, change: 'ai_file_reading_off',
    });
  });

  it('#437: only an exact true in the stored document is on; another organization is never read', async () => {
    const { org } = await workspace();
    const other = await workspace();
    await aiReviewSettingsRef(db, other.org).set({ aiFileReading: true });
    for (const value of ['true', 1, null, {}]) {
      await aiReviewSettingsRef(db, org).set({ aiFileReading: value });
      expect(await readOrgAiFileReading(db, org), String(value)).toBe(false);
    }
    expect(await readOrgAiFileReading(db, `missing-${run}`)).toBe(false);
    expect(await readOrgAiFileReading(db, other.org)).toBe(true);
  });

  it('#436 B9: turns the weekly summary off and on in the server-only document, each with its own entry, and keeps the worker\'s marker', async () => {
    const { org, person } = await workspace({ weeklySummaryEmail: false });
    const a = await person('admin');
    const m = await person('member');
    const ref = weeklySummarySettingsRef(db, org);
    // A field of that name on the organization itself (which a browser could write) counts for nothing.
    expect(await readOrgWeeklySummary(db, org)).toBe(true);
    expect((await apply(m, { weeklySummaryEmail: false })).outcome).toBe('not_admin');
    expect((await apply(a, { weeklySummaryEmail: true })).outcome).toBe('unchanged');
    expect((await ref.get()).exists).toBe(false);
    expect(await journal(org)).toHaveLength(0);

    // The worker's marker is already there when the administrator changes the choice.
    await ref.set({ weeklySummaryFor: '2026-12-21' });
    expect(await apply(a, { weeklySummaryEmail: false })).toEqual({ outcome: 'changed', changed: ['weeklySummaryEmail'] });
    expect((await ref.get()).data()).toEqual({
      weeklySummaryFor: '2026-12-21',
      weeklySummaryEmail: false,
      weeklySummaryEmailUpdatedAt: '2026-12-23T12:00:00.000Z',
      weeklySummaryEmailUpdatedBy: a,
    });
    expect(await readOrgWeeklySummary(db, org)).toBe(false);
    expect(await orgDoc(org)).toMatchObject({ name: 'Old Name', planId: 'starter', dataRegion: 'eu', autoCreated: true });
    expect((await apply(a, { weeklySummaryEmail: false }, '2026-12-23T12:01:00.000Z')).outcome).toBe('unchanged');
    expect((await apply(a, { weeklySummaryEmail: true }, '2026-12-23T12:02:00.000Z')).outcome).toBe('changed');
    expect(await readOrgWeeklySummary(db, org)).toBe(true);
    expect((await ref.get()).data()).toMatchObject({ weeklySummaryFor: '2026-12-21', weeklySummaryEmail: true });

    const entries = (await journal(org)).map((e) => e.envelope.payload);
    expect(entries).toHaveLength(2);
    expect(entries).toContainEqual({
      changed: ['weeklySummaryEmail'], previousWeeklySummaryEmail: true, weeklySummaryEmail: false, change: 'weekly_summary_off',
    });
    expect(entries).toContainEqual({
      changed: ['weeklySummaryEmail'], previousWeeklySummaryEmail: false, weeklySummaryEmail: true, change: 'weekly_summary_on',
    });
    // Another organization's choice is its own.
    const other = await workspace();
    expect(await readOrgWeeklySummary(db, other.org)).toBe(true);
  });
});
