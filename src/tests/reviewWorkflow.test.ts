// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  ADMINS_ONLY_MESSAGE,
  DEFAULT_REVIEW_WORKFLOW,
  MAX_REVIEW_DAYS,
  WorkflowInputError,
  answersAreLocked,
  decidersNeeded,
  describeWorkflow,
  gateDecision,
  parseWorkflowInput,
  reviewCycleToken,
  reviewDeadline,
  workflowOf,
  type ReviewWorkflow,
  type StandingApproval,
} from '../lib/reviewWorkflow/workflow';
import {
  approvalView,
  workflowPlanDecision,
  gateOrgDecision,
  handleApprovalRead,
  handleReviewWorkflowRead,
  handleReviewWorkflowSave,
  storedApprovalOf,
  storedWorkflowOf,
  type ReviewWorkflowStore,
  type StoredApproval,
} from '../../server/lib/reviewWorkflow';
import { reviewWorkflowEnabled } from '../../server/lib/reviewWorkflowSwitch';
import { activityAction } from '../lib/activityHistory';

const wf = (patch: Partial<ReviewWorkflow> = {}): ReviewWorkflow => ({ ...DEFAULT_REVIEW_WORKFLOW, ...patch });
const base = { outcome: 'approved', residualRiskLevel: 'Low', callerUid: 'bea', callerIsAdmin: false, cycleToken: 'c1', workflowVersion: 1, answersLocked: true, firstApproverMayDecide: true };
const standing = (patch: Partial<StandingApproval> = {}): StandingApproval => ({
  status: 'pending', cycleToken: 'c1', outcome: 'approved', residualRiskLevel: 'High', requestedBy: 'ann', workflowVersion: 1, remediationOwner: '', remediationDueAt: '', ...patch,
});

describe('#530 review workflow: the switch', () => {
  it('is off unless set to true or 1', () => {
    for (const v of [undefined, '', 'false', '0', 'yes', 'on']) expect(reviewWorkflowEnabled({ REVIEW_WORKFLOW_ENABLED: v })).toBe(false);
    for (const v of ['true', 'TRUE', ' 1 ']) expect(reviewWorkflowEnabled({ REVIEW_WORKFLOW_ENABLED: v })).toBe(true);
  });
});

describe('#530 review workflow: reading and checking the rules', () => {
  it('the default is today\'s behaviour', () => {
    expect(DEFAULT_REVIEW_WORKFLOW).toEqual({ decider: 'any_reviewer', secondApproval: 'off', reviewDays: 0 });
    expect(describeWorkflow(DEFAULT_REVIEW_WORKFLOW)).toEqual([]);
    for (const outcome of ['approved', 'conditional', 'remediate', 'rejected']) {
      expect(gateDecision({ ...base, workflow: wf(), outcome, residualRiskLevel: 'Critical', vendorCriticality: 'Critical' })).toEqual({ kind: 'record', confirms: false });
    }
  });

  it('what is stored is read defensively', () => {
    expect(workflowOf(null)).toEqual(DEFAULT_REVIEW_WORKFLOW);
    expect(workflowOf({ decider: 'everyone', secondApproval: 'sometimes', reviewDays: 1.5 })).toEqual(DEFAULT_REVIEW_WORKFLOW);
    expect(workflowOf({ decider: 'admins_only', secondApproval: 'always', reviewDays: 400 })).toEqual(wf({ decider: 'admins_only', secondApproval: 'always' }));
    expect(storedWorkflowOf({ version: 0, workflow: { decider: 'admins_only' } }).workflow).toEqual(DEFAULT_REVIEW_WORKFLOW);
    expect(storedWorkflowOf({ version: 3, workflow: { decider: 'admins_only' } }).workflow.decider).toBe('admins_only');
  });

  it('a request with an unknown value is refused, never guessed', () => {
    expect(parseWorkflowInput({ decider: 'admins_only', secondApproval: 'high_risk', reviewDays: 5 })).toEqual({ decider: 'admins_only', secondApproval: 'high_risk', reviewDays: 5 });
    const bad = [null, [], 'x', {}, { decider: 'x', secondApproval: 'off', reviewDays: 0 }, { decider: 'any_reviewer', secondApproval: 'x', reviewDays: 0 },
      { decider: 'any_reviewer', secondApproval: 'off', reviewDays: -1 }, { decider: 'any_reviewer', secondApproval: 'off', reviewDays: 2.5 },
      { decider: 'any_reviewer', secondApproval: 'off', reviewDays: '5' }, { decider: 'any_reviewer', secondApproval: 'off', reviewDays: MAX_REVIEW_DAYS + 1 }];
    for (const raw of bad) expect(() => parseWorkflowInput(raw), JSON.stringify(raw)).toThrow(WorkflowInputError);
  });

  it('a second approval needs two people who may decide', () => {
    expect(decidersNeeded(wf())).toBe(1);
    expect(decidersNeeded(wf({ secondApproval: 'high_risk' }))).toBe(2);
    expect(decidersNeeded(wf({ secondApproval: 'always' }))).toBe(2);
  });
});

