// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore';
import { firestoreWorkspaceLoaders, resolveCallerWorkspace } from '../../server/lib/partner/callerWorkspace';
import { executeAssessmentTransaction, handleOrgDecision, type EvidenceDeps } from '../../server/lib/evidenceAccess';
import { MATERIAL_AUDIT_COLLECTION } from '../../server/lib/audit/materialIntent';
import {
  approvalPath,
  liveReviewWorkflowDecisionDeps,
  liveReviewWorkflowStore,
  reviewWorkflowPath,
} from '../../server/lib/reviewWorkflow';
import type { ReviewWorkflow } from '../lib/reviewWorkflow/workflow';

const host = process.env.FIRESTORE_EMULATOR_HOST;
// Hard guard against any live Firebase/GCP access from this suite.
if (host && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) throw new Error('Local emulator required');

describe.skipIf(!host)('#530 review workflow on the decision route (local emulator only)', () => {
  let app: App;
  let db: Firestore;
  let n = 0;
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  beforeAll(() => {
    app = initializeApp({ projectId: 'demo-guardentra-firestore-rules' }, 'review-workflow-tests');
    db = getFirestore(app);
  });
  afterAll(async () => { await db.terminate(); await deleteApp(app); });

  async function seed(workflow: Partial<ReviewWorkflow> | null, vendorCriticality = 'Low') {
    const id = `${run}-${n++}`;
    const org = `wf-${id}`;
    const assessmentId = `asm-${id}`;
    const vendorId = `v-${id}`;
    const people = { ann: `ann-${id}`, bob: `bob-${id}`, mia: `mia-${id}` };
    await db.doc(`organizations/${org}`).set({ name: 'Synthetic Org', planId: 'enterprise', subscriptionStatus: 'active' });
    await db.doc(`users/${people.ann}`).set({ organizationId: org, role: 'admin' });
    await db.doc(`users/${people.bob}`).set({ organizationId: org, role: 'admin' });
    await db.doc(`users/${people.mia}`).set({ organizationId: org, role: 'member' });
    await db.doc(`vendors/${vendorId}`).set({ organizationId: org, name: 'Vendor Co', status: 'Active', criticality: vendorCriticality });
    await db.doc(`assessments/${assessmentId}`).set({
      organizationId: org, vendorId, status: 'Under Review', progressPct: 100, progress: 100, portalOpen: false,
      questions: [{ id: 'q1', category: 'Access', question: 'MFA?', required: true }], answers: { q1: 'Yes' },
      submittedSnapshot: { submittedAt: '2026-12-01T00:00:00.000Z' },
    });
    if (workflow) {
      await db.doc(reviewWorkflowPath(org)).set({
        version: 1, workflow: { decider: 'any_reviewer', secondApproval: 'off', reviewDays: 0, ...workflow },
      });
    }
    return { org, assessmentId, vendorId, people };
  }
  type Seeded = Awaited<ReturnType<typeof seed>>;

  async function decide(s: Seeded, who: keyof Seeded['people'], body: Record<string, unknown> = {}, opts: { on?: boolean; partner?: boolean } = {}) {
    const uid = s.people[who];
    const res = { statusCode: 200, body: null as any, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; } };
    const live = liveReviewWorkflowDecisionDeps(() => db);
    const deps = {
      verifyIdToken: async () => ({ uid, name: who }),
      getUser: async () => (await db.doc(`users/${uid}`).get()).data() ?? null,
      resolveWorkspace: (args: any) => resolveCallerWorkspace({ ...args, ...firestoreWorkspaceLoaders(db) }),
      runAssessmentTransaction: (id: string, ...rest: any[]) => (executeAssessmentTransaction as any)(db, id, ...rest),
      reviewWorkflow: { ...live, enabled: () => opts.on !== false },
    } as unknown as EvidenceDeps;
    await handleOrgDecision(
      { headers: { authorization: 'Bearer t', ...(opts.partner ? { 'x-guardentra-workspace': s.org } : {}) }, query: {}, body: { assessmentId: s.assessmentId, outcome: 'approved', residualRiskLevel: 'Low', decisionNotes: 'Looks fine', ...body } } as never,
      res as never,
      deps,
    );
    return res;
  }
  const read = async (path: string) => (await db.doc(path).get()).data();
  const entries = async (s: Seeded) =>
    (await db.collection(MATERIAL_AUDIT_COLLECTION).where('envelope.tenantId', '==', s.org).get()).docs
      .map((d) => d.data().envelope)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const outcomeOf = async (s: Seeded) => (await read(`assessments/${s.assessmentId}`))?.decisionOutcome;

  it('switched off: the strictest stored workflow changes nothing', async () => {
    const s = await seed({ decider: 'admins_only', secondApproval: 'always' }, 'Critical');
    const res = await decide(s, 'mia', { residualRiskLevel: 'Critical' }, { on: false });
    expect(res.statusCode).toBe(200);
    expect(res.body.pending).toBeUndefined();
    expect(await outcomeOf(s)).toBe('approved');
    expect(await read(approvalPath(s.assessmentId))).toBeUndefined();
    const journal = await entries(s);
    expect(journal.map((e) => e.eventType)).toEqual(['decision.finalized']);
    expect(journal[0].payload.secondApproval).toBeUndefined();
  });

  it('a workspace whose plan does not include custom workflows decides as before, whatever is stored', async () => {
    for (const plan of [{ planId: 'business', subscriptionStatus: 'active' }, { planId: 'enterprise', subscriptionStatus: 'canceled' }, { planId: FieldValue.delete(), subscriptionStatus: FieldValue.delete() }]) {
      const s = await seed({ decider: 'admins_only', secondApproval: 'always' }, 'Critical');
      await db.doc(`organizations/${s.org}`).update(plan);
      const res = await decide(s, 'mia', { residualRiskLevel: 'Critical' });
      expect(res.statusCode).toBe(200);
      expect(res.body.pending).toBeUndefined();
      expect(await outcomeOf(s)).toBe('approved');
      expect(await read(approvalPath(s.assessmentId))).toBeUndefined();
      const journal = await entries(s);
      expect(journal.map((e) => e.eventType)).toEqual(['decision.finalized']);
      expect(journal[0].payload.secondApproval).toBeUndefined();
      // Saving new rules is refused with the plan's name; nothing is written.
      const saved = await liveReviewWorkflowStore(() => db).save({ actorUid: s.people.ann, actorName: 'Ann', workflow: { decider: 'any_reviewer', secondApproval: 'off', reviewDays: 3 }, expectedVersion: 1, at: new Date().toISOString() });
      expect(saved).toMatchObject({ outcome: 'plan_required', decision: { allowed: false, requiredPlanId: 'enterprise' } });
      expect((await read(reviewWorkflowPath(s.org)))?.version).toBe(1);
    }
  });

  it('a first approval given while on the plan is not confirmed after the plan ends: the next person decides alone and the journal says what was closed', async () => {
    const s = await seed({ secondApproval: 'always' });
    expect((await decide(s, 'mia')).statusCode).toBe(202);
    await db.doc(`organizations/${s.org}`).update({ subscriptionStatus: 'canceled' });
    const res = await decide(s, 'ann');
    expect(res.statusCode).toBe(200);
    expect((await read(approvalPath(s.assessmentId)))?.status).toBe('closed');
    const last = (await entries(s)).at(-1)?.payload;
    expect(last.secondApproval).toBeUndefined();
    expect(last.closedWaitingApproval).toMatchObject({ requestedBy: s.people.mia });
  });

  it('switched on without a saved workflow: decisions are recorded as before', async () => {
    const s = await seed(null, 'Critical');
    const res = await decide(s, 'mia', { residualRiskLevel: 'Critical' });
    expect(res.statusCode).toBe(200);
    expect(await outcomeOf(s)).toBe('approved');
    expect((await entries(s)).map((e) => e.eventType)).toEqual(['decision.finalized']);
  });

  it('administrators only: a member is refused and nothing is written; sending back still works', async () => {
    const s = await seed({ decider: 'admins_only' });
    for (const outcome of ['approved', 'rejected']) {
      const res = await decide(s, 'mia', { outcome });
      expect(res.statusCode).toBe(403);
      expect(res.body.error).toContain('only an administrator');
    }
    expect(await outcomeOf(s)).toBeUndefined();
    expect(await entries(s)).toHaveLength(0);
    const back = await decide(s, 'mia', { outcome: 'remediate', remediationOwner: 'Vendor', remediationDueAt: '2027-03-01', decisionNotes: 'Fix MFA' });
    expect(back.statusCode).toBe(200);
    expect(await outcomeOf(s)).toBe('remediate');
  });

  it('administrators only: an administrator decides', async () => {
    const s = await seed({ decider: 'admins_only' });
    expect((await decide(s, 'ann')).statusCode).toBe(200);
    expect(await outcomeOf(s)).toBe('approved');
  });

  it('a role taken away is read in the decision itself', async () => {
    const s = await seed({ decider: 'admins_only' });
    await db.doc(`users/${s.people.ann}`).update({ role: 'member' });
    expect((await decide(s, 'ann')).statusCode).toBe(403);
    expect(await outcomeOf(s)).toBeUndefined();
  });

  it('second approval: the first approval is kept, not recorded; another person confirms it', async () => {
    const s = await seed({ secondApproval: 'always' });
    const first = await decide(s, 'mia');
    expect(first.statusCode).toBe(202);
    expect(first.body).toMatchObject({ ok: true, pending: true, approval: { status: 'pending', mine: true, outcome: 'approved', residualRiskLevel: 'Low', decisionNotes: 'Looks fine' } });
    expect(first.body.patch).toBeUndefined();
    // Nothing of a decision exists yet.
    expect(await outcomeOf(s)).toBeUndefined();
    expect((await read(`assessments/${s.assessmentId}`))?.status).toBe('Under Review');
    expect((await read(`vendors/${s.vendorId}`))?.residualRiskLevel).toBeUndefined();
    expect(await read(`assessment_reviews/${s.assessmentId}`)).toBeUndefined();
    expect((await entries(s)).map((e) => e.eventType)).toEqual(['decision.approval_requested']);

    const second = await decide(s, 'ann');
    expect(second.statusCode).toBe(200);
    expect(second.body.patch.decisionOutcome).toBe('approved');
    expect(await outcomeOf(s)).toBe('approved');
    expect((await read(`vendors/${s.vendorId}`))?.residualRiskLevel).toBe('Low');
    const approval = await read(approvalPath(s.assessmentId));
    expect(approval).toMatchObject({ status: 'confirmed', requestedBy: s.people.mia, confirmedBy: s.people.ann });
    const journal = await entries(s);
    expect(journal.map((e) => e.eventType)).toEqual(['decision.approval_requested', 'decision.finalized']);
    expect(journal[1]).toMatchObject({ actorId: s.people.ann, payload: { secondApproval: true, firstApprovedBy: s.people.mia, workflowVersion: 1, notesDifferFromFirstApproval: false } });
    // The journal carries no notes.
    expect(JSON.stringify(journal)).not.toContain('Looks fine');
  });

  it('the same person cannot confirm their own approval, and a retry adds no entry', async () => {
    const s = await seed({ secondApproval: 'always' });
    await decide(s, 'ann');
    const again = await decide(s, 'ann');
    expect(again.statusCode).toBe(202);
    expect(await outcomeOf(s)).toBeUndefined();
    expect(await entries(s)).toHaveLength(1);
    // Changing their own request replaces it and is journalled.
    const changed = await decide(s, 'ann', { decisionNotes: 'Second thoughts' });
    expect(changed.body.approval.decisionNotes).toBe('Second thoughts');
    expect(await entries(s)).toHaveLength(2);
    expect(await outcomeOf(s)).toBeUndefined();
  });

  it('a different decision by the second person replaces the first approval instead of confirming it', async () => {
    const s = await seed({ secondApproval: 'always' });
    await decide(s, 'ann');
    const other = await decide(s, 'bob', { residualRiskLevel: 'Medium' });
    expect(other.statusCode).toBe(202);
    expect(await outcomeOf(s)).toBeUndefined();
    expect(await read(approvalPath(s.assessmentId))).toMatchObject({ status: 'pending', requestedBy: s.people.bob, residualRiskLevel: 'Medium' });
    expect((await entries(s)).at(-1)?.payload.replacesEarlierRequest).toBe(true);
    // Now the first person can confirm the second person's version.
    expect((await decide(s, 'ann', { residualRiskLevel: 'Medium' })).statusCode).toBe(200);
    expect(await outcomeOf(s)).toBe('approved');
  });

  it('high-risk only: a low-risk vendor is approved by one person; high criticality or high residual risk needs two', async () => {
    const low = await seed({ secondApproval: 'high_risk' }, 'Low');
    expect((await decide(low, 'mia')).statusCode).toBe(200);
    const critical = await seed({ secondApproval: 'high_risk' }, 'Critical');
    expect((await decide(critical, 'mia')).statusCode).toBe(202);
    const residual = await seed({ secondApproval: 'high_risk' }, 'Low');
    expect((await decide(residual, 'mia', { residualRiskLevel: 'High' })).statusCode).toBe(202);
    expect(await outcomeOf(residual)).toBeUndefined();
  });

  it('rejecting needs no second person and closes a waiting approval', async () => {
    const s = await seed({ secondApproval: 'always' });
    await decide(s, 'mia');
    const res = await decide(s, 'ann', { outcome: 'rejected' });
    expect(res.statusCode).toBe(200);
    expect(await outcomeOf(s)).toBe('rejected');
    expect((await read(approvalPath(s.assessmentId)))?.status).toBe('closed');
    const last = (await entries(s)).at(-1)?.payload;
    expect(last.secondApproval).toBeUndefined();
    // The journal keeps what had been asked for.
    expect(last.closedWaitingApproval).toMatchObject({ requestedBy: s.people.mia, outcome: 'approved', residualRiskLevel: 'Low' });
  });

  it('a first approval from before the vendor submitted again does not count', async () => {
    const s = await seed({ secondApproval: 'always' });
    await decide(s, 'mia');
    await db.doc(`assessments/${s.assessmentId}`).update({ submittedSnapshot: { submittedAt: '2026-12-20T00:00:00.000Z' } });
    const res = await decide(s, 'ann');
    expect(res.statusCode).toBe(202);
    expect(await outcomeOf(s)).toBeUndefined();
    expect(await read(approvalPath(s.assessmentId))).toMatchObject({ status: 'pending', requestedBy: s.people.ann });
  });

  it('a first approval stops counting when the rules change or its giver may no longer decide', async () => {
    // The rules were changed after the first approval.
    const changed = await seed({ secondApproval: 'always' });
    await decide(changed, 'mia');
    await db.doc(reviewWorkflowPath(changed.org)).set({ version: 2, workflow: { decider: 'admins_only', secondApproval: 'always', reviewDays: 0 } });
    expect((await decide(changed, 'ann')).statusCode).toBe(202);
    expect(await outcomeOf(changed)).toBeUndefined();
    expect(await read(approvalPath(changed.assessmentId))).toMatchObject({ status: 'pending', requestedBy: changed.people.ann, workflowVersion: 2 });

    // The first approver left the workspace.
    const left = await seed({ secondApproval: 'always' });
    await decide(left, 'mia');
    await db.doc(`users/${left.people.mia}`).delete();
    expect((await decide(left, 'ann')).statusCode).toBe(202);
    expect(await outcomeOf(left)).toBeUndefined();

    // Only administrators decide and the first approver was made a member.
    const demoted = await seed({ decider: 'admins_only', secondApproval: 'always' });
    await decide(demoted, 'ann');
    await db.doc(`users/${demoted.people.ann}`).update({ role: 'member' });
    expect((await decide(demoted, 'bob')).statusCode).toBe(202);
    expect(await outcomeOf(demoted)).toBeUndefined();
  });

  it('while the vendor can still change the answers, an approval that needs two people is refused and nothing is kept', async () => {
    const s = await seed({ secondApproval: 'always' });
    await db.doc(`assessments/${s.assessmentId}`).update({ status: 'In Progress', portalOpen: true, progressPct: 60, progress: 60 });
    const res = await decide(s, 'mia', { outcome: 'conditional', remediationOwner: 'Vendor', remediationDueAt: '2027-03-01' });
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toContain('can still change the answers');
    expect(await read(approvalPath(s.assessmentId))).toBeUndefined();
    expect(await entries(s)).toHaveLength(0);
    // A first approval given earlier is not confirmed either once the questionnaire is open again.
    const reopened = await seed({ secondApproval: 'always' });
    await decide(reopened, 'mia');
    await db.doc(`assessments/${reopened.assessmentId}`).update({ portalOpen: true });
    expect((await decide(reopened, 'ann')).statusCode).toBe(409);
    expect(await outcomeOf(reopened)).toBeUndefined();
    // Rejecting stays possible.
    expect((await decide(s, 'mia', { outcome: 'rejected' })).statusCode).toBe(200);
  });

  it('approving with conditions: the second person confirms the same owner and date; other notes are flagged in the journal', async () => {
    const s = await seed({ secondApproval: 'always' });
    const plan = { outcome: 'conditional', remediationOwner: 'Vendor CTO', remediationDueAt: '2027-03-01', decisionNotes: 'Turn MFA on' };
    expect((await decide(s, 'mia', plan)).statusCode).toBe(202);
    // Another owner or date is a different decision: it replaces the first approval.
    expect((await decide(s, 'ann', { ...plan, remediationOwner: 'Someone else' })).statusCode).toBe(202);
    expect(await outcomeOf(s)).toBeUndefined();
    expect((await decide(s, 'bob', { ...plan, remediationOwner: 'Someone else', decisionNotes: 'Turn MFA on, also for contractors' })).statusCode).toBe(200);
    expect(await outcomeOf(s)).toBe('conditional');
    expect((await entries(s)).at(-1)?.payload).toMatchObject({ secondApproval: true, firstApprovedBy: s.people.ann, notesDifferFromFirstApproval: true });
  });

  it('high-risk only: lowering the risk after asking for a second person still needs that second person', async () => {
    const s = await seed({ secondApproval: 'high_risk' }, 'Low');
    expect((await decide(s, 'mia', { residualRiskLevel: 'High' })).statusCode).toBe(202);
    expect((await decide(s, 'mia', { residualRiskLevel: 'Medium' })).statusCode).toBe(202);
    expect(await outcomeOf(s)).toBeUndefined();
    expect((await decide(s, 'ann', { residualRiskLevel: 'Medium' })).statusCode).toBe(200);
    expect((await entries(s)).at(-1)?.payload).toMatchObject({ secondApproval: true, residualRiskLevel: 'Medium' });
  });

  it('an older record without the portal flag can be approved once it was submitted', async () => {
    const s = await seed({ secondApproval: 'always' });
    await db.doc(`assessments/${s.assessmentId}`).update({ portalOpen: FieldValue.delete() });
    expect((await decide(s, 'mia')).statusCode).toBe(202);
    expect((await decide(s, 'ann')).statusCode).toBe(200);
  });

  describe('partner staff acting in the client workspace', () => {
    async function seedPartner(workflow: Partial<ReviewWorkflow>) {
      const s = await seed(workflow);
      const partner = `p-${s.org}`;
      const staff = { pat: `pat-${s.org}`, pru: `pru-${s.org}` };
      for (const uid of Object.values(staff)) {
        await db.doc(`users/${uid}`).set({ organizationId: partner, role: 'admin' });
        await db.doc(`org_memberships/${uid}_${s.org}`).set({ uid, organizationId: s.org, partnerOrgId: partner, role: 'member', status: 'active' });
      }
      await db.doc(`partner_links/${partner}_${s.org}`).set({ partnerOrgId: partner, clientOrgId: s.org, status: 'active' });
      return { ...s, people: { ...s.people, ...staff } } as Seeded & { people: Seeded['people'] & typeof staff };
    }
    let before: string | undefined;
    beforeAll(() => { before = process.env.PARTNER_WORKSPACES_ENABLED; process.env.PARTNER_WORKSPACES_ENABLED = 'true'; });
    afterAll(() => { if (before === undefined) delete process.env.PARTNER_WORKSPACES_ENABLED; else process.env.PARTNER_WORKSPACES_ENABLED = before; });

    it('partner staff give one approval and a person of the workspace the other, in either order', async () => {
      const a = await seedPartner({ secondApproval: 'always' });
      expect((await decide(a, 'pat' as never, {}, { partner: true })).statusCode).toBe(202);
      expect(await read(approvalPath(a.assessmentId))).toMatchObject({ status: 'pending', requestedViaPartnerOrgId: `p-${a.org}` });
      expect((await decide(a, 'mia')).statusCode).toBe(200);
      expect(await outcomeOf(a)).toBe('approved');
      const b = await seedPartner({ secondApproval: 'always' });
      expect((await decide(b, 'mia')).statusCode).toBe(202);
      expect((await decide(b, 'pat' as never, {}, { partner: true })).statusCode).toBe(200);
      expect((await entries(b)).at(-1)?.payload).toMatchObject({ secondApproval: true, partnerOrgId: `p-${b.org}` });
    });

    it('two people of the partner firm cannot give both approvals', async () => {
      const s = await seedPartner({ secondApproval: 'always' });
      expect((await decide(s, 'pat' as never, {}, { partner: true })).statusCode).toBe(202);
      expect((await decide(s, 'pru' as never, {}, { partner: true })).statusCode).toBe(202);
      expect(await outcomeOf(s)).toBeUndefined();
      expect((await decide(s, 'ann')).statusCode).toBe(200);
    });

    it('a first approval by partner staff stops counting when their assignment ends', async () => {
      const s = await seedPartner({ secondApproval: 'always' });
      await decide(s, 'pat' as never, {}, { partner: true });
      await db.doc(`org_memberships/${s.people.pat}_${s.org}`).update({ status: 'removed' });
      expect((await decide(s, 'mia')).statusCode).toBe(202);
      expect(await outcomeOf(s)).toBeUndefined();
    });

    it('where only administrators decide, partner staff can give neither approval', async () => {
      const s = await seedPartner({ decider: 'admins_only', secondApproval: 'always' });
      expect((await decide(s, 'pat' as never, {}, { partner: true })).statusCode).toBe(403);
      await decide(s, 'ann');
      expect((await decide(s, 'pat' as never, {}, { partner: true })).statusCode).toBe(403);
      expect(await read(approvalPath(s.assessmentId))).toMatchObject({ status: 'pending', requestedBy: s.people.ann });
    });
  });

  it('a first approval is only kept for a decision that could be recorded', async () => {
    const s = await seed({ secondApproval: 'always' });
    await db.doc(`assessments/${s.assessmentId}`).update({ answers: {} });
    const res = await decide(s, 'mia');
    expect(res.statusCode).toBe(409);
    expect(await read(approvalPath(s.assessmentId))).toBeUndefined();
    expect(await entries(s)).toHaveLength(0);
  });

  it('with "administrators only" and a second approval, a member can give neither', async () => {
    const s = await seed({ decider: 'admins_only', secondApproval: 'always' });
    expect((await decide(s, 'mia')).statusCode).toBe(403);
    expect((await decide(s, 'ann')).statusCode).toBe(202);
    expect((await decide(s, 'mia')).statusCode).toBe(403);
    expect((await decide(s, 'bob')).statusCode).toBe(200);
    expect(await outcomeOf(s)).toBe('approved');
  });

  it('two people approving at the same moment end in exactly one recorded decision', async () => {
    const s = await seed({ secondApproval: 'always' });
    const results = await Promise.all([decide(s, 'ann'), decide(s, 'bob')]);
    const codes = results.map((r) => r.statusCode).sort();
    // Either one asked and the other confirmed, or both asked and one request stands.
    expect([[200, 202], [202, 202]]).toContainEqual(codes);
    const journal = await entries(s);
    expect(journal.filter((e) => e.eventType === 'decision.finalized').length).toBe(codes[0] === 200 ? 1 : 0);
  }, 60_000);

  describe('attempts to get round the second approval', () => {
    const finals = async (s: Seeded) => (await entries(s)).filter((e) => e.eventType === 'decision.finalized');

    it('fields a caller adds to the request are not believed', async () => {
      const s = await seed({ secondApproval: 'always' });
      const forged = {
        confirms: true, secondApproval: true, pending: false, requestedBy: s.people.ann, firstApprovedBy: s.people.ann,
        callerUid: s.people.ann, workflowVersion: 99, cycleToken: 'x', organizationId: 'other', role: 'admin',
        workflow: { decider: 'any_reviewer', secondApproval: 'off', reviewDays: 0 },
      };
      const first = await decide(s, 'mia', forged);
      expect(first.statusCode).toBe(202);
      expect(await outcomeOf(s)).toBeUndefined();
      expect(await read(approvalPath(s.assessmentId))).toMatchObject({ status: 'pending', requestedBy: s.people.mia, workflowVersion: 1, organizationId: s.org });
      expect((await decide(s, 'mia', forged)).statusCode).toBe(202);
      expect(await finals(s)).toHaveLength(0);
    });

    it('one person sending the same approval many times at once records nothing', async () => {
      const s = await seed({ secondApproval: 'always' });
      const all = await Promise.all(Array.from({ length: 8 }, () => decide(s, 'mia')));
      expect(all.map((r) => r.statusCode).filter((c) => c === 200)).toEqual([]);
      expect(await outcomeOf(s)).toBeUndefined();
      expect(await finals(s)).toHaveLength(0);
    });

    it('several people sending at once record one decision, and it names two different people', async () => {
      const s = await seed({ secondApproval: 'always' });
      const who = ['mia', 'ann', 'bob', 'mia', 'ann', 'bob'] as const;
      await Promise.all(who.map((w) => decide(s, w)));
      // Whatever the order was, one more approval by each settles it.
      for (const w of ['mia', 'ann'] as const) if (!(await outcomeOf(s))) await decide(s, w);
      expect(await outcomeOf(s)).toBe('approved');
      const done = await finals(s);
      expect(done).toHaveLength(1);
      expect(done[0].payload.secondApproval).toBe(true);
      expect(done[0].payload.firstApprovedBy).toBeTruthy();
      expect(done[0].actorId).toBeTruthy();
      expect(done[0].payload.firstApprovedBy).not.toBe(done[0].actorId);
      // Nothing more is kept or recorded once the decision stands.
      await decide(s, 'bob');
      expect(await finals(s)).toHaveLength(1);
      expect((await read(approvalPath(s.assessmentId)))?.status).toBe('confirmed');
    });

    it('a person of another workspace can neither give nor confirm an approval, with or without naming the workspace', async () => {
      const s = await seed({ secondApproval: 'always' });
      const other = await seed({ secondApproval: 'off' });
      await decide(s, 'mia');
      for (const partner of [false, true]) {
        const res = await decide({ ...s, people: other.people }, 'ann', {}, { partner });
        expect(res.statusCode, `partner header ${partner}`).toBeGreaterThanOrEqual(400);
      }
      expect(await outcomeOf(s)).toBeUndefined();
      expect(await read(approvalPath(s.assessmentId))).toMatchObject({ status: 'pending', requestedBy: s.people.mia });
      expect(await finals(s)).toHaveLength(0);
    });

    it('an outcome spelled another way is refused, not recorded by one person', async () => {
      const s = await seed({ decider: 'admins_only', secondApproval: 'always' });
      for (const outcome of ['Approved', 'APPROVED', ' approved', 'approved ', 'approve', 'accepted', '', null, ['approved'], { a: 1 }]) {
        const res = await decide(s, 'mia', { outcome });
        expect(res.statusCode, JSON.stringify(outcome)).toBeGreaterThanOrEqual(400);
      }
      expect(await outcomeOf(s)).toBeUndefined();
      expect(await read(approvalPath(s.assessmentId))).toBeUndefined();
      expect(await entries(s)).toHaveLength(0);
    });

    it('a rules change racing with the second approval never leaves a one-person decision', async () => {
      for (let i = 0; i < 4; i++) {
        const s = await seed({ secondApproval: 'always' });
        await decide(s, 'mia');
        const store = liveReviewWorkflowStore(() => db);
        const [res] = await Promise.all([
          decide(s, 'ann'),
          store.save({ actorUid: s.people.bob, actorName: 'Bob', workflow: { decider: 'any_reviewer', secondApproval: 'always', reviewDays: 5 }, expectedVersion: 1, at: new Date().toISOString() }),
        ]);
        const done = await finals(s);
        if (res.statusCode === 200) {
          expect(done).toHaveLength(1);
          expect(done[0].payload).toMatchObject({ secondApproval: true, firstApprovedBy: s.people.mia });
        } else {
          expect(res.statusCode).toBe(202);
          expect(done).toHaveLength(0);
          expect(await outcomeOf(s)).toBeUndefined();
        }
      }
    });
  });

  describe('saving the workflow', () => {
    const store = () => liveReviewWorkflowStore(() => db);
    const next: ReviewWorkflow = { decider: 'admins_only', secondApproval: 'always', reviewDays: 5 };
    const save = (actorUid: string, workflow: ReviewWorkflow, expectedVersion: number) =>
      store().save({ actorUid, actorName: 'Ada Admin', workflow, expectedVersion, at: new Date().toISOString() });

    it('an administrator saves a version with a copy and one journal entry; a member cannot', async () => {
      const s = await seed(null);
      expect((await save(s.people.mia, next, 0)).outcome).toBe('not_admin');
      const saved = await save(s.people.ann, next, 0);
      expect(saved).toMatchObject({ outcome: 'changed', stored: { version: 1, workflow: next } });
      expect(await read(`${reviewWorkflowPath(s.org)}/versions/1`)).toMatchObject({ version: 1, workflow: next });
      expect((await save(s.people.ann, next, 1)).outcome).toBe('unchanged');
      expect((await save(s.people.bob, { ...next, reviewDays: 9 }, 0)).outcome).toBe('conflict');
      const journal = (await entries(s)).filter((e) => e.eventType === 'organization.review_workflow_changed');
      expect(journal).toHaveLength(1);
      expect(journal[0].payload).toMatchObject({ version: 1, previousVersion: 0, ...next, previous: { decider: 'any_reviewer', secondApproval: 'off', reviewDays: 0 } });
      expect((await store().read(s.org)).workflow).toEqual(next);
    });

    it('a second approval that nobody could give is refused', async () => {
      const s = await seed(null);
      await db.doc(`users/${s.people.bob}`).update({ role: 'member' });
      // One administrator: "administrators only" with a second approval cannot work.
      expect(await save(s.people.ann, next, 0)).toEqual({ outcome: 'too_few_deciders', have: 1, need: 2 });
      // With any reviewer deciding, three people are enough.
      expect((await save(s.people.ann, { ...next, decider: 'any_reviewer' }, 0)).outcome).toBe('changed');
      // A seat that was never claimed does not count.
      const lone = await seed(null);
      await db.doc(`users/${lone.people.bob}`).delete();
      await db.doc(`users/${lone.people.mia}`).update({ seatCountApplied: false });
      expect((await save(lone.people.ann, { ...next, decider: 'any_reviewer' }, 0)).outcome).toBe('too_few_deciders');
    });

    it('waiting approvals are listed per workspace, oldest first, and settled ones are not', async () => {
      const a = await seed({ secondApproval: 'always' });
      await decide(a, 'mia');
      const listed = await store().pendingApprovals(a.org);
      expect(listed.map((x) => x.assessmentId)).toEqual([a.assessmentId]);
      await decide(a, 'ann');
      expect(await store().pendingApprovals(a.org)).toEqual([]);
      expect(await store().pendingApprovals('wf-nobody')).toEqual([]);
    });

    it('after the rules change, an earlier first approval is no longer offered for confirmation', async () => {
      const s = await seed({ secondApproval: 'always' });
      await decide(s, 'mia');
      const { approvalStillCounts } = await import('../../server/lib/reviewWorkflow');
      const [waiting] = await store().pendingApprovals(s.org);
      expect(await approvalStillCounts(store().readDoc, waiting, await store().read(s.org))).toBe(true);
      expect((await save(s.people.ann, { decider: 'any_reviewer', secondApproval: 'always', reviewDays: 3 }, 1)).outcome).toBe('changed');
      expect(await approvalStillCounts(store().readDoc, waiting, await store().read(s.org))).toBe(false);
    });
  });
});
