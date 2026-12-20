// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { livePortalLinkReaddressStore } from '../../server/lib/portalLinkIssue';
import { MATERIAL_AUDIT_COLLECTION } from '../../server/lib/audit/materialIntent';
import { PORTAL_LINK_COLLECTION, buildPortalLinkRecord } from '../../server/lib/portalLink';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('re-addressing a vendor link, real Firestore transaction (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  let n = 0;
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'portal-link-readdress-tests');
    db = getFirestore(app);
  });
  afterAll(async () => { await db.terminate(); await deleteApp(app); });

  async function seed(opts: { status?: string; contact?: string; withRecord?: boolean; vendorOrg?: string } = {}) {
    const id = `readdress-${Date.now().toString(36)}-${n++}`;
    await db.doc(`vendors/v-${id}`).set({
      organizationId: opts.vendorOrg ?? 'org-a',
      primaryContactEmail: opts.contact ?? 'New@Example.test',
    });
    await db.doc(`assessments/${id}`).set({ organizationId: 'org-a', vendorId: `v-${id}`, status: opts.status ?? 'Sent' });
    if (opts.withRecord !== false) {
      await db.doc(`${PORTAL_LINK_COLLECTION}/${id}`).set(
        buildPortalLinkRecord({
          organizationId: 'org-a', key: 'OLD_KEY', createdAt: 'then', createdBy: 'u0', recipientEmail: 'vendor@example.test',
        }),
      );
    }
    return id;
  }
  const run = (assessmentId: string, recipientEmail = 'new@example.test', organizationId = 'org-a') =>
    livePortalLinkReaddressStore(() => db).readdress({
      assessmentId, organizationId, recipientEmail, uid: 'admin-1', at: '2026-12-20T12:00:00.000Z',
    });
  const audits = async (id: string) =>
    (await db.collection(MATERIAL_AUDIT_COLLECTION).get()).docs
      .map((d) => d.data())
      .filter((d) => d.envelope?.objectId === id && d.envelope?.eventType === 'assessment.link_recipient_changed');
  const unchanged = async (id: string) => {
    const record = (await db.doc(`${PORTAL_LINK_COLLECTION}/${id}`).get()).data();
    expect(record?.key ?? 'OLD_KEY').toBe('OLD_KEY');
    expect(record?.recipientLog).toBeUndefined();
    expect((await db.doc(`assessments/${id}`).get()).data()?.portalLinkVersion).toBeUndefined();
    expect(await audits(id)).toHaveLength(0);
  };

  it('changes the key, recipient and version together and writes one audit entry', async () => {
    const id = await seed();
    expect(await run(id)).toEqual({ outcome: 'changed', previousRecipientEmail: 'vendor@example.test' });
    const record = (await db.doc(`${PORTAL_LINK_COLLECTION}/${id}`).get()).data()!;
    expect(record.key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(record.key).not.toBe('OLD_KEY');
    expect(record.recipientEmail).toBe('new@example.test');
    expect(record.version).toBe(1);
    expect(record.recipientLog).toEqual([
      { uid: 'admin-1', at: '2026-12-20T12:00:00.000Z', from: 'vendor@example.test', to: 'new@example.test', version: 1 },
    ]);
    expect((await db.doc(`assessments/${id}`).get()).data()?.portalLinkVersion).toBe(1);
    const entries = await audits(id);
    expect(entries).toHaveLength(1);
    expect(entries[0].envelope.actorId).toBe('admin-1');
    expect(JSON.stringify(entries[0])).not.toContain(record.key);

    // Asking again for the same address changes nothing more.
    expect(await run(id)).toEqual({ outcome: 'unchanged' });
    expect((await db.doc(`${PORTAL_LINK_COLLECTION}/${id}`).get()).data()!.key).toBe(record.key);
    expect(await audits(id)).toHaveLength(1);
  });

  it('writes nothing when the confirmed address is not the vendor contact', async () => {
    const id = await seed();
    expect(await run(id, 'someone-else@example.test')).toEqual({ outcome: 'contact_differs' });
    await unchanged(id);
  });

  it('writes nothing for a submitted assessment', async () => {
    const id = await seed({ status: 'Under Review' });
    expect(await run(id)).toEqual({ outcome: 'closed' });
    await unchanged(id);
  });

  it('writes nothing without a link record, for another organization, or for a vendor of another organization', async () => {
    const noRecord = await seed({ withRecord: false });
    expect(await run(noRecord)).toEqual({ outcome: 'no_private_link' });
    await unchanged(noRecord);
    const other = await seed();
    expect(await run(other, 'new@example.test', 'org-b')).toEqual({ outcome: 'no_private_link' });
    await unchanged(other);
    const foreignVendor = await seed({ vendorOrg: 'org-b' });
    expect(await run(foreignVendor)).toEqual({ outcome: 'contact_differs' });
    await unchanged(foreignVendor);
  });
});