describe('#530 review workflow: who records the final decision', () => {
  const workflow = wf({ decider: 'admins_only' });
  it('a member cannot approve, approve with conditions or reject', () => {
    for (const outcome of ['approved', 'conditional', 'rejected']) {
      expect(gateDecision({ ...base, workflow, outcome })).toEqual({ kind: 'refused', message: ADMINS_ONLY_MESSAGE });
    }
  });
  it('a member can still send the questionnaire back', () => {
    expect(gateDecision({ ...base, workflow, outcome: 'remediate' })).toEqual({ kind: 'record', confirms: false });
  });
  it('an administrator decides', () => {
    expect(gateDecision({ ...base, workflow, callerIsAdmin: true })).toEqual({ kind: 'record', confirms: false });
  });
  it('a member cannot give the first approval either', () => {
    expect(gateDecision({ ...base, workflow: wf({ decider: 'admins_only', secondApproval: 'always' }) }).kind).toBe('refused');
  });
});

describe('#530 review workflow: second approval', () => {
  const high = wf({ secondApproval: 'high_risk' });
  it('high risk is the vendor\'s criticality or the recorded residual risk, High or Critical', () => {
    expect(gateDecision({ ...base, workflow: high }).kind).toBe('record');
    expect(gateDecision({ ...base, workflow: high, residualRiskLevel: 'Medium', vendorCriticality: 'Medium' }).kind).toBe('record');
    expect(gateDecision({ ...base, workflow: high, residualRiskLevel: 'High' }).kind).toBe('request');
    expect(gateDecision({ ...base, workflow: high, residualRiskLevel: 'Critical' }).kind).toBe('request');
    expect(gateDecision({ ...base, workflow: high, vendorCriticality: 'High' }).kind).toBe('request');
    expect(gateDecision({ ...base, workflow: high, vendorCriticality: 'critical' }).kind).toBe('request');
    expect(gateDecision({ ...base, workflow: high, outcome: 'conditional', vendorCriticality: 'High' }).kind).toBe('request');
  });
  it('"every vendor" asks for it whatever the risk', () => {
    expect(gateDecision({ ...base, workflow: wf({ secondApproval: 'always' }) }).kind).toBe('request');
  });
  it('rejecting or sending back never needs a second person', () => {
    for (const outcome of ['rejected', 'remediate']) {
      expect(gateDecision({ ...base, workflow: wf({ secondApproval: 'always' }), outcome, residualRiskLevel: 'Critical' })).toEqual({ kind: 'record', confirms: false });
    }
  });
  it('another person with the same outcome and risk confirms', () => {
    expect(gateDecision({ ...base, workflow: high, residualRiskLevel: 'High', standing: standing() })).toEqual({ kind: 'record', confirms: true });
  });
  it('the same person cannot confirm their own approval', () => {
    expect(gateDecision({ ...base, workflow: high, residualRiskLevel: 'High', callerUid: 'ann', standing: standing() })).toEqual({ kind: 'request' });
  });
  it('a different outcome, a different risk, an earlier round or a settled approval is a new first approval', () => {
    const ask = (s: StandingApproval, patch = {}) => gateDecision({ ...base, workflow: wf({ secondApproval: 'always' }), residualRiskLevel: 'High', standing: s, ...patch }).kind;
    expect(ask(standing({ outcome: 'conditional' }))).toBe('request');
    expect(ask(standing({ residualRiskLevel: 'Critical' }))).toBe('request');
    expect(ask(standing({ cycleToken: 'c0' }))).toBe('request');
    expect(ask(standing({ status: 'confirmed' }))).toBe('request');
    expect(ask(standing({ status: 'closed' }))).toBe('request');
    expect(ask(standing({ requestedBy: '' }))).toBe('request');
    expect(ask(standing())).toBe('record');
  });
  it('a first approval under an earlier version of the rules, or by someone who may no longer decide, does not count', () => {
    const ask = (patch = {}) => gateDecision({ ...base, workflow: wf({ secondApproval: 'always' }), residualRiskLevel: 'High', standing: standing(), ...patch }).kind;
    expect(ask()).toBe('record');
    expect(ask({ workflowVersion: 2 })).toBe('request');
    expect(ask({ firstApproverMayDecide: false })).toBe('request');
    expect(ask({ firstApproverMayDecide: undefined })).toBe('request');
  });
  it('approving with conditions is confirmed only with the same remediation owner and date', () => {
    const plan = { remediationOwner: 'Vendor CTO', remediationDueAt: '2027-03-01T12:00:00.000Z' };
    const ask = (patch = {}) => gateDecision({ ...base, workflow: wf({ secondApproval: 'always' }), outcome: 'conditional', residualRiskLevel: 'High', ...plan, standing: standing({ outcome: 'conditional', ...plan }), ...patch }).kind;
    expect(ask()).toBe('record');
    expect(ask({ remediationOwner: 'Someone else' })).toBe('request');
    expect(ask({ remediationDueAt: '2028-01-01T12:00:00.000Z' })).toBe('request');
  });
  it('while the vendor can still change the answers, an approval that needs two people waits', () => {
    const open = { ...base, answersLocked: false, residualRiskLevel: 'High' };
    expect(gateDecision({ ...open, workflow: wf({ secondApproval: 'always' }) }).kind).toBe('not_yet');
    expect(gateDecision({ ...open, workflow: wf({ secondApproval: 'always' }), standing: standing() }).kind).toBe('not_yet');
    // Nothing else is held back by it.
    expect(gateDecision({ ...open, workflow: wf({ secondApproval: 'always' }), outcome: 'rejected' }).kind).toBe('record');
    expect(gateDecision({ ...open, workflow: wf({ secondApproval: 'always' }), outcome: 'remediate' }).kind).toBe('record');
    expect(gateDecision({ ...open, workflow: wf({ secondApproval: 'high_risk' }), residualRiskLevel: 'Low' }).kind).toBe('record');
    expect(gateDecision({ ...open, workflow: wf() }).kind).toBe('record');
  });
  it('once someone asked for a second person, choosing a lower risk does not make it a one-person decision', () => {
    const high = wf({ secondApproval: 'high_risk' });
    // The same person lowers the risk: a new first approval, not a decision.
    expect(gateDecision({ ...base, workflow: high, residualRiskLevel: 'Medium', callerUid: 'ann', standing: standing() })).toEqual({ kind: 'request' });
    // Another person with the lower risk: also a new first approval.
    expect(gateDecision({ ...base, workflow: high, residualRiskLevel: 'Medium', standing: standing() })).toEqual({ kind: 'request' });
    // A request that no longer counts does not hold anything back.
    expect(gateDecision({ ...base, workflow: high, residualRiskLevel: 'Medium', standing: standing({ cycleToken: 'c0' }) })).toEqual({ kind: 'record', confirms: false });
    expect(gateDecision({ ...base, workflow: high, residualRiskLevel: 'Medium', standing: standing(), firstApproverMayDecide: false })).toEqual({ kind: 'record', confirms: false });
  });
  it('two people of a partner firm cannot give both approvals', () => {
    const always = wf({ secondApproval: 'always' });
    const ask = (callerIsPartner: boolean, viaPartner: boolean) =>
      gateDecision({ ...base, workflow: always, residualRiskLevel: 'High', callerIsPartner, standing: standing({ viaPartner }) }).kind;
    expect(ask(true, true)).toBe('request');
    expect(ask(true, false)).toBe('record');
    expect(ask(false, true)).toBe('record');
  });
  it('answers count as locked when the portal is shut, or on an older record once it was submitted', () => {
    expect(answersAreLocked({ portalOpen: false, status: 'In Progress' })).toBe(true);
    expect(answersAreLocked({ portalOpen: true, status: 'Under Review' })).toBe(false);
    expect(answersAreLocked({ status: 'Under Review' })).toBe(true);
    expect(answersAreLocked({ status: 'Completed' })).toBe(true);
    expect(answersAreLocked({ status: 'In Progress' })).toBe(false);
    expect(answersAreLocked({})).toBe(false);
  });
  it('a new submission starts a new round', () => {
    expect(reviewCycleToken({ createdAt: 'a' })).toBe('a');
    expect(reviewCycleToken({ createdAt: 'a', submittedSnapshot: { submittedAt: 's1' } })).toBe('s1');
    expect(reviewCycleToken({})).toBe('initial');
  });
});

