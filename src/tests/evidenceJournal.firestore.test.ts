// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { writeValidationTrustRecord } from '../../server/lib/evidenceAccess';
import { writeScannerTrustRecordIn } from '../../server/lib/malwareScanner/scanObject';
import { MATERIAL_AUDIT_COLLECTION } from '../../server/lib/audit/materialIntent';
import { evidencePathHash } from '../../server/lib/audit/evidenceJournal';
import { encodeTrustMapKey, type EvidenceTrustRecord } from '../lib/vendor/evidenceTrust';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('#436 B4: an uploaded file is journalled with its trust record (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  let n = 0;
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'evidence-journal-tests');
    db = getFirestore(app);
  });
  afterAll(async () => { await db.terminate(); await deleteApp(app); });

  async function seed(extra: Record<string, unknown> = {}) {
    const org = `ej-${run}-${n++}`;
    const assessmentId = `a-${run}-${n++}`;
    await db.doc(`assessments/${assessmentId}`).set({ organizationId: org, vendorId: 'v1', portalOpen: true, ...extra });
    return { org, assessmentId, path: `portal/${assessmentId}/SECRET-FILE-NAME.pdf` };
  }
  const journal = async (org: string) =>
    (await db.collection(MATERIAL_AUDIT_COLLECTION).get()).docs
      .map((d) => d.data())
      .filter((d) => d.envelope?.tenantId === org)
      .sort((a, b) => String(a.envelope.createdAt).localeCompare(String(b.envelope.createdAt)));
  const trust = async (assessmentId: string, path: string) =>
    ((await db.doc(`assessments/${assessmentId}`).get()).data()!.evidenceTrustByStoragePath || {})[encodeTrustMapKey(path)];

  const pending = (path: string, generation = '111', updatedAt = '2026-12-24T10:00:00.000Z'): EvidenceTrustRecord => ({
    state: 'scan_pending', storagePath: path, contentType: 'application/pdf', sizeBytes: 1234, generation, updatedAt, validation: 'validated',
  });
  const verdict = (path: string, state: 'clean' | 'quarantined' | 'scan_failed', generation = '111'): EvidenceTrustRecord => ({
    state, storagePath: path, contentType: 'application/pdf', sizeBytes: 1234, generation, updatedAt: '2026-12-24T10:01:00.000Z',
    scanner: {
      engine: 'clamav',
      verdict: state === 'clean' ? 'clean' : state === 'quarantined' ? 'infected' : 'error',
      scannedAt: '2026-12-24T10:01:00.000Z',
    },
  });

  it('registering a file writes one entry with a path hash and no file name', async () => {
    const s = await seed();
    await writeValidationTrustRecord(db, s.assessmentId, s.path, pending(s.path), 'portal-uid');
    const entries = await journal(s.org);
    expect(entries).toHaveLength(1);
    expect(entries[0].envelope).toMatchObject({
      tenantId: s.org,
      eventType: 'evidence.registered',
      actorId: 'portal-uid',
      actorType: 'portal',
      objectType: 'assessment',
      objectId: s.assessmentId,
      payload: {
        pathHash: evidencePathHash(s.path),
        generation: '111',
        state: 'scan_pending',
        sizeBytes: 1234,
        contentType: 'application/pdf',
        validation: 'validated',
      },
    });
    expect(JSON.stringify(entries[0])).not.toContain('SECRET-FILE-NAME');
    expect((await trust(s.assessmentId, s.path)).state).toBe('scan_pending');
  });

  it('a repeated check of the same file version adds nothing', async () => {
    const s = await seed();
    await writeValidationTrustRecord(db, s.assessmentId, s.path, pending(s.path), 'portal-uid');
    await writeValidationTrustRecord(db, s.assessmentId, s.path, pending(s.path, '111', '2026-12-24T10:00:05.000Z'), 'portal-uid');
    expect(await journal(s.org)).toHaveLength(1);
  });

  it('a refused file is journalled as refused', async () => {
    const s = await seed();
    await writeValidationTrustRecord(
      db, s.assessmentId, s.path,
      { state: 'quarantined', storagePath: s.path, contentType: 'application/x-msdownload', sizeBytes: 10, generation: '5', updatedAt: '2026-12-24T10:00:00.000Z', validation: 'rejected' },
      'portal-uid',
    );
    const entries = await journal(s.org);
    expect(entries.map((e) => [e.envelope.eventType, e.envelope.payload.state, e.envelope.payload.validation])).toEqual([
      ['evidence.registered', 'quarantined', 'rejected'],
    ]);
  });

  it('a closed portal or a missing assessment writes no entry and no record', async () => {
    const s = await seed({ portalOpen: false });
    await expect(writeValidationTrustRecord(db, s.assessmentId, s.path, pending(s.path), 'portal-uid')).rejects.toMatchObject({ status: 403 });
    await expect(writeValidationTrustRecord(db, `missing-${run}`, `portal/missing-${run}/f.pdf`, pending(`portal/missing-${run}/f.pdf`), 'x')).rejects.toMatchObject({ status: 404 });
    expect(await journal(s.org)).toHaveLength(0);
    expect(await trust(s.assessmentId, s.path)).toBeUndefined();
  });

  it('an assessment without an organization is refused, and nothing is recorded', async () => {
    const s = await seed({ organizationId: '' });
    await expect(writeValidationTrustRecord(db, s.assessmentId, s.path, pending(s.path), 'portal-uid')).rejects.toMatchObject({ status: 500 });
    expect(await trust(s.assessmentId, s.path)).toBeUndefined();
  });

  it.each([
    ['clean', 'clean'],
    ['quarantined', 'infected'],
    ['scan_failed', 'error'],
  ] as const)('the scanner verdict %s is journalled once, by the system', async (state, expectedVerdict) => {
    const s = await seed();
    await writeValidationTrustRecord(db, s.assessmentId, s.path, pending(s.path), 'portal-uid');
    await writeScannerTrustRecordIn(db, s.assessmentId, s.path, verdict(s.path, state));
    await writeScannerTrustRecordIn(db, s.assessmentId, s.path, verdict(s.path, state));
    const entries = await journal(s.org);
    expect(entries.map((e) => e.envelope.eventType)).toEqual(['evidence.registered', 'evidence.scan_recorded']);
    expect(entries[1].envelope).toMatchObject({
      actorId: null,
      actorType: 'system',
      objectId: s.assessmentId,
      payload: { pathHash: evidencePathHash(s.path), generation: '111', state, verdict: expectedVerdict, engine: 'clamav' },
    });
    expect(JSON.stringify(entries[1])).not.toContain('SECRET-FILE-NAME');
    expect((await trust(s.assessmentId, s.path)).state).toBe(state);
  });

  it('a verdict for another file version is refused and leaves no entry', async () => {
    const s = await seed();
    await writeValidationTrustRecord(db, s.assessmentId, s.path, pending(s.path), 'portal-uid');
    await expect(writeScannerTrustRecordIn(db, s.assessmentId, s.path, verdict(s.path, 'clean', '999'))).rejects.toMatchObject({ status: 409 });
    expect((await journal(s.org)).map((e) => e.envelope.eventType)).toEqual(['evidence.registered']);
    expect((await trust(s.assessmentId, s.path)).state).toBe('scan_pending');
  });

  it('a verdict for a path of another assessment is refused', async () => {
    const s = await seed();
    const other = await seed();
    await expect(writeScannerTrustRecordIn(db, s.assessmentId, other.path, verdict(other.path, 'clean'))).rejects.toMatchObject({ status: 400 });
    expect(await journal(s.org)).toHaveLength(0);
    expect(await journal(other.org)).toHaveLength(0);
  });

  it('a verdict on an assessment without an organization is refused and the file stays unscanned', async () => {
    const s = await seed();
    await writeValidationTrustRecord(db, s.assessmentId, s.path, pending(s.path), 'portal-uid');
    await db.doc(`assessments/${s.assessmentId}`).update({ organizationId: '' });
    await expect(writeScannerTrustRecordIn(db, s.assessmentId, s.path, verdict(s.path, 'clean'))).rejects.toMatchObject({ status: 500 });
    expect((await trust(s.assessmentId, s.path)).state).toBe('scan_pending');
    expect((await journal(s.org)).map((e) => e.envelope.eventType)).toEqual(['evidence.registered']);
  });

  it('an entry that already exists does not stop the trust record', async () => {
    const s = await seed();
    const { evidenceTrustAuditIntent } = await import('../../server/lib/audit/evidenceJournal');
    const intent = evidenceTrustAuditIntent({
      tenantId: s.org, assessmentId: s.assessmentId, storagePath: s.path, record: pending(s.path), source: 'validation', actorId: 'portal-uid',
    });
    await db.collection(MATERIAL_AUDIT_COLLECTION).doc(intent.eventId).set({ envelope: { tenantId: s.org, createdAt: 'earlier', marker: true } });
    await writeValidationTrustRecord(db, s.assessmentId, s.path, pending(s.path), 'portal-uid');
    expect((await trust(s.assessmentId, s.path)).state).toBe('scan_pending');
    const entries = await journal(s.org);
    expect(entries).toHaveLength(1);
    expect(entries[0].envelope.marker).toBe(true);
  });

  it('a new version of the same file gets its own entry', async () => {
    const s = await seed();
    await writeValidationTrustRecord(db, s.assessmentId, s.path, pending(s.path, '111'), 'portal-uid');
    await writeValidationTrustRecord(db, s.assessmentId, s.path, pending(s.path, '222', '2026-12-24T11:00:00.000Z'), 'portal-uid');
    expect((await journal(s.org)).map((e) => e.envelope.payload.generation)).toEqual(['111', '222']);
  });
});
