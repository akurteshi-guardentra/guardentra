// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { markSentOnFirstOpen, needsFirstOpenSend } from '../../server/lib/portalFirstOpen';
import { MATERIAL_AUDIT_COLLECTION, materialAuditEventId } from '../../server/lib/audit/materialIntent';

const host = process.env.FIRESTORE_EMULATOR_HOST;
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) {
  throw new Error('Local emulator required');
}

describe('needsFirstOpenSend', () => {
  const fresh = { status: 'Not Started', portalOpen: true };
  it('is true only for an open assessment that was never sent', () => {
    expect(needsFirstOpenSend(fresh)).toBe(true);
    expect(needsFirstOpenSend({ ...fresh, status: 'Sent' })).toBe(false);
    expect(needsFirstOpenSend({ ...fresh, status: 'In Progress' })).toBe(false);
    expect(needsFirstOpenSend({ ...fresh, status: 'Under Review' })).toBe(false);
    expect(needsFirstOpenSend({ ...fresh, portalOpen: false })).toBe(false);
    expect(needsFirstOpenSend({ status: 'Not Started' })).toBe(false);
    expect(needsFirstOpenSend({ ...fresh, sentAt: '2026-12-01T00:00:00.000Z' })).toBe(false);
    expect(needsFirstOpenSend({ ...fresh, completedAt: '2026-12-01T00:00:00.000Z' })).toBe(false);
    expect(needsFirstOpenSend({ ...fresh, decisionOutcome: 'rejected' })).toBe(false);
  });
});

describe.skipIf(!host)('a link passed on by hand, on the local Firestore emulator', () => {
  let app: App;
  let db: Firestore;
  const run = `first-open-${Date.now()}`;
  const org = `${run}-org`;
  const vendorId = `${run}-vendor`;
  const at = new Date('2026-12-29T10:00:00.000Z');

  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, run);
    db = getFirestore(app);
  });
  afterAll(async () => {
    await deleteApp(app);
  });

  async function seed(id: string, extra: Record<string, unknown> = {}) {
    await db.collection('vendors').doc(vendorId).set({ organizationId: org, name: 'Hand Delivered', assessmentStatus: 'Not Started' });
    await db.collection('assessments').doc(id).set({
      organizationId: org,
      vendorId,
      status: 'Not Started',
      portalOpen: true,
      createdAt: '2026-12-28T09:00:00.000Z',
      ...extra,
    });
  }
  const sentEventId = (id: string) =>
    materialAuditEventId([org, 'assessment.sent', id, '2026-12-28T09:00:00.000Z']);

  it('the first opening makes it Sent, with one history entry that names the link', async () => {
    const id = `${run}-a`;
    await seed(id);
    const after = await markSentOnFirstOpen(db, id, () => at);
    expect(after?.status).toBe('Sent');

    const stored = (await db.collection('assessments').doc(id).get()).data();
    expect(stored).toMatchObject({ status: 'Sent', sentAt: at.toISOString(), portalOpen: true });
    expect((await db.collection('vendors').doc(vendorId).get()).data()?.assessmentStatus).toBe('Sent');

    const entry = (await db.collection(MATERIAL_AUDIT_COLLECTION).doc(sentEventId(id)).get()).data();
    expect(entry?.envelope).toMatchObject({
      tenantId: org,
      eventType: 'assessment.sent',
      actorType: 'system',
      objectId: id,
      payload: { vendorId, queueAccepted: false, deliveredBy: 'link_opened' },
    });
  });

  it('a second opening changes nothing', async () => {
    const id = `${run}-a`;
    const later = new Date('2026-12-30T10:00:00.000Z');
    const after = await markSentOnFirstOpen(db, id, () => later);
    expect(after?.sentAt).toBe(at.toISOString());
    expect((await db.collection('assessments').doc(id).get()).data()?.sentAt).toBe(at.toISOString());
  });

  it('two openings at the same moment leave one entry and one sent time', async () => {
    const id = `${run}-b`;
    await seed(id);
    const [one, two] = await Promise.all([
      markSentOnFirstOpen(db, id, () => at),
      markSentOnFirstOpen(db, id, () => new Date('2026-12-29T10:00:01.000Z')),
    ]);
    expect(one?.status).toBe('Sent');
    expect(two?.status).toBe('Sent');
    expect(one?.sentAt).toBe(two?.sentAt);
    expect((await db.collection(MATERIAL_AUDIT_COLLECTION).doc(sentEventId(id)).get()).exists).toBe(true);
  });

  it('leaves an emailed, a started, a submitted and a closed assessment alone', async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['sent', { status: 'Sent', sentAt: '2026-12-28T09:30:00.000Z' }],
      ['started', { status: 'In Progress', sentAt: '2026-12-28T09:30:00.000Z' }],
      ['submitted', { status: 'Under Review', portalOpen: false }],
      ['closed', { portalOpen: false }],
    ];
    for (const [name, extra] of cases) {
      const id = `${run}-${name}`;
      await seed(id, extra);
      const before = (await db.collection('assessments').doc(id).get()).data();
      await markSentOnFirstOpen(db, id, () => at);
      expect((await db.collection('assessments').doc(id).get()).data(), name).toEqual(before);
      expect((await db.collection(MATERIAL_AUDIT_COLLECTION).doc(sentEventId(id)).get()).exists, name).toBe(false);
    }
  });

  it('does not touch a vendor of another company, and answers null for a missing assessment', async () => {
    const id = `${run}-c`;
    await seed(id);
    await db.collection('vendors').doc(vendorId).set({ organizationId: 'someone-else', assessmentStatus: 'Not Started' });
    await markSentOnFirstOpen(db, id, () => at);
    expect((await db.collection('assessments').doc(id).get()).data()?.status).toBe('Sent');
    expect((await db.collection('vendors').doc(vendorId).get()).data()?.assessmentStatus).toBe('Not Started');
    expect(await markSentOnFirstOpen(db, `${run}-missing`, () => at)).toBeNull();
  });
});