describe('#530 review workflow: review deadline', () => {
  const workflow = wf({ reviewDays: 5 });
  const now = Date.parse('2027-01-10T12:00:00.000Z');
  const submitted = (iso: string, more = {}) => ({ submittedSnapshot: { submittedAt: iso }, ...more });
  it('none without a rule, before a submission, after a final decision, or while the vendor corrects', () => {
    expect(reviewDeadline({ workflow: wf(), assessment: submitted('2027-01-01T00:00:00.000Z'), nowMs: now })).toBeNull();
    expect(reviewDeadline({ workflow, assessment: {}, nowMs: now })).toBeNull();
    for (const decisionOutcome of ['approved', 'conditional', 'rejected']) {
      expect(reviewDeadline({ workflow, assessment: submitted('2027-01-01T00:00:00.000Z', { decisionOutcome }), nowMs: now })).toBeNull();
    }
    expect(reviewDeadline({ workflow, assessment: submitted('2027-01-01T00:00:00.000Z', { decisionOutcome: 'remediate', portalOpen: true }), nowMs: now })).toBeNull();
  });
  it('counts from the latest submission', () => {
    expect(reviewDeadline({ workflow, assessment: submitted('2027-01-08T12:00:00.000Z'), nowMs: now })).toEqual({ dueAt: '2027-01-13T12:00:00.000Z', overdue: false, days: 3 });
    expect(reviewDeadline({ workflow, assessment: submitted('2027-01-02T12:00:00.000Z'), nowMs: now })).toEqual({ dueAt: '2027-01-07T12:00:00.000Z', overdue: true, days: 3 });
    expect(reviewDeadline({ workflow, assessment: { submittedAt: '2027-01-02T12:00:00.000Z' }, nowMs: now })?.overdue).toBe(true);
    // Submitted again after being sent back: the reviewer has the next step again.
    expect(reviewDeadline({ workflow, assessment: submitted('2027-01-02T12:00:00.000Z', { decisionOutcome: 'remediate', portalOpen: false }), nowMs: now })?.overdue).toBe(true);
  });
});

