// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { changeVendorContactWithDurableAudit } from '../../server/lib/vendorContact';
import { MATERIAL_AUDIT_COLLECTION } from '../../server/lib/audit/materialIntent';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('changing a vendor contact, real Firestore transaction (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  let n = 0;
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'vendor-contact-tests');
    db = getFirestore(app);
  });
  afterAll(async () => { await db.terminate(); await deleteApp(app); });

  async function vendor(extra: Record<string, unknown> = {}) {
    const org = `vc-${run}-${n++}`;
    const vendorId = `v-${run}-${n++}`;
    await db.doc(`vendors/${vendorId}`).set({
      organizationId: org, name: 'Vendor Co', status: 'Active', riskScore: 70,
      primaryContactEmail: 'old@vendor.test', primaryContactName: 'Old Person', ...extra,
    });
    return { org, vendorId };
  }
  const change = (org: string, vendorId: string, email: string, name: string, nowIso?: string) =>
    changeVendorContactWithDurableAudit({
      db, organizationId: org, actorId: 'admin-1',
      contact: { vendorId, primaryContactEmail: email, primaryContactName: name },
      ...(nowIso ? { nowIso } : {}),
    });
  const read = async (vendorId: string) => (await db.doc(`vendors/${vendorId}`).get()).data();
  const journal = async (org: string) =>
    (await db.collection(MATERIAL_AUDIT_COLLECTION).get()).docs
      .map((d) => d.data())
      .filter((d) => d.envelope?.tenantId === org && d.envelope?.eventType === 'vendor.contact_changed');

  it('changes the contact and writes one journal entry with the old and the new address', async () => {
    const { org, vendorId } = await vendor();
    const result = await change(org, vendorId, 'new@vendor.test', 'New Person');
    expect(result).toMatchObject({ changed: true, primaryContactEmail: 'new@vendor.test' });
    const saved = await read(vendorId);
    expect(saved).toMatchObject({
      primaryContactEmail: 'new@vendor.test', primaryContactName: 'New Person',
      name: 'Vendor Co', riskScore: 70, status: 'Active',
    });
    const entries = await journal(org);
    expect(entries).toHaveLength(1);
    expect(entries[0].envelope).toMatchObject({ actorId: 'admin-1', objectType: 'vendor', objectId: vendorId });
    expect(entries[0].envelope.payload).toMatchObject({
      previousContactEmail: 'old@vendor.test', contactEmail: 'new@vendor.test', emailChanged: true, nameChanged: true,
    });
  });

  it('saving the same contact again changes nothing and writes no entry', async () => {
    const { org, vendorId } = await vendor();
    expect((await change(org, vendorId, 'old@vendor.test', 'Old Person')).changed).toBe(false);
    expect(await journal(org)).toHaveLength(0);
    expect((await read(vendorId))?.updatedAt).toBeUndefined();
  });

  it('a change back to the earlier address is recorded as its own entry', async () => {
    const { org, vendorId } = await vendor();
    await change(org, vendorId, 'new@vendor.test', 'Old Person', '2026-12-21T10:00:00.000Z');
    await change(org, vendorId, 'old@vendor.test', 'Old Person', '2026-12-21T10:05:00.000Z');
    expect(await journal(org)).toHaveLength(2);
    expect((await read(vendorId))?.primaryContactEmail).toBe('old@vendor.test');
  });

  it('refuses a vendor of another organization with the same answer as a missing vendor, and changes nothing', async () => {
    const { vendorId } = await vendor();
    await expect(change('some-other-org', vendorId, 'me@elsewhere.test', 'Me')).rejects.toMatchObject({ status: 404, code: 'vendor_missing' });
    await expect(change('some-other-org', `missing-${run}`, 'me@elsewhere.test', 'Me')).rejects.toMatchObject({ status: 404, code: 'vendor_missing' });
    expect((await read(vendorId))?.primaryContactEmail).toBe('old@vendor.test');
    expect(await journal('some-other-org')).toHaveLength(0);
  });

  it('refuses an archived vendor', async () => {
    const { org, vendorId } = await vendor({ status: 'Archived' });
    await expect(change(org, vendorId, 'new@vendor.test', 'New')).rejects.toMatchObject({ status: 409, code: 'vendor_archived' });
    expect(await journal(org)).toHaveLength(0);
  });

  it('two changes at the same instant: one is saved, the other is refused, never a change without an entry', async () => {
    const { org, vendorId } = await vendor();
    const at = '2026-12-21T11:00:00.000Z';
    const results = await Promise.allSettled([
      change(org, vendorId, 'a@vendor.test', 'A', at),
      change(org, vendorId, 'b@vendor.test', 'B', at),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const entries = await journal(org);
    expect(entries).toHaveLength(1);
    expect(entries[0].envelope.payload.contactEmail).toBe((await read(vendorId))?.primaryContactEmail);
  });
});
