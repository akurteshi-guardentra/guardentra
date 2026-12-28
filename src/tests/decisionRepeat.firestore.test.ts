// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { executeAssessmentTransaction, handleOrgDecision, type EvidenceDeps } from '../../server/lib/evidenceAccess';
import { MATERIAL_AUDIT_COLLECTION } from '../../server/lib/audit/materialIntent';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('sending an assessment back more than once in one review round (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  let n = 0;
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'decision-repeat-tests');
    db = getFirestore(app);
  });
  afterAll(async () => { await db.terminate(); await deleteApp(app); });

  async function seed() {
    const id = `${run}-${n++}`;
    const org = `dr-${id}`;
    const assessmentId = `asm-${id}`;
    const vendorId = `v-${id}`;
    await db.doc(`vendors/${vendorId}`).set({ organizationId: org, name: 'Vendor Co', status: 'Active' });
    await db.doc(`assessments/${assessmentId}`).set({
      organizationId: org, vendorId, status: 'Under Review', progressPct: 100, progress: 100, portalOpen: false,
      questions: [{ id: 'q1', category: 'Access', question: 'MFA?', required: true }], answers: { q1: 'No' },
      submittedSnapshot: { submittedAt: '2026-12-01T00:00:00.000Z' },
    });
    return { org, assessmentId, vendorId };
  }
  type Seeded = Awaited<ReturnType<typeof seed>>;

  const plan = { outcome: 'remediate', residualRiskLevel: 'High', remediationOwner: 'Vendor Owner', remediationDueAt: '2027-02-01', decisionNotes: 'Turn MFA on' };
  async function decide(s: Seeded, change: Record<string, unknown> = {}, uid = 'reviewer') {
    const res = { statusCode: 200, body: null as any, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; } };
    const deps = {
      verifyIdToken: async () => ({ uid, name: uid }),
      getUser: async () => ({ organizationId: s.org, role: 'member' }),
      runAssessmentTransaction: (id: string, ...rest: any[]) => (executeAssessmentTransaction as any)(db, id, ...rest),
    } as unknown as EvidenceDeps;
    await handleOrgDecision(
      { headers: { authorization: 'Bearer t' }, query: {}, body: { assessmentId: s.assessmentId, ...plan, ...change } } as never,
      res as never,
      deps,
    );
    return res;
  }
  const read = async (path: string) => (await db.doc(path).get()).data()!;
  const entries = async (s: Seeded) =>
    (await db.collection(MATERIAL_AUDIT_COLLECTION).where('envelope.tenantId', '==', s.org).get()).docs
      .map((d) => d.data().envelope)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));

  it('records every change of the risk, owner, date or notes, including a change back', async () => {
    const s = await seed();
    const changes = [{}, { residualRiskLevel: 'Low' }, {}, { remediationOwner: 'Someone Else' }, { remediationDueAt: '2027-03-01' }, { decisionNotes: 'Also rotate keys' }];
    for (const [i, change] of changes.entries()) {
      expect((await decide(s, change)).statusCode).toBe(200);
      expect(await entries(s), JSON.stringify(change)).toHaveLength(i + 1);
    }
    expect((await read(`assessment_reviews/${s.assessmentId}`)).decisionNotes).toBe('Also rotate keys');
    const levels = (await entries(s)).map((e) => e.payload.residualRiskLevel);
    expect(levels.filter((l) => l === 'Low')).toHaveLength(1);
    expect((await entries(s)).find((e) => e.payload.residualRiskLevel === 'Low')!.payload.previousResidualRiskLevel).toBe('High');
  });

  it('a retry of the same request succeeds, changes nothing and adds no entry', async () => {
    const s = await seed();
    await decide(s);
    // The vendor has started working on the corrections.
    await db.doc(`assessments/${s.assessmentId}`).update({ status: 'In Progress' });
    const before = [await read(`assessments/${s.assessmentId}`), await read(`assessment_reviews/${s.assessmentId}`), await read(`vendors/${s.vendorId}`)];
    const again = await decide(s);
    expect(again.statusCode).toBe(200);
    expect(again.body.ok).toBe(true);
    expect(again.body.patch.decidedAt).toBe(before[0].decidedAt);
    expect([await read(`assessments/${s.assessmentId}`), await read(`assessment_reviews/${s.assessmentId}`), await read(`vendors/${s.vendorId}`)]).toEqual(before);
    expect(await entries(s)).toHaveLength(1);
  });

  it('the same decision by another person is its own entry', async () => {
    const s = await seed();
    await decide(s);
    await decide(s, {}, 'colleague');
    expect((await entries(s)).map((e) => e.actorId).sort()).toEqual(['colleague', 'reviewer']);
  });

  it('the same words after the vendor submitted again are a new decision', async () => {
    const s = await seed();
    await decide(s);
    await db.doc(`assessments/${s.assessmentId}`).update({
      status: 'Under Review', portalOpen: false, submittedSnapshot: { submittedAt: new Date(Date.now() + 5).toISOString() },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect((await decide(s)).statusCode).toBe(200);
    expect(await entries(s)).toHaveLength(2);
  });

  it('changes made at the same moment each get an entry', async () => {
    const s = await seed();
    await decide(s);
    const results = await Promise.all(['Low', 'Medium', 'Critical'].map((residualRiskLevel) => decide(s, { residualRiskLevel })));
    expect(results.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(await entries(s)).toHaveLength(4);
    const last = (await read(`assessment_reviews/${s.assessmentId}`)).residualRiskLevel;
    expect((await read(`vendors/${s.vendorId}`)).residualRiskLevel).toBe(last);
  }, 60_000);
});
