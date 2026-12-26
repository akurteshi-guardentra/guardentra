import { describe, expect, it } from 'vitest';
import { handleOrgDecision, handlePortalSubmit } from '../../server/lib/evidenceAccess';
import { needsRemediationReopen, reopenForRemediation } from '../../server/lib/portalRemediation';
import { summarizeClient } from '../../server/lib/partner/partnerRollup';
import { deriveAttentionItems } from '../lib/dashboardAttention';
import { computeReadiness } from '../lib/auditReadiness/readinessEngine';
import { buildOrgDecisionPatch, buildPortalSubmitPatch, recordedDecisionOutcome } from '../lib/vendor/assessmentLifecycle';
import { deriveStatusFromAssessments } from '../lib/vendor/localAssessmentStore';

// Issue #481: a vendor whose assessment came back with "remediate" corrects the
// answers and submits again. Every record here is what the real submit and
// decision code writes, not a hand-made state.
type Data = Record<string, any>;

const QUESTION = {
  id: 'q1', category: 'Access Control', question: 'MFA?', type: 'yesno', options: ['Yes', 'No'], required: true,
};

function assessment(first: 'submitted' | 'returned') {
  let record: Data = {
    organizationId: 'org1', vendorId: 'v1', vendorName: 'Synthetic Vendor', status: 'In Progress',
    portalOpen: true, questions: [QUESTION], sentAt: '2026-12-01T00:00:00.000Z', dueDate: '2026-12-10',
  };
  record = {
    ...record,
    ...buildPortalSubmitPatch({
      answers: { q1: 'No' }, comments: { q1: 'planned' }, evidenceByQuestion: {},
      attestations: { accuracy: true, authority: true, attestedByName: 'Synthetic Signer' },
    } as any),
  };
  if (first === 'returned') record = { ...record, ...decision('remediate') };
  return record;
}

function decision(outcome: string): Data {
  return buildOrgDecisionPatch({
    outcome, decidedBy: 'reviewer', decisionNotes: 'Turn MFA on', remediationOwner: 'Vendor',
    remediationDueAt: '2027-01-10', residualRiskLevel: 'High',
  } as any) as Data;
}

function world(start: Data) {
  const state = { record: start, auditIds: [] as string[] };
  const deps: any = {
    verifyIdToken: async (token: string) =>
      token === 'org' ? { uid: 'reviewer' } : { uid: 'portal_a1', portalAssessmentId: 'a1' },
    getUser: async () => ({ organizationId: 'org1', role: 'admin' }),
    uploadsEnabled: async () => false,
    getAssessment: async () => state.record,
    runAssessmentTransaction: async (_id: string, update: any, auditIntentFactory: any) => {
      const before = state.record;
      const patch = await update(before);
      state.record = { ...before, ...patch };
      const intent = auditIntentFactory?.(before, patch);
      if (intent?.eventId) state.auditIds.push(intent.eventId);
      return patch;
    },
  };
  const submit = async (answer: string) => {
    const out: { code: number; body: any } = { code: 200, body: null };
    const res: any = {
      status(code: number) { out.code = code; return this; },
      json(body: unknown) { out.body = body; return this; },
    };
    await handlePortalSubmit(
      {
        headers: { authorization: 'Bearer t' },
        body: {
          assessmentId: 'a1', answers: { q1: answer }, comments: {}, evidenceByQuestion: {}, answerProposals: {},
          attestations: { accuracy: true, authority: true, attestedByName: 'Synthetic Signer' },
        },
      } as any, res, deps,
    );
    return out;
  };
  const decide = async (outcome: string) => {
    const out: { code: number; body: any } = { code: 200, body: null };
    const res: any = {
      status(code: number) { out.code = code; return this; },
      json(body: unknown) { out.body = body; return this; },
    };
    await handleOrgDecision(
      {
        headers: { authorization: 'Bearer org' },
        body: {
          assessmentId: 'a1', outcome, decisionNotes: 'Synthetic', remediationOwner: 'Vendor',
          remediationDueAt: '2027-01-10', residualRiskLevel: 'Medium',
        },
      } as any, res, deps,
    );
    return out;
  };
  return { state, submit, decide };
}

