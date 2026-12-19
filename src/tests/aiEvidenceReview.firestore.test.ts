// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import {
  AI_REVIEW_COLLECTION,
  AI_REVIEW_VERSIONS,
  handleAiReviewDecision,
  handleAiReviewGenerate,
  liveAiReviewStore,
  type AiReviewDeps,
} from '../../server/lib/aiEvidenceReview';
import { MATERIAL_AUDIT_COLLECTION } from '../../server/lib/audit/materialIntent';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('AI evidence review store against real Firestore (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  const ORG = 'air-org';
  const UID = 'air-admin';

  beforeAll(async () => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'ai-review-tests');
    db = getFirestore(app);
    await db.collection('users').doc(UID).set({ organizationId: ORG, role: 'admin' });
  });
  afterAll(async () => {
    await db.terminate();
    await deleteApp(app);
  });

  function deps(modelText: string, ids: string[]): AiReviewDeps {
    return {
      ...liveAiReviewStore(() => db),
      aiAvailable: () => true,
      generate: async () => ({ text: modelText, model: 'gemini-test' }),
      sendUpstreamError: (res) => res.status(502).json({ error: 'AI generation failed' }),
      newId: () => ids.shift() || 'extra',
    };
  }

  function mockRes() {
    const res: any = { statusCode: 200, body: undefined };
    res.status = (code: number) => {
      res.statusCode = code;
      return res;
    };
    res.json = (body: unknown) => {
      res.body = body;
      return res;
    };
    return res;
  }

  const request = (body: Record<string, unknown>) =>
    ({ user: { uid: UID, name: 'Ada' }, body, query: {} }) as any;

  async function seed(id: string, comment: string) {
    await db.collection('assessments').doc(id).set({
      organizationId: ORG,
      status: 'Under Review',
      questions: [{ id: 'q1', question: 'Describe privileged access.', required: true }],
      answers: { q1: 'Partially' },
      comments: { q1: comment },
    });
  }

  const reply = (quote: string) =>
    JSON.stringify({
      findings: [
        {
          type: 'risk',
          severity: 'high',
          title: 'Weak access control',
          detail: 'The vendor describes a weakness.',
          citations: [{ sourceId: 'S1', field: 'comment', quote }],
        },
      ],
    });

  it('writes the review and its audit intent together, then archives it when replaced', async () => {
    const id = 'air-a1';
    await seed(id, 'Contractors sign in with passwords.');
    const d = deps(reply('Contractors sign in with passwords.'), ['air-rev-1', 'air-rev-2']);

    const first = mockRes();
    await handleAiReviewGenerate(request({ assessmentId: id }), first, d);
    expect(first.statusCode).toBe(200);
    const stored = (await db.collection(AI_REVIEW_COLLECTION).doc(id).get()).data()!;
    expect(stored).toMatchObject({ organizationId: ORG, assessmentId: id, reviewId: 'air-rev-1' });
    expect(stored.findings).toHaveLength(1);

    const audits = await db
      .collection(MATERIAL_AUDIT_COLLECTION)
      .where('envelope.objectId', '==', id)
      .get();
    expect(audits.size).toBe(1);
    const envelope = audits.docs[0].data().envelope;
    expect(envelope).toMatchObject({ tenantId: ORG, eventType: 'ai_review.generated', actorId: UID });
    expect(JSON.stringify(envelope)).not.toContain('Contractors');

    const accepted = mockRes();
    await handleAiReviewDecision(
      request({ assessmentId: id, reviewId: 'air-rev-1', findingId: 'f1', decision: 'accepted' }),
      accepted,
      d,
    );
    expect(accepted.statusCode).toBe(200);
    expect(
      (await db.collection(AI_REVIEW_COLLECTION).doc(id).get()).data()!.findings[0].decision,
    ).toMatchObject({ decision: 'accepted', decidedBy: UID });

    // The vendor changes the answer; a new run replaces the draft and keeps the old one.
    await seed(id, 'Contractors now use hardware keys.');
    const second = mockRes();
    await handleAiReviewGenerate(
      request({ assessmentId: id }),
      second,
      { ...d, generate: async () => ({ text: reply('Contractors now use hardware keys.'), model: 'gemini-test' }) },
    );
    expect(second.statusCode).toBe(200);
    expect((await db.collection(AI_REVIEW_COLLECTION).doc(id).get()).data()!.reviewId).toBe('air-rev-2');
    const archived = await db
      .collection(AI_REVIEW_COLLECTION)
      .doc(id)
      .collection(AI_REVIEW_VERSIONS)
      .doc('air-rev-1')
      .get();
    expect(archived.data()!.findings[0].decision.decision).toBe('accepted');
    const allAudits = await db
      .collection(MATERIAL_AUDIT_COLLECTION)
      .where('envelope.objectId', '==', id)
      .get();
    expect(allAudits.docs.map((snap) => snap.data().envelope.eventType).sort()).toEqual([
      'ai_review.finding_decided',
      'ai_review.generated',
      'ai_review.generated',
    ]);
  });

  it('writes nothing when the transaction refuses, and never touches the assessment', async () => {
    const id = 'air-a2';
    await seed(id, 'Admins share one account.');
    const d = deps(reply('Admins share one account.'), ['air-rev-9']);
    const before = (await db.collection('assessments').doc(id).get()).data();
    const res = mockRes();
    await handleAiReviewGenerate(request({ assessmentId: id }), res, {
      ...d,
      generate: async () => {
        await db.collection('assessments').doc(id).update({ decisionOutcome: 'rejected' });
        return { text: reply('Admins share one account.'), model: 'gemini-test' };
      },
    });
    expect(res.statusCode).toBe(409);
    expect((await db.collection(AI_REVIEW_COLLECTION).doc(id).get()).exists).toBe(false);
    const audits = await db
      .collection(MATERIAL_AUDIT_COLLECTION)
      .where('envelope.objectId', '==', id)
      .get();
    expect(audits.size).toBe(0);
    const after = (await db.collection('assessments').doc(id).get()).data();
    expect(after).toEqual({ ...before, decisionOutcome: 'rejected' });
  });
});