describe('#530 review workflow: applying the rules to one decision request', () => {
  const docs = (extra: Record<string, Record<string, unknown>> = {}) => {
    const all: Record<string, Record<string, unknown>> = {
      'organizations/org': { planId: 'enterprise', subscriptionStatus: 'active' },
      'organizations/org/serverSettings/reviewWorkflow': { version: 2, workflow: { decider: 'admins_only', secondApproval: 'high_risk', reviewDays: 0 } },
      'users/adm': { organizationId: 'org', role: 'admin' },
      'users/mem': { organizationId: 'org', role: 'member' },
      'users/other-admin': { organizationId: 'other', role: 'admin' },
      'vendors/v1': { organizationId: 'org', criticality: 'High' },
      'vendors/v-other': { organizationId: 'other', criticality: 'Critical' },
      ...extra,
    };
    return async (path: string) => all[path] ?? null;
  };
  const ask = (patch: Record<string, unknown> = {}, extra = {}) =>
    gateOrgDecision({
      readDoc: docs(extra), assessmentId: 'a1', assessment: { organizationId: 'org', vendorId: 'v1', createdAt: 'c', portalOpen: false },
      outcome: 'approved', residualRiskLevel: 'Low', callerUid: 'adm', actingAsPartner: false, ...patch,
    } as never);

  it('an administrator approving a high-criticality vendor gives the first approval', async () => {
    const g = await ask();
    expect(g.gate).toEqual({ kind: 'request' });
    expect(g.workflowVersion).toBe(2);
    expect(g.cycleToken).toBe('c');
  });
  it('a member, an administrator of another workspace and partner staff are not administrators here', async () => {
    expect((await ask({ callerUid: 'mem' })).gate.kind).toBe('refused');
    expect((await ask({ callerUid: 'other-admin' })).gate.kind).toBe('refused');
    expect((await ask({ callerUid: 'nobody' })).gate.kind).toBe('refused');
    expect((await ask({ actingAsPartner: true })).gate.kind).toBe('refused');
  });
  it('another workspace\'s vendor record or approval is never used', async () => {
    const lowVendor = { organizationId: 'org', vendorId: 'v-other', createdAt: 'c', portalOpen: false };
    expect((await ask({ assessment: lowVendor })).gate).toEqual({ kind: 'record', confirms: false });
    const foreign = { 'assessment_approvals/a1': { organizationId: 'other', assessmentId: 'a1', status: 'pending', cycleToken: 'c', outcome: 'approved', residualRiskLevel: 'Low', requestedBy: 'x' } };
    const g = await ask({}, foreign);
    expect(g.standing).toBeNull();
    expect(g.gate).toEqual({ kind: 'request' });
  });
  it('a second administrator confirms', async () => {
    const request = { organizationId: 'org', assessmentId: 'a1', status: 'pending', cycleToken: 'c', workflowVersion: 2, outcome: 'approved', residualRiskLevel: 'Low', requestedBy: 'adm2' };
    const pending = { 'assessment_approvals/a1': request, 'users/adm2': { organizationId: 'org', role: 'admin' } };
    expect((await ask({}, pending)).gate).toEqual({ kind: 'record', confirms: true });
    // The first approver was made a member, left, never claimed the seat, or approved under older rules: no confirmation.
    for (const first of [{ organizationId: 'org', role: 'member' }, null, { organizationId: 'other', role: 'admin' }, { organizationId: 'org', role: 'admin', seatCountApplied: false }]) {
      expect((await ask({}, { ...pending, 'users/adm2': first as never })).gate, JSON.stringify(first)).toEqual({ kind: 'request' });
    }
    expect((await ask({}, { ...pending, 'assessment_approvals/a1': { ...request, workflowVersion: 1 } })).gate).toEqual({ kind: 'request' });
    // A first approval by partner staff does not count where only administrators decide, or once they are no longer assigned.
    expect((await ask({}, { ...pending, 'assessment_approvals/a1': { ...request, requestedViaPartnerOrgId: 'partner-org' } })).gate).toEqual({ kind: 'request' });
  });
  it('an approval that needs two people waits until the vendor has submitted', async () => {
    const g = await ask({ assessment: { organizationId: 'org', vendorId: 'v1', createdAt: 'c', portalOpen: true } });
    expect(g.gate.kind).toBe('not_yet');
  });
  it('a workspace not on the plan has no workflow, whatever is stored', async () => {
    for (const org of [null, { planId: 'business', subscriptionStatus: 'active' }, { planId: 'enterprise', subscriptionStatus: 'paused' }]) {
      const g = await ask({ callerUid: 'mem' }, { 'organizations/org': org as never });
      expect(g.gate, JSON.stringify(org)).toEqual({ kind: 'record', confirms: false });
      expect(g.workflowVersion).toBe(0);
    }
  });
  it('a workspace that never saved a workflow has none', async () => {
    const g = await ask({ callerUid: 'mem' }, { 'organizations/org/serverSettings/reviewWorkflow': null as never });
    expect(g.gate).toEqual({ kind: 'record', confirms: false });
    expect(g.workflowVersion).toBe(0);
  });
  it('an assessment without an organization is refused', async () => {
    await expect(ask({ assessment: {} })).rejects.toMatchObject({ status: 500 });
  });
});