describe('the round after a "remediate" decision (#481)', () => {
  it('stores the corrected answers, closes the portal and keeps the returned submission', async () => {
    const w = world(assessment('returned'));
    const returned = w.state.record.submittedSnapshot;
    const out = await w.submit('Yes');
    expect(out.code).toBe(200);
    expect(out.body.deduplicated).toBe(false);
    expect(w.state.record).toMatchObject({ status: 'Under Review', portalOpen: false, answers: { q1: 'Yes' } });
    expect(w.state.record.submittedSnapshot.answers).toEqual({ q1: 'Yes' });
    expect(w.state.record.submittedSnapshot.earlierSubmissions).toEqual([returned]);
    // The vendor's browser does not need the history.
    expect(out.body.patch.submittedSnapshot.answers).toEqual({ q1: 'Yes' });
    expect(out.body.patch.submittedSnapshot).not.toHaveProperty('earlierSubmissions');
  });

  it('counts a second press of Submit once', async () => {
    const w = world(assessment('returned'));
    await w.submit('Yes');
    const after = w.state.record;
    const again = await w.submit('No');
    expect(again.body.deduplicated === true || again.code >= 400).toBe(true);
    expect(w.state.record.answers).toEqual(after.answers);
    expect(w.state.record.submittedSnapshot.earlierSubmissions).toHaveLength(1);
  });

  it('keeps every returned submission over two rounds, each with its own audit entry', async () => {
    const w = world({ ...assessment('returned'), decidedAt: '2026-12-12T00:00:00.000Z' });
    await w.submit('No');
    w.state.record = { ...w.state.record, ...decision('remediate'), decidedAt: '2026-12-14T00:00:00.000Z' };
    await w.submit('Yes');
    // A flat list, oldest first: no submission carries another one inside it.
    expect(w.state.record.submittedSnapshot.earlierSubmissions.map((x: Data) => x.answers.q1)).toEqual(['No', 'No']);
    expect(JSON.stringify(w.state.record).match(/earlierSubmissions/g)).toHaveLength(1);
    expect(w.state.auditIds).toHaveLength(2);
    expect(new Set(w.state.auditIds).size).toBe(2);
  });

  it('gives the corrected submission a different audit entry from the first one', async () => {
    const first = world({ ...assessment('submitted'), status: 'In Progress', portalOpen: true, submittedSnapshot: undefined, completedAt: undefined });
    await first.submit('No');
    const second = world({ ...first.state.record, ...decision('remediate') });
    await second.submit('Yes');
    expect(first.state.auditIds).toHaveLength(1);
    expect(second.state.auditIds).toHaveLength(1);
    expect(second.state.auditIds[0]).not.toBe(first.state.auditIds[0]);
  });
});

describe('deciding while the vendor is correcting', () => {
  const correcting = (answer: string) => ({ ...assessment('returned'), status: 'In Progress', answers: { q1: answer } });

  it.each(['approved', 'conditional'])('refuses %s over edits the vendor has not submitted', async (outcome) => {
    const w = world(correcting('Yes'));
    const before = w.state.record;
    const out = await w.decide(outcome);
    expect(out.code).toBe(409);
    expect(out.body.error).toMatch(/has not submitted them again/);
    expect(w.state.record).toBe(before);
  });

  it('allows it when the vendor only opened the link, after a new submit, and always allows Reject', async () => {
    const opened = world(correcting('No'));
    expect((await opened.decide('conditional')).code).toBe(200);
    // What the portal stores for a note typed and cleared, and a file added and removed.
    const cleared = world({ ...correcting('No'), comments: { q1: 'planned', q2: '' }, evidenceByQuestion: { q1: [] } });
    expect((await cleared.decide('conditional')).code).toBe(200);
    const note = world({ ...correcting('No'), comments: { q1: 'done now' } });
    expect((await note.decide('conditional')).code).toBe(409);
    const resubmitted = world(correcting('Yes'));
    await resubmitted.submit('Yes');
    expect((await resubmitted.decide('approved')).code).toBe(200);
    expect(resubmitted.state.record).toMatchObject({ status: 'Completed', decisionOutcome: 'approved', answers: { q1: 'Yes' } });
    expect((await world(correcting('Yes')).decide('rejected')).code).toBe(200);
  });

  it('keeps drafts savable when it is sent back a second time', async () => {
    const w = world(correcting('Yes'));
    expect((await w.decide('remediate')).code).toBe(200);
    expect(w.state.record).toMatchObject({ status: 'In Progress', portalOpen: true, answers: { q1: 'Yes' } });
  });
});

