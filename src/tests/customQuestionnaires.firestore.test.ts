// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import {
  CUSTOM_QUESTIONNAIRES_EVENT,
  customQuestionnairesRef,
  liveCustomQuestionnairesStore,
  questionnairesHash,
} from '../../server/lib/customQuestionnaires';
import { handleAssessmentCreate } from '../../server/lib/assessmentCreate';
import { MATERIAL_AUDIT_COLLECTION } from '../../server/lib/audit/materialIntent';
import { buildQuestionsForPackIds, resolvePackIdsForFrameworks } from '../lib/vendor/frameworkPacks';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('#528: custom questionnaires against real Firestore (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  const ORG = 'cq-org';
  const OTHER = 'cq-other-org';
  const ADMIN = 'cq-admin';
  const MEMBER = 'cq-member';
  const OTHER_ADMIN = 'cq-other-admin';
  const VENDOR = 'cq-vendor';
  const FREE_ORG = 'cq-free-org';
  const FREE_ADMIN = 'cq-free-admin';
  const FREE_VENDOR = 'cq-free-vendor';

  beforeAll(async () => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'custom-questionnaires-tests');
    db = getFirestore(app);
    // Custom questionnaires are part of the Professional plan; a plan counts only while it is paid for.
    const paid = { planId: 'professional', subscriptionStatus: 'active' };
    await db.collection('organizations').doc(ORG).set({ name: 'Synthetic Org', ...paid });
    await db.collection('organizations').doc(OTHER).set({ name: 'Other Synthetic Org', ...paid, planId: 'enterprise' });
    await db.collection('organizations').doc(FREE_ORG).set({ name: 'Free Synthetic Org' });
    await db.collection('users').doc(FREE_ADMIN).set({ organizationId: FREE_ORG, role: 'admin' });
    await db.collection('vendors').doc(FREE_VENDOR).set({ organizationId: FREE_ORG, name: 'Free Synthetic Vendor' });
    await db.collection('users').doc(ADMIN).set({ organizationId: ORG, role: 'admin' });
    await db.collection('users').doc(MEMBER).set({ organizationId: ORG, role: 'member' });
    await db.collection('users').doc(OTHER_ADMIN).set({ organizationId: OTHER, role: 'admin' });
    await db.collection('users').doc('cq-unclaimed').set({ organizationId: ORG, role: 'admin', seatCountApplied: false });
    await db.collection('vendors').doc(VENDOR).set({ organizationId: ORG, name: 'Synthetic Vendor' });
  });
  afterAll(async () => {
    await db.terminate();
    await deleteApp(app);
  });

  const store = () => liveCustomQuestionnairesStore(() => db);
  const save = (actorUid: string, questionnaires: unknown, expectedVersion: number) =>
    store().save({ actorUid, actorName: 'Ada Admin', questionnaires, expectedVersion, at: new Date().toISOString() });

  async function journal(tenant: string, eventType: string) {
    const snap = await db.collection(MATERIAL_AUDIT_COLLECTION).where('envelope.tenantId', '==', tenant).get();
    return snap.docs.map((d) => d.data().envelope).filter((e) => e.eventType === eventType);
  }

  function res() {
    const out: any = { statusCode: 200, body: null };
    out.status = (n: number) => ((out.statusCode = n), out);
    out.json = (body: unknown) => ((out.body = body), out);
    return out;
  }
  let requestSeq = 0;
  async function create(uid: string, body: Record<string, unknown>, enabled = true) {
    requestSeq += 1;
    const r = res();
    await handleAssessmentCreate(
      {
        headers: { authorization: 'Bearer t' },
        body: {
          requestId: `cq-request-${requestSeq}-${Date.now()}`,
          vendorId: VENDOR,
          dueAt: new Date(Date.now() + 14 * 86_400_000).toISOString(),
          ...body,
        },
      } as any,
      r,
      {
        db,
        verifyIdToken: async () => ({ uid }) as any,
        customQuestionnairesEnabled: () => enabled,
        partnerWorkspacesEnabled: () => false,
      },
    );
    return r;
  }

  let cloudId = '';
  let agencyId = '';

  it('an administrator saves versions 1 and 2, each with a copy and one journal entry without the text', async () => {
    const first = await save(ADMIN, [{ name: 'Cloud providers', questions: [{ text: 'Do you tell us before you move our data?' }] }], 0);
    expect(first.outcome).toBe('changed');
    if (first.outcome !== 'changed') return;
    cloudId = first.stored.questionnaires[0].id;
    expect(cloudId).toMatch(/^cq_[0-9a-f]{12}$/);
    const firstQuestionId = first.stored.questionnaires[0].questions[0].id;
    expect(firstQuestionId).toMatch(/^cqq_[0-9a-f]{12}$/);

    const second = await save(
      ADMIN,
      [
        {
          id: cloudId,
          name: 'Cloud providers',
          questions: [
            { id: firstQuestionId, text: 'Do you tell us before you move our data?' },
            { text: 'Where is our data stored?', type: 'multiple_choice', options: ['In the EU', 'In the US'], category: 'Data Protection' },
          ],
        },
        { name: 'Agencies', questions: [{ text: 'Do you screen new staff before they start?', category: 'Access Control' }] },
      ],
      1,
    );
    expect(second.outcome).toBe('changed');
    if (second.outcome !== 'changed') return;
    expect(second.stored.questionnaires[0].questions[0].id).toBe(firstQuestionId);
    agencyId = second.stored.questionnaires[1].id;

    const ref = customQuestionnairesRef(db, ORG);
    expect((await ref.get()).data()).toMatchObject({ version: 2, updatedBy: ADMIN });
    expect((await ref.collection('versions').doc('1').get()).data()?.questionnaires).toHaveLength(1);
    expect((await ref.collection('versions').doc('2').get()).data()?.questionnaires).toHaveLength(2);

    const entries = await journal(ORG, CUSTOM_QUESTIONNAIRES_EVENT);
    expect(entries).toHaveLength(2);
    const last = entries.find((e) => e.payload.version === 2);
    expect(last.payload).toMatchObject({
      previousVersion: 1,
      questionnaires: 2,
      questions: 3,
      added: 1,
      removed: 0,
      changed: 1,
      questionnairesHash: questionnairesHash(second.stored.questionnaires),
    });
    expect(JSON.stringify(entries)).not.toContain('move our data');
  });

  it('saving the same list again, an old version, a member and an unclaimed seat change nothing', async () => {
    const current = await store().read(ORG);
    expect((await save(ADMIN, current.questionnaires, 2)).outcome).toBe('unchanged');
    expect((await save(ADMIN, [], 1)).outcome).toBe('conflict');
    expect((await save(MEMBER, [], 2)).outcome).toBe('not_admin');
    expect((await save('cq-unclaimed', [], 2)).outcome).toBe('not_admin');
    expect((await save('cq-nobody', [], 2)).outcome).toBe('not_admin');
    expect((await store().read(ORG)).version).toBe(2);
    expect(await journal(ORG, CUSTOM_QUESTIONNAIRES_EVENT)).toHaveLength(2);
  });

  it('a member sends a questionnaire of the workspace on its own', async () => {
    const r = await create(MEMBER, { frameworks: ['custom'], customQuestionnaireIds: [cloudId] });
    expect(r.statusCode).toBe(200);
    const doc = (await db.collection('assessments').doc(r.body.assessmentId).get()).data()!;
    expect(doc.organizationId).toBe(ORG);
    expect(doc.frameworks).toEqual(['custom']);
    expect(doc.frameworkPackIds).toEqual([]);
    expect(doc.frameworkName).toBe('Cloud providers');
    expect(doc.questionCount).toBe(2);
    expect(doc.sourceQuestionCount).toBe(2);
    expect(doc.customQuestionnaires).toEqual([{ id: cloudId, name: 'Cloud providers', questionCount: 2 }]);
    expect(doc.customQuestionnairesVersion).toBe(2);
    expect(doc.questions.map((q: any) => [q.id, q.question, q.type, q.options, q.category])).toEqual([
      ['q_1', 'Do you tell us before you move our data?', 'yesno', ['Yes', 'No', 'Partially', 'Not Applicable'], 'Company Profile'],
      ['q_2', 'Where is our data stored?', 'multiple_choice', ['In the EU', 'In the US'], 'Data Protection'],
    ]);
    expect(doc.questions[0].controlKey).toMatch(new RegExp(`^custom:${cloudId}:cqq_`));

    const created = (await journal(ORG, 'assessment.created')).find((e) => e.objectId === r.body.assessmentId);
    expect(created.payload).toMatchObject({
      frameworks: ['custom'],
      questionCount: 2,
      customQuestionnaireIds: [cloudId],
      customQuestionnairesVersion: 2,
      customQuestionCount: 2,
    });
  });

  it('adds two questionnaires after the pack questions, which the size limit does not drop', async () => {
    const r = await create(MEMBER, {
      frameworks: ['soc2'],
      customQuestionnaireIds: [agencyId, cloudId],
      triageTier: 'Lite',
    });
    expect(r.statusCode).toBe(200);
    const doc = (await db.collection('assessments').doc(r.body.assessmentId).get()).data()!;
    const pack = buildQuestionsForPackIds(resolvePackIdsForFrameworks(['soc2']));
    const packCount = Math.min(20, pack.length);
    expect(doc.frameworks).toEqual(['soc2', 'custom']);
    expect(doc.questionCount).toBe(packCount + 3);
    expect(doc.questions.slice(0, packCount).every((q: any) => !String(q.controlKey).startsWith('custom:'))).toBe(true);
    expect(doc.questions.slice(packCount).map((q: any) => q.question)).toEqual([
      'Do you screen new staff before they start?',
      'Do you tell us before you move our data?',
      'Where is our data stored?',
    ]);
    expect(new Set(doc.questions.map((q: any) => q.id)).size).toBe(doc.questionCount);
    expect(doc.frameworkName).toMatch(/, Agencies, Cloud providers$/);
  });

  it('a later edit does not change an assessment already created', async () => {
    const r = await create(MEMBER, { frameworks: ['custom'], customQuestionnaireIds: [agencyId] });
    const current = await store().read(ORG);
    const edited = current.questionnaires.map((q) =>
      q.id === agencyId ? { ...q, questions: [{ id: q.questions[0].id, text: 'Do you screen every new member of staff?', category: 'Access Control' }] } : q,
    );
    expect((await save(ADMIN, edited, current.version)).outcome).toBe('changed');
    const doc = (await db.collection('assessments').doc(r.body.assessmentId).get()).data()!;
    expect(doc.questions[0].question).toBe('Do you screen new staff before they start?');
    expect(doc.customQuestionnairesVersion).toBe(2);
  });

  it('refuses ids that are not stored for this workspace, another workspace’s ids included', async () => {
    const theirs = await save(OTHER_ADMIN, [{ name: 'Theirs', questions: [{ text: 'A question of the other workspace?' }] }], 0);
    expect(theirs.outcome).toBe('changed');
    if (theirs.outcome !== 'changed') return;
    const theirId = theirs.stored.questionnaires[0].id;
    for (const ids of [[theirId], ['cq_000000000000'], [cloudId, theirId]]) {
      const r = await create(MEMBER, { frameworks: ['soc2'], customQuestionnaireIds: ids });
      expect(r.statusCode).toBe(409);
      expect(r.body.error).toMatch(/changed or removed/);
    }
    const all = await db.collection('assessments').where('organizationId', '==', ORG).get();
    expect(JSON.stringify(all.docs.map((d) => d.data().questions))).not.toContain('other workspace');
  });

  it('refuses malformed ids, and everything while the switch is off', async () => {
    for (const ids of ['cq_a', ['a/b'], [42], Array.from({ length: 11 }, (_, i) => `cq_${i}`)]) {
      expect((await create(MEMBER, { frameworks: ['soc2'], customQuestionnaireIds: ids })).statusCode).toBe(400);
    }
    const off = await create(MEMBER, { frameworks: ['soc2'], customQuestionnaireIds: [cloudId] }, false);
    expect(off.statusCode).toBe(409);
    expect(off.body.error).toMatch(/not available yet/);
  });

  it('without chosen questionnaires nothing changes: "custom" alone is refused, with a pack it is dropped', async () => {
    const alone = await create(MEMBER, { frameworks: ['custom'] });
    expect(alone.statusCode).toBe(409);
    const withPack = await create(MEMBER, { frameworks: ['soc2', 'custom'] }, false);
    expect(withPack.statusCode).toBe(200);
    const doc = (await db.collection('assessments').doc(withPack.body.assessmentId).get()).data()!;
    expect(doc.frameworks).toEqual(['soc2']);
    expect(doc.customQuestionnaires).toBeUndefined();
    expect(doc.questions.some((q: any) => String(q.controlKey).startsWith('custom:'))).toBe(false);
  });

  it('the version the sender saw must still be the stored one; a questionnaire that adds nothing is refused', async () => {
    await db.collection('vendors').doc('cq-other-vendor').set({ organizationId: OTHER, name: 'Other Synthetic Vendor' });
    const before = await store().read(OTHER);
    const packWording = buildQuestionsForPackIds(resolvePackIdsForFrameworks(['soc2'])).slice(0, 2).map((q) => q.question);
    const saved = await save(
      OTHER_ADMIN,
      [
        { name: 'Only repeats', questions: packWording.map((text) => ({ text })) },
        { name: 'One repeat', questions: [{ text: packWording[0] }, { text: 'Do you screen new staff before they start?' }] },
      ],
      before.version,
    );
    expect(saved.outcome).toBe('changed');
    if (saved.outcome !== 'changed') return;
    const [repeats, mixed] = saved.stored.questionnaires;
    const send = (body: Record<string, unknown>) =>
      create(OTHER_ADMIN, { vendorId: 'cq-other-vendor', frameworks: ['soc2'], ...body });

    for (const version of [saved.stored.version - 1, saved.stored.version + 1]) {
      const stale = await send({ customQuestionnaireIds: [mixed.id], customQuestionnairesVersion: version });
      expect(stale.statusCode).toBe(409);
      expect(stale.body.error).toMatch(/changed or removed/);
    }
    for (const version of [0, -1, '3', 1.5]) {
      expect((await send({ customQuestionnaireIds: [mixed.id], customQuestionnairesVersion: version })).statusCode).toBe(400);
    }
    const empty = await send({ customQuestionnaireIds: [repeats.id, mixed.id], customQuestionnairesVersion: saved.stored.version });
    expect(empty.statusCode).toBe(409);
    expect(empty.body.error).toContain('Every question of "Only repeats" is already asked');
    expect((await db.collection('assessments').where('organizationId', '==', OTHER).get()).size).toBe(0);

    const ok = await send({ customQuestionnaireIds: [mixed.id], customQuestionnairesVersion: saved.stored.version });
    expect(ok.statusCode).toBe(200);
    const doc = (await db.collection('assessments').doc(ok.body.assessmentId).get()).data()!;
    // Two stored questions, one of them a repeat of a pack question: one is asked and counted.
    expect(doc.customQuestionnaires).toEqual([{ id: mixed.id, name: 'One repeat', questionCount: 1 }]);
    expect(doc.questions.filter((q: any) => String(q.controlKey).startsWith('custom:'))).toHaveLength(1);
    expect(doc.customQuestionnairesVersion).toBe(saved.stored.version);

    // A questionnaire whose questions are all in another chosen one adds nothing and is refused.
    const twice = await save(
      OTHER_ADMIN,
      [
        { id: mixed.id, name: 'One repeat', questions: [{ text: 'Do you screen new staff before they start?' }] },
        { name: 'Same again', questions: [{ text: 'Do you screen new staff before they start?' }] },
      ],
      saved.stored.version,
    );
    expect(twice.outcome).toBe('changed');
    if (twice.outcome !== 'changed') return;
    const both = await send({ customQuestionnaireIds: twice.stored.questionnaires.map((q) => q.id) });
    expect(both.statusCode).toBe(409);
    expect(both.body.error).toContain('Every question of "Same again" is already asked');

    // The same request sent again after the list changed gets the assessment it already made.
    const requestId = `cq-replay-${Date.now()}`;
    const body = { requestId, customQuestionnaireIds: [mixed.id], customQuestionnairesVersion: twice.stored.version };
    const first = await send(body);
    expect(first.statusCode).toBe(200);
    expect((await save(OTHER_ADMIN, [{ name: 'Something else', questions: [{ text: 'Do you have cyber insurance?' }] }], twice.stored.version)).outcome).toBe('changed');
    const again = await send(body);
    expect(again.statusCode).toBe(200);
    expect(again.body.assessmentId).toBe(first.body.assessmentId);
  });

  it('plan: Free, Starter and an unpaid Professional workspace can neither save nor send; a paid one can again', async () => {
    const org = db.collection('organizations').doc(FREE_ORG);
    const list = [{ name: 'Cloud providers', questions: [{ text: 'Do you tell us before you move our data?' }] }];
    const refused = async () => {
      expect((await store().plan(FREE_ORG)).allowed).toBe(false);
      const saved = await save(FREE_ADMIN, list, 0);
      expect(saved).toMatchObject({ outcome: 'plan_required', decision: { allowed: false, requiredPlanId: 'professional' } });
      const r = await create(FREE_ADMIN, { vendorId: FREE_VENDOR, frameworks: ['soc2'], customQuestionnaireIds: ['cq_000000000000'] });
      expect(r.statusCode).toBe(403);
      expect(r.body).toMatchObject({ code: 'plan_feature_required', feature: 'customQuestionnaires', requiredPlan: 'professional' });
    };
    await refused();
    await org.set({ planId: 'starter', subscriptionStatus: 'active' }, { merge: true });
    await refused();
    await org.set({ planId: 'professional', subscriptionStatus: 'incomplete' }, { merge: true });
    await refused();
    expect((await customQuestionnairesRef(db, FREE_ORG).get()).exists).toBe(false);
    expect(await journal(FREE_ORG, CUSTOM_QUESTIONNAIRES_EVENT)).toHaveLength(0);
    expect((await db.collection('assessments').where('organizationId', '==', FREE_ORG).get()).size).toBe(0);
    // Sending packs alone is never held back by this check.
    expect((await create(FREE_ADMIN, { vendorId: FREE_VENDOR, frameworks: ['soc2'] })).statusCode).toBe(200);

    await org.set({ subscriptionStatus: 'active' }, { merge: true });
    expect((await store().plan(FREE_ORG)).allowed).toBe(true);
    const saved = await save(FREE_ADMIN, list, 0);
    expect(saved.outcome).toBe('changed');
    if (saved.outcome !== 'changed') return;
    const sent = await create(FREE_ADMIN, {
      vendorId: FREE_VENDOR,
      frameworks: ['custom'],
      customQuestionnaireIds: [saved.stored.questionnaires[0].id],
    });
    expect(sent.statusCode).toBe(200);

    // The plan ends: the stored list stays, but it can no longer be changed or sent.
    await org.set({ subscriptionStatus: 'canceled' }, { merge: true });
    expect((await save(FREE_ADMIN, [], 1)).outcome).toBe('plan_required');
    const after = await create(FREE_ADMIN, {
      vendorId: FREE_VENDOR,
      frameworks: ['soc2'],
      customQuestionnaireIds: [saved.stored.questionnaires[0].id],
    });
    expect(after.statusCode).toBe(403);
    expect((await customQuestionnairesRef(db, FREE_ORG).get()).data()?.version).toBe(1);
  });
});
