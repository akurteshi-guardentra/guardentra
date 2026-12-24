// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { recordPortalLinkIssue } from '../../server/lib/portalLinkIssue';
import { MATERIAL_AUDIT_COLLECTION } from '../../server/lib/audit/materialIntent';
import { PORTAL_LINK_COLLECTION, buildPortalLinkRecord } from '../../server/lib/portalLink';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('#436 B4: taking the vendor link is recorded, real Firestore transaction (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  let n = 0;
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'portal-link-issue-tests');
    db = getFirestore(app);
  });
  afterAll(async () => { await db.terminate(); await deleteApp(app); });

  async function seed(withRecord = true) {
    const id = `issue-${Date.now().toString(36)}-${n++}`;
    if (withRecord) {
      await db.doc(`${PORTAL_LINK_COLLECTION}/${id}`).set(
        buildPortalLinkRecord({
          organizationId: 'org-a', key: 'THE_KEY', createdAt: 'then', createdBy: 'u0', recipientEmail: 'vendor@example.test',
        }),
      );
    }
    return id;
  }
  const entry = (at: string, uid = 'admin-1', organizationId = 'org-a') => ({ uid, at, organizationId, vendorId: 'v-1' });
  const audits = async (id: string) =>
    (await db.collection(MATERIAL_AUDIT_COLLECTION).get()).docs
      .map((d) => d.data())
      .filter((d) => d.envelope?.objectId === id && d.envelope?.eventType === 'assessment.link_issued');

  it('writes the log line and one audit entry together, without the key', async () => {
    const id = await seed();
    await recordPortalLinkIssue(db, id, entry('2026-12-23T12:00:00.000Z'));
    const record = (await db.doc(`${PORTAL_LINK_COLLECTION}/${id}`).get()).data()!;
    expect(record.issuedLog).toEqual([{ uid: 'admin-1', at: '2026-12-23T12:00:00.000Z' }]);
    const entries = await audits(id);
    expect(entries).toHaveLength(1);
    expect(entries[0].state).toBe('pending');
    expect(entries[0].envelope).toMatchObject({
      tenantId: 'org-a',
      actorId: 'admin-1',
      actorType: 'user',
      objectType: 'assessment',
      createdAt: '2026-12-23T12:00:00.000Z',
      payload: { vendorId: 'v-1', linkVersion: 0, channel: 'administrator_copy' },
    });
    expect(JSON.stringify(entries[0])).not.toContain('THE_KEY');
  });

  it('records every time the link is taken', async () => {
    const id = await seed();
    await recordPortalLinkIssue(db, id, entry('2026-12-23T12:00:00.000Z'));
    await recordPortalLinkIssue(db, id, entry('2026-12-23T12:05:00.000Z'));
    await recordPortalLinkIssue(db, id, entry('2026-12-23T12:05:00.000Z', 'admin-2'));
    expect(await audits(id)).toHaveLength(3);
    expect((await db.doc(`${PORTAL_LINK_COLLECTION}/${id}`).get()).data()!.issuedLog).toHaveLength(3);
  });

  it('adds nothing when the same request is repeated', async () => {
    const id = await seed();
    await recordPortalLinkIssue(db, id, entry('2026-12-23T12:00:00.000Z'));
    await recordPortalLinkIssue(db, id, entry('2026-12-23T12:00:00.000Z'));
    expect(await audits(id)).toHaveLength(1);
    expect((await db.doc(`${PORTAL_LINK_COLLECTION}/${id}`).get()).data()!.issuedLog).toHaveLength(1);
  });

  it('writes nothing at all when the link record does not exist', async () => {
    const id = await seed(false);
    await expect(recordPortalLinkIssue(db, id, entry('2026-12-23T12:00:00.000Z'))).rejects.toMatchObject({ status: 409 });
    expect((await db.doc(`${PORTAL_LINK_COLLECTION}/${id}`).get()).exists).toBe(false);
    expect(await audits(id)).toHaveLength(0);
  });

  it('writes nothing at all when the link record belongs to another organization', async () => {
    const id = await seed();
    await expect(
      recordPortalLinkIssue(db, id, entry('2026-12-23T12:00:00.000Z', 'admin-1', 'org-b')),
    ).rejects.toMatchObject({ status: 409 });
    expect((await db.doc(`${PORTAL_LINK_COLLECTION}/${id}`).get()).data()!.issuedLog).toBeUndefined();
    expect(await audits(id)).toHaveLength(0);
  });

  it('writes nothing at all when the assessment has no organization', async () => {
    const id = await seed();
    await expect(recordPortalLinkIssue(db, id, entry('2026-12-23T12:00:00.000Z', 'admin-1', ' '))).rejects.toMatchObject({ status: 500 });
    expect((await db.doc(`${PORTAL_LINK_COLLECTION}/${id}`).get()).data()!.issuedLog).toBeUndefined();
    expect(await audits(id)).toHaveLength(0);
  });
});