describe('#530 review workflow: routes', () => {
  const approval: StoredApproval = {
    organizationId: 'org', assessmentId: 'a1', status: 'pending', cycleToken: 'c', workflowVersion: 4, outcome: 'approved', residualRiskLevel: 'High',
    decisionNotes: 'ok', remediationOwner: '', remediationDueAt: '', requestedBy: 'ann', requestedByName: 'Ann', requestedAt: '2027-01-05T10:00:00.000Z',
    requestedViaPartnerOrgId: '', confirmedBy: '', confirmedByName: '', confirmedAt: '',
  };
  function setup(opts: { enabled?: boolean; user?: Record<string, unknown> | null; token?: Record<string, unknown>; saved?: unknown[]; firstApprover?: Record<string, unknown> | null; approval?: Partial<StoredApproval>; plan?: Record<string, unknown> | null } = {}) {
    const reads: string[] = [];
    const store: ReviewWorkflowStore = {
      async readDoc(path) { reads.push(`doc:${path}`); return path === 'users/ann' ? (opts.firstApprover === undefined ? { organizationId: 'org', role: 'admin' } : opts.firstApprover) : null; },
      async planDecision() { return workflowPlanDecision(opts.plan === undefined ? { planId: 'enterprise', subscriptionStatus: 'active' } : opts.plan); },
      async read(org) { reads.push(`read:${org}`); return storedWorkflowOf({ version: 4, workflow: { decider: 'admins_only', secondApproval: 'always', reviewDays: 7 }, updatedByName: 'Ada' }); },
      async pendingApprovals(org) { reads.push(`pending:${org}`); return [{ ...approval, ...opts.approval }]; },
      async approval(id) { reads.push(`approval:${id}`); return { ...approval, ...opts.approval }; },
      async save(input) { opts.saved?.push(input); return { outcome: 'changed', stored: storedWorkflowOf({ version: input.expectedVersion + 1, workflow: input.workflow }) }; },
    };
    const deps = {
      verifyIdToken: async () => opts.token ?? { uid: 'bea', name: 'Bea' },
      getUser: async () => (opts.user === undefined ? { organizationId: 'org', role: 'member' } : opts.user),
      getAssessment: async (id: string) => (id === 'a1' ? { organizationId: 'org', createdAt: 'c' } : id === 'foreign' ? { organizationId: 'other', createdAt: 'c' } : null),
      resolveWorkspace: async ({ requestedOrganizationId }: { requestedOrganizationId: string }) => {
        if (requestedOrganizationId !== 'client') throw new (await import('../../server/lib/partner/callerWorkspace')).WorkspaceRefusedError('bad_header');
        return { via: 'partner', organizationId: 'client', role: 'member', homeOrganizationId: 'org', partnerOrgId: 'org' };
      },
      store,
      enabled: () => opts.enabled !== false,
    } as never;
    const res = { statusCode: 200, body: null as any, headers: {} as Record<string, string>, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; }, setHeader(k: string, v: string) { this.headers[k] = v; } };
    const req = (more: Record<string, unknown> = {}) => ({ headers: { authorization: 'Bearer t' }, query: {}, body: {}, ...more }) as never;
    return { deps, res, req, reads };
  }

  it('off: says so and reads nothing', async () => {
    const t = setup({ enabled: false });
    await handleReviewWorkflowRead(t.req(), t.res as never, t.deps);
    expect(t.res.body).toMatchObject({ available: false, canEdit: false, version: 0, pendingApprovals: [], workflow: DEFAULT_REVIEW_WORKFLOW });
    expect(t.reads).toEqual([]);
    const a = setup({ enabled: false });
    await handleApprovalRead(a.req({ query: { assessmentId: 'a1' } }), a.res as never, a.deps);
    expect(a.res.body).toEqual({ approval: null });
    expect(a.reads).toEqual([]);
    const s = setup({ enabled: false });
    await handleReviewWorkflowSave(s.req({ body: { workflow: DEFAULT_REVIEW_WORKFLOW, expectedVersion: 0 } }), s.res as never, s.deps);
    expect(s.res.statusCode).toBe(409);
  });

  it('a member reads the workflow and the waiting approvals of their own workspace, without anyone\'s id', async () => {
    const t = setup();
    await handleReviewWorkflowRead(t.req(), t.res as never, t.deps);
    expect(t.res.statusCode).toBe(200);
    expect(t.res.headers['Cache-Control']).toBe('no-store');
    expect(t.res.body).toMatchObject({ available: true, canEdit: false, version: 4, workflow: { decider: 'admins_only', secondApproval: 'always', reviewDays: 7 } });
    // The list names the assessment and the people; the notes stay on the review screen.
    expect(t.res.body.pendingApprovals).toEqual([{ ...approvalView(approval, 'bea', { isAdmin: false, isPartner: false, adminsOnly: true }), decisionNotes: '' }]);
    expect(t.res.body.updatedByName).toBe('Ada');
    expect(JSON.stringify(t.res.body)).not.toContain('requestedBy"');
    expect(t.res.body.pendingApprovals[0].mine).toBe(false);
    expect(t.reads.sort()).toEqual(['doc:users/ann', 'pending:org', 'read:org']);
  });

  it('partner staff read the client workspace named in the header, and cannot edit it', async () => {
    const t = setup({ user: { organizationId: 'org', role: 'admin' } });
    await handleReviewWorkflowRead(t.req({ headers: { authorization: 'Bearer t', 'x-guardentra-workspace': 'client' } }), t.res as never, t.deps);
    expect(t.res.body.canEdit).toBe(false);
    expect(t.res.body.updatedByName).toBe('');
    expect(t.reads.sort()).toEqual(['doc:users/ann', 'pending:client', 'read:client']);
    const refused = setup();
    await handleReviewWorkflowRead(refused.req({ headers: { authorization: 'Bearer t', 'x-guardentra-workspace': 'someone-else' } }), refused.res as never, refused.deps);
    expect(refused.res.statusCode).toBe(403);
    expect(refused.reads).toEqual([]);
  });

  it('a vendor portal session, a person without a workspace and an unclaimed seat get nothing', async () => {
    const portal = setup({ token: { uid: 'p', portalAssessmentId: 'a1' } });
    await handleReviewWorkflowRead(portal.req(), portal.res as never, portal.deps);
    expect(portal.res.statusCode).toBe(404);
    const none = setup({ user: null });
    await handleReviewWorkflowRead(none.req(), none.res as never, none.deps);
    expect(none.res.statusCode).toBe(403);
    const unclaimed = setup({ user: { organizationId: 'org', role: 'admin', seatCountApplied: false } });
    await handleReviewWorkflowRead(unclaimed.req(), unclaimed.res as never, unclaimed.deps);
    expect(unclaimed.res.statusCode).toBe(403);
  });

  it('the approval of one assessment is shown only to people who may review it, for the current round', async () => {
    const ok = setup();
    await handleApprovalRead(ok.req({ query: { assessmentId: 'a1' } }), ok.res as never, ok.deps);
    expect(ok.res.body).toEqual({ approval: approvalView(approval, 'bea', { isAdmin: false, isPartner: false, adminsOnly: true }) });
    const foreign = setup();
    await handleApprovalRead(foreign.req({ query: { assessmentId: 'foreign' } }), foreign.res as never, foreign.deps);
    expect(foreign.res.statusCode).toBe(403);
    expect(foreign.reads).toEqual([]);
    const missing = setup();
    await handleApprovalRead(missing.req({ query: { assessmentId: 'nope' } }), missing.res as never, missing.deps);
    expect(missing.res.statusCode).toBe(404);
    const bad = setup();
    await handleApprovalRead(bad.req({ query: { assessmentId: 'a/b' } }), bad.res as never, bad.deps);
    expect(bad.res.statusCode).toBe(400);
  });

  it('a first approval that no longer counts is not shown as waiting, in the list or on the review screen', async () => {
    for (const stale of [{ approval: { workflowVersion: 3 } }, { firstApprover: null }, { firstApprover: { organizationId: 'org', role: 'member' } }]) {
      const list = setup(stale);
      await handleReviewWorkflowRead(list.req(), list.res as never, list.deps);
      expect(list.res.body.pendingApprovals, JSON.stringify(stale)).toEqual([]);
      const one = setup(stale);
      await handleApprovalRead(one.req({ query: { assessmentId: 'a1' } }), one.res as never, one.deps);
      expect(one.res.body, JSON.stringify(stale)).toEqual({ approval: null });
    }
    // A confirmed approval stays shown whatever happened to the rules since.
    const done = setup({ approval: { status: 'confirmed', workflowVersion: 1, confirmedByName: 'Bob' } });
    await handleApprovalRead(done.req({ query: { assessmentId: 'a1' } }), done.res as never, done.deps);
    expect(done.res.body.approval).toMatchObject({ status: 'confirmed', confirmedByName: 'Bob' });
  });

  it('partner staff are not shown a name that is an email address', async () => {
    const t = setup({ user: { organizationId: 'org', role: 'admin' }, approval: { organizationId: 'client', requestedByName: 'ann@client.example' }, firstApprover: { organizationId: 'client', role: 'admin' } });
    await handleReviewWorkflowRead(t.req({ headers: { authorization: 'Bearer t', 'x-guardentra-workspace': 'client' } }), t.res as never, t.deps);
    expect(t.res.body.pendingApprovals).toHaveLength(1);
    expect(t.res.body.pendingApprovals[0].requestedByName).toBe('');
    const home = setup({ approval: { requestedByName: 'ann@client.example' } });
    await handleReviewWorkflowRead(home.req(), home.res as never, home.deps);
    expect(home.res.body.pendingApprovals[0].requestedByName).toBe('ann@client.example');
  });

  it('a workspace whose plan does not include custom workflows gets none of it', async () => {
    for (const plan of [null, {}, { planId: 'business', subscriptionStatus: 'active' }, { planId: 'enterprise', subscriptionStatus: 'canceled' }, { planId: 'enterprise' }]) {
      const label = JSON.stringify(plan);
      expect(workflowPlanDecision(plan).allowed, label).toBe(false);
      const list = setup({ plan });
      await handleReviewWorkflowRead(list.req(), list.res as never, list.deps);
      expect(list.res.body, label).toMatchObject({ available: false, planRequired: true, canEdit: false, version: 0, pendingApprovals: [] });
      expect(list.res.body.workflow, label).toEqual(DEFAULT_REVIEW_WORKFLOW);
      expect(list.reads, label).toEqual([]);
      const one = setup({ plan });
      await handleApprovalRead(one.req({ query: { assessmentId: 'a1' } }), one.res as never, one.deps);
      expect(one.res.body, label).toEqual({ approval: null });
      expect(one.reads, label).toEqual([]);
    }
    expect(workflowPlanDecision({ planId: 'enterprise', subscriptionStatus: 'active' }).allowed).toBe(true);
    expect(workflowPlanDecision({ planId: 'gov', subscriptionStatus: 'trialing' }).allowed).toBe(true);
    // Partner staff in a client workspace are not shown the client's plan.
    const partner = setup({ plan: null });
    await handleReviewWorkflowRead(partner.req({ headers: { authorization: 'Bearer t', 'x-guardentra-workspace': 'client' } }), partner.res as never, partner.deps);
    expect(partner.res.body.available).toBe(false);
    expect(partner.res.body.planRequired).toBeUndefined();
  });

  it('says whether the reader could give the second approval', async () => {
    // The fake workspace lets only administrators decide.
    const member = setup();
    await handleReviewWorkflowRead(member.req(), member.res as never, member.deps);
    expect(member.res.body.pendingApprovals[0]).toMatchObject({ mine: false, canConfirm: false });
    for (const read of [handleReviewWorkflowRead, handleApprovalRead]) {
      const admin = setup({ user: { organizationId: 'org', role: 'admin' } });
      await read(admin.req({ query: { assessmentId: 'a1' } }), admin.res as never, admin.deps);
      expect(admin.res.body.approval ?? admin.res.body.pendingApprovals[0]).toMatchObject({ mine: false, canConfirm: true });
      const own = setup({ user: { organizationId: 'org', role: 'admin' }, token: { uid: 'ann' } });
      await read(own.req({ query: { assessmentId: 'a1' } }), own.res as never, own.deps);
      expect(own.res.body.approval ?? own.res.body.pendingApprovals[0]).toMatchObject({ mine: true, canConfirm: false });
    }
    const pending = { assessmentId: 'a', status: 'pending', requestedBy: 'ann', requestedViaPartnerOrgId: '' } as StoredApproval;
    expect(approvalView(pending, 'bob', { isAdmin: false, isPartner: false, adminsOnly: true }).canConfirm).toBe(false);
    expect(approvalView(pending, 'bob', { isAdmin: true, isPartner: false, adminsOnly: true }).canConfirm).toBe(true);
    expect(approvalView({ ...pending, requestedViaPartnerOrgId: 'p' }, 'bob', { isAdmin: false, isPartner: true, adminsOnly: false }).canConfirm).toBe(false);
    expect(approvalView({ ...pending, requestedViaPartnerOrgId: 'p' }, 'bob', { isAdmin: false, isPartner: false, adminsOnly: false }).canConfirm).toBe(true);
    expect(approvalView({ ...pending, status: 'confirmed' }, 'bob').canConfirm).toBe(false);
  });

  it('saving on a plan without custom workflows is refused with the plan\'s name', async () => {
    const t = setup();
    (t.deps as any).store.save = async () => ({ outcome: 'plan_required', decision: workflowPlanDecision({ planId: 'business', subscriptionStatus: 'active' }) });
    await handleReviewWorkflowSave(t.req({ body: { workflow: DEFAULT_REVIEW_WORKFLOW, expectedVersion: 0 } }), t.res as never, t.deps);
    expect(t.res.statusCode).toBe(403);
    expect(t.res.body).toEqual({ error: 'Custom workflows is part of the Enterprise plan.', code: 'plan_feature_required', feature: 'customWorkflows', requiredPlan: 'enterprise' });
  });

  it('saving checks the request before the store is asked', async () => {
    const saved: unknown[] = [];
    const bad = setup({ saved });
    await handleReviewWorkflowSave(bad.req({ body: { workflow: { decider: 'x' }, expectedVersion: 0 } }), bad.res as never, bad.deps);
    expect(bad.res.statusCode).toBe(400);
    const noVersion = setup({ saved });
    await handleReviewWorkflowSave(noVersion.req({ body: { workflow: DEFAULT_REVIEW_WORKFLOW } }), noVersion.res as never, noVersion.deps);
    expect(noVersion.res.statusCode).toBe(400);
    expect(saved).toEqual([]);
    const ok = setup({ saved });
    await handleReviewWorkflowSave(ok.req({ body: { workflow: { decider: 'admins_only', secondApproval: 'off', reviewDays: 3, extra: 'ignored' }, expectedVersion: 4 } }), ok.res as never, ok.deps);
    expect(ok.res.body).toMatchObject({ changed: true, workflow: { version: 5, canEdit: true } });
    expect(saved).toHaveLength(1);
    expect((saved[0] as any).workflow).toEqual({ decider: 'admins_only', secondApproval: 'off', reviewDays: 3 });
  });

  it('a stored approval of an unknown shape is no approval', () => {
    expect(storedApprovalOf(null)).toBeNull();
    expect(storedApprovalOf({ status: 'approved', organizationId: 'org', requestedBy: 'x' })).toBeNull();
    expect(storedApprovalOf({ status: 'pending', requestedBy: 'x' })).toBeNull();
    expect(storedApprovalOf({ status: 'pending', organizationId: 'org' })).toBeNull();
  });
});

describe('#530 review workflow: activity history wording', () => {
  const item = (eventType: string, detail = {}) => ({ eventType, detail, objectName: 'Acme' }) as never;
  it('names the first approval and the workflow change', () => {
    expect(activityAction(item('decision.approval_requested', { outcome: 'approved' }))).toContain('gave the first approval and asked for a second');
    expect(activityAction(item('organization.review_workflow_changed'))).toBe('changed the review workflow');
  });
});