describe('opening the link of a returned assessment', () => {
  const store = (data: Data | null) => {
    const state = { data, writes: 0 };
    const db: any = {
      collection: () => ({ doc: () => ({}) }),
      runTransaction: async (fn: any) => fn({
        get: async () => ({ exists: state.data !== null, data: () => state.data }),
        update: (_ref: unknown, patch: Data) => { state.writes += 1; state.data = { ...state.data, ...patch }; },
      }),
    };
    return { db, state };
  };

  it('moves it to In Progress so drafts can be saved, and changes nothing else', async () => {
    const before = assessment('returned');
    expect(before.status).toBe('Under Review');
    const s = store(before);
    const after = await reopenForRemediation(s.db, 'a1');
    expect(after).toMatchObject({ status: 'In Progress', portalOpen: true, decisionOutcome: 'remediate' });
    const { status: _s, updatedAt: _u, ...rest } = s.state.data as Data;
    const { status: _s0, updatedAt: _u0, ...restBefore } = before;
    expect(rest).toEqual(restBefore);
    // A second visit has nothing left to do and just reads it.
    expect(await reopenForRemediation(s.db, 'a1')).toEqual(s.state.data);
    expect(s.state.writes).toBe(1);
  });

  it.each([
    ['waiting for its first review', () => assessment('submitted')],
    ['approved', () => ({ ...assessment('submitted'), ...decision('approved') })],
    ['rejected', () => ({ ...assessment('submitted'), ...decision('rejected') })],
    ['returned but closed again', () => ({ ...assessment('returned'), portalOpen: false })],
  ])('leaves an assessment alone that is %s', async (_name, make) => {
    const record = make();
    expect(needsRemediationReopen(record)).toBe(false);
    const s = store(record);
    expect(await reopenForRemediation(s.db, 'a1')).toEqual(record);
    expect(s.state.writes).toBe(0);
  });

  it('does nothing when the assessment is gone', async () => {
    const s = store(null);
    expect(await reopenForRemediation(s.db, 'a1')).toBeNull();
  });
});

describe('what the customer sees during the round', () => {
  const TODAY = '2026-12-26';
  const row = (r: Data) => ({ id: 'a1', ...r });

  it('with the vendor: not waiting for review and not overdue', () => {
    for (const status of ['Under Review', 'In Progress']) {
      const r = row({ ...assessment('returned'), status });
      expect(deriveAttentionItems([r], TODAY)).toEqual([]);
      expect(summarizeClient([], [r], TODAY)).toMatchObject({ toReview: 0, overdue: 0, withVendor: 1 });
    }
    expect(deriveStatusFromAssessments([row({ ...assessment('returned'), status: 'In Progress' }) as any])).toBe('In Progress');
  });

  it('submitted again: waiting for review', async () => {
    const w = world(assessment('returned'));
    await w.submit('Yes');
    const r = row(w.state.record);
    expect(deriveAttentionItems([r], TODAY)).toMatchObject([{ id: 'a1', kind: 'review' }]);
    expect(summarizeClient([], [r], TODAY)).toMatchObject({ toReview: 1, overdue: 0, withVendor: 0 });
  });

  it('the returned decision is not shown as the decision on the new answers', async () => {
    const w = world(assessment('returned'));
    expect(recordedDecisionOutcome(w.state.record)).toBe('remediate');
    await w.submit('Yes');
    expect(recordedDecisionOutcome(w.state.record)).toBeNull();
  });

  it('Audit Lab counts it as sent back until it is submitted again, then as awaiting a decision', async () => {
    const report = (r: Data) =>
      computeReadiness({
        framework: 'SOC 2', vendors: [{ id: 'v1', name: 'Synthetic Vendor', status: 'Active' }],
        assessments: [{ ...row(r), frameworks: ['soc2'] } as any], now: new Date('2026-12-26T12:00:00Z'),
      });
    const w = world({ ...assessment('returned'), status: 'In Progress' });
    const returned = report(w.state.record);
    await w.submit('Yes');
    const waiting = report(w.state.record);
    expect(JSON.stringify(returned)).toContain('"Assessed"');
    expect(JSON.stringify(waiting)).toContain('"Awaiting decision"');
    expect(returned.vendorCoverage[0].decisionOutcome).toBe('remediate');
    expect(waiting.vendorCoverage[0].decisionOutcome).toBeNull();
  });
});
