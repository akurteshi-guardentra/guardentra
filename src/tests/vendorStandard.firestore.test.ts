// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import {
  STANDARD_CHECK_COLLECTION,
  handleStandardCheckGenerate,
  handleStandardCheckVerdict,
  liveStandardCheckStore,
  type StandardCheckDeps,
} from '../../server/lib/standardCheck';
import { liveVendorStandardStore, standardHash, vendorStandardRef } from '../../server/lib/vendorStandard';
import { MATERIAL_AUDIT_COLLECTION } from '../../server/lib/audit/materialIntent';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('#436 B11: vendor standard stores against real Firestore (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  const ORG = 'vs-org';
  const ADMIN = 'vs-admin';
  const MEMBER = 'vs-member';

  beforeAll(async () => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'vendor-standard-tests');
    db = getFirestore(app);
    await db.collection('organizations').doc(ORG).set({ name: 'Synthetic Org' });
    await db.collection('users').doc(ADMIN).set({ organizationId: ORG, role: 'admin' });
    await db.collection('users').doc(MEMBER).set({ organizationId: ORG, role: 'member' });
    await db.collection('users').doc('vs-unclaimed').set({ organizationId: ORG, role: 'admin', seatCountApplied: false });
  });
  afterAll(async () => {
    await db.terminate();
    await deleteApp(app);
  });

  const store = () => liveVendorStandardStore(() => db);
  const save = (actorUid: string, requirements: unknown, expectedVersion: number, at = new Date().toISOString()) =>
    store().save({ actorUid, actorName: 'Ada Admin', requirements, expectedVersion, at });

  async function journal(eventType: string) {
    const snap = await db.collection(MATERIAL_AUDIT_COLLECTION).where('envelope.tenantId', '==', ORG).get();
    return snap.docs.map((d) => d.data().envelope).filter((e) => e.eventType === eventType);
  }

  it('an administrator saves versions 1 and 2, each with a copy and one journal entry without the text', async () => {
    const first = await save(ADMIN, [{ text: 'Our data is encrypted when stored and when sent.' }], 0);
    expect(first.outcome).toBe('changed');
    if (first.outcome !== 'changed') return;
    expect(first.standard.version).toBe(1);
    const id = first.standard.requirements[0].id;
    expect(id).toMatch(/^req_[0-9a-f]{12}$/);

    const second = await save(
      ADMIN,
      [
        { id, text: 'Our data is encrypted when stored and when sent.' },
        { text: 'We are told about a security incident within 72 hours.' },
      ],
      1,
    );
    expect(second.outcome).toBe('changed');
    if (second.outcome !== 'changed') return;
    expect(second.standard.requirements[0].id).toBe(id);

    const ref = vendorStandardRef(db, ORG);
    expect((await ref.get()).data()).toMatchObject({ version: 2, updatedBy: ADMIN });
    expect((await ref.collection('versions').doc('1').get()).data()?.requirements).toHaveLength(1);
    expect((await ref.collection('versions').doc('2').get()).data()?.requirements).toHaveLength(2);

    const entries = await journal('organization.vendor_standard_changed');
    expect(entries).toHaveLength(2);
    const latest = entries.find((e) => e.payload.version === 2);
    expect(latest.payload).toMatchObject({
      previousVersion: 1,
      requirements: 2,
      added: 1,
      removed: 0,
      reworded: 0,
      standardHash: standardHash(second.standard.requirements),
    });
    expect(JSON.stringify(entries)).not.toContain('encrypted');
  });

  it('saving the same list changes nothing, and an edit made on an older version is refused', async () => {
    const current = await store().read(ORG);
    const same = await save(ADMIN, current.requirements, current.version);
    expect(same.outcome).toBe('unchanged');
    const stale = await save(ADMIN, [{ text: 'Something written on an old screen.' }], current.version - 1);
    expect(stale.outcome).toBe('conflict');
    expect((await store().read(ORG)).version).toBe(current.version);
    expect(await journal('organization.vendor_standard_changed')).toHaveLength(2);
  });

  it('a member, an administrator without a claimed seat and an unknown user change nothing', async () => {
    const current = await store().read(ORG);
    for (const uid of [MEMBER, 'vs-unclaimed', 'vs-nobody']) {
      const result = await save(uid, [], current.version);
      expect(result.outcome, uid).toBe('not_admin');
    }
    expect((await store().read(ORG)).requirements).toHaveLength(2);
  });

  it('a verdict and an AI draft are written with their journal entries in one transaction', async () => {
    const standard = await store().read(ORG);
    await db.collection('assessments').doc('vs-asm').set({
      organizationId: ORG,
      status: 'Under Review',
      questions: [{ id: 'q1', question: 'Is customer data encrypted at rest?', required: true }],
      answers: { q1: 'Yes' },
      comments: { q1: 'All customer data is encrypted at rest with AES-256.' },
    });
    const deps: StandardCheckDeps = {
      ...liveStandardCheckStore(() => db),
      enabled: () => true,
      aiEnabled: () => true,
      aiAvailable: () => true,
      generate: async () => ({
        text: JSON.stringify({
          checks: [
            {
              requirementId: 'R1',
              reading: 'supports',
              detail: 'The vendor names encryption at rest.',
              citations: [{ sourceId: 'S1', field: 'comment', quote: 'encrypted at rest with AES-256' }],
            },
          ],
        }),
        model: 'gemini-test',
      }),
      sendUpstreamError: (res) => res.status(502).json({ error: 'AI generation failed' }),
      newId: () => 'vs-run-1',
    };
    const mockRes = () => {
      const res: any = { statusCode: 200, body: undefined };
      res.status = (code: number) => ((res.statusCode = code), res);
      res.json = (body: unknown) => ((res.body = body), res);
      res.setHeader = () => undefined;
      return res;
    };
    const request = (body: Record<string, unknown>) => ({ user: { uid: MEMBER, name: 'Mo' }, body, query: {} }) as any;

    const drafted = mockRes();
    await handleStandardCheckGenerate(request({ assessmentId: 'vs-asm' }), drafted, deps);
    expect(drafted.statusCode).toBe(200);
    expect(drafted.body.check.items[0].draft.reading).toBe('supports');

    const judged = mockRes();
    await handleStandardCheckVerdict(
      request({ assessmentId: 'vs-asm', requirementId: standard.requirements[0].id, standardVersion: standard.version, verdict: 'met' }),
      judged,
      deps,
    );
    expect(judged.statusCode).toBe(200);

    const stored = (await db.collection(STANDARD_CHECK_COLLECTION).doc('vs-asm').get()).data();
    expect(stored).toMatchObject({ organizationId: ORG, standardVersion: standard.version });
    expect(stored?.verdicts[standard.requirements[0].id]).toMatchObject({ verdict: 'met', aiReading: 'supports', decidedBy: MEMBER });
    expect(stored?.ai.runId).toBe('vs-run-1');
    expect(await journal('standard_check.ai_drafted')).toHaveLength(1);
    expect(await journal('standard_check.requirement_judged')).toHaveLength(1);

    // A verdict for a standard that changed in between is refused inside the transaction.
    await save(ADMIN, [standard.requirements[0]], standard.version);
    const late = mockRes();
    await handleStandardCheckVerdict(
      request({ assessmentId: 'vs-asm', requirementId: standard.requirements[0].id, standardVersion: standard.version, verdict: 'not_met' }),
      late,
      deps,
    );
    expect(late.statusCode).toBe(409);
    expect(await journal('standard_check.requirement_judged')).toHaveLength(1);

    // No verdict without its journal entry: the stored check is lost while its history stays,
    // so the count would start again at an entry id that is in use. Nothing is written.
    const current = await store().read(ORG);
    await db.collection(STANDARD_CHECK_COLLECTION).doc('vs-asm').delete();
    const refused = mockRes();
    await handleStandardCheckVerdict(
      request({ assessmentId: 'vs-asm', requirementId: current.requirements[0].id, standardVersion: current.version, verdict: 'met' }),
      refused,
      deps,
    );
    expect(refused.statusCode).toBe(409);
    expect(refused.body.error).toContain('out of step');
    expect((await db.collection(STANDARD_CHECK_COLLECTION).doc('vs-asm').get()).exists).toBe(false);
    expect(await journal('standard_check.requirement_judged')).toHaveLength(1);
  });
});
