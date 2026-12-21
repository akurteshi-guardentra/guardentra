import { describe, it, expect } from 'vitest';
import {
  computeReadiness,
  packForDisplayName,
  readinessFactsForAi,
  statusForScore,
  stripUndefined,
} from '../lib/auditReadiness/readinessEngine';
import { buildQuestionsForPackIds, currentPackDisplayNames } from '../lib/vendor/frameworkPacks';

const NOW = new Date('2026-12-17T12:00:00Z');
const FRAMEWORK = 'SOC 2';

function packQuestions(framework = FRAMEWORK) {
  const pack = packForDisplayName(framework);
  if (!pack) throw new Error(`pack ${framework} missing`);
  return { pack, questions: buildQuestionsForPackIds([pack.packId]) };
}

/** Assessment whose answers are all `answer`, except overrides by controlKey. */
function assessment(
  id: string,
  vendorId: string,
  answer: string,
  extra: Record<string, unknown> = {},
  overrides: Record<string, string> = {}
) {
  const { pack, questions } = packQuestions();
  const answers: Record<string, string> = {};
  for (const q of questions) answers[q.id] = overrides[q.controlKey] ?? answer;
  return {
    id,
    vendorId,
    frameworks: [pack.frameworkId],
    status: 'Completed',
    createdAt: '2026-11-01T00:00:00Z',
    completedAt: '2026-11-10T00:00:00Z',
    decisionOutcome: 'approved',
    questions,
    answers,
    ...extra,
  };
}

describe('Audit Lab readiness engine', () => {
  it('uses a shipped pack for every current display name', () => {
    expect(FRAMEWORK).toBeTruthy();
    expect(currentPackDisplayNames()).toContain(FRAMEWORK);
    for (const name of currentPackDisplayNames()) {
      expect(packForDisplayName(name)).not.toBeNull();
    }
  });

  it('scores 0 / Not Ready with a clear flag when the org has no vendors', () => {
    const r = computeReadiness({ framework: FRAMEWORK, vendors: [], assessments: [], now: NOW });
    expect(r.readinessScore).toBe(0);
    expect(r.status).toBe('Not Ready');
    expect(r.redFlags.join(' ')).toMatch(/No active vendors/);
    expect(r.recommendations.join(' ')).toMatch(/Add your vendors/);
  });

  it('is Ready when every active vendor answered Yes and was decided', () => {
    const r = computeReadiness({
      framework: FRAMEWORK,
      vendors: [
        { id: 'v1', name: 'Acme', status: 'Active', criticality: 'High' },
        { id: 'v2', name: 'Beta', status: 'Active', criticality: 'Low' },
      ],
      assessments: [assessment('a1', 'v1', 'Yes'), assessment('a2', 'v2', 'Yes')],
      now: NOW,
    });
    expect(r.coveragePercent).toBe(100);
    expect(r.metrics.gapControls).toBe(0);
    expect(r.metrics.assessedVendors).toBe(2);
    expect(r.readinessScore).toBe(100);
    expect(r.status).toBe('Ready');
    expect(r.redFlags).toEqual([]);
    expect(r.vendorCoverage.every((v) => v.state === 'Assessed')).toBe(true);
  });

  it('turns a "No" answer into a Gap control and a High-priority evidence gap for a critical vendor', () => {
    const { questions } = packQuestions();
    const target = questions.find((q) => q.type === 'yesno')!;
    const r = computeReadiness({
      framework: FRAMEWORK,
      vendors: [{ id: 'v1', name: 'Acme', status: 'Active', criticality: 'Critical' }],
      assessments: [assessment('a1', 'v1', 'Yes', {}, { [target.controlKey]: 'No' })],
      now: NOW,
    });
    const control = r.controlCoverage.find((c) => c.id === target.controlKey)!;
    expect(control.status).toBe('Gap');
    expect(control.evidenceHint).toMatch(/Acme/);
    expect(r.controlCoverage[0].status).toBe('Gap'); // gaps sorted first
    expect(r.evidenceGaps[0]).toMatchObject({ priority: 'High', source: 'assessment_answers' });
    expect(r.vendorCoverage[0].gapControls).toBe(1);
    expect(r.readinessScore).toBeLessThan(100);
  });

  it('ignores drafts as evidence, flags unassessed critical vendors and overdue work', () => {
    const r = computeReadiness({
      framework: FRAMEWORK,
      vendors: [
        { id: 'v1', name: 'Acme', status: 'Active', criticality: 'Critical' },
        { id: 'v2', name: 'Beta', status: 'Active', criticality: 'Low', nextReviewAt: '2026-01-01T00:00:00Z' },
        { id: 'v3', name: 'Gone', status: 'Archived', criticality: 'Critical' },
      ],
      assessments: [
        assessment('a1', 'v1', 'Yes', { status: 'In Progress', dueAt: '2026-12-01T00:00:00Z' }),
        assessment('a2', 'v2', 'Yes', { decisionOutcome: undefined }),
      ],
      remediations: [
        { status: 'Backlog', deadline: '2026-12-01' },
        { status: 'Resolved', deadline: '2026-12-01' },
      ],
      now: NOW,
    });
    expect(r.metrics.activeVendors).toBe(2); // archived vendor excluded
    expect(r.metrics.assessedVendors).toBe(1);
    expect(r.metrics.criticalUnassessed).toBe(1);
    expect(r.metrics.overdueAssessments).toBe(1);
    expect(r.metrics.pendingDecisions).toBe(1);
    expect(r.metrics.overdueReviews).toBe(1);
    expect(r.metrics.openRemediations).toBe(1);
    expect(r.metrics.overdueRemediations).toBe(1);
    expect(r.vendorCoverage.map((v) => v.state)).toEqual(['Overdue', 'Awaiting decision']);
    const flags = r.redFlags.join(' ');
    expect(flags).toMatch(/Critical\/High vendor.*Acme/);
    expect(flags).toMatch(/past the due date/);
    expect(flags).toMatch(/waiting for a decision/);
    expect(r.status).not.toBe('Ready');
  });

  it('uses the newest submitted assessment per vendor and the submitted snapshot answers', () => {
    const { questions } = packQuestions();
    const target = questions.find((q) => q.type === 'yesno')!;
    const old = assessment('old', 'v1', 'No', { completedAt: '2026-06-01T00:00:00Z' });
    const snapAnswers: Record<string, string> = {};
    for (const q of questions) snapAnswers[q.id] = 'Yes';
    const fresh = assessment(
      'new',
      'v1',
      'No', // live answers say No, but the submitted snapshot is the record
      { completedAt: '2026-12-01T00:00:00Z', submittedSnapshot: { answers: snapAnswers } }
    );
    const r = computeReadiness({
      framework: FRAMEWORK,
      vendors: [{ id: 'v1', name: 'Acme', status: 'Active', criticality: 'Low' }],
      assessments: [old, fresh],
      now: NOW,
    });
    expect(r.controlCoverage.find((c) => c.id === target.controlKey)!.status).toBe('Met');
    expect(r.metrics.gapControls).toBe(0);
  });

  it('does not count assessments for another framework', () => {
    const other = currentPackDisplayNames().find((n) => n !== FRAMEWORK)!;
    const otherPack = packForDisplayName(other)!;
    const r = computeReadiness({
      framework: FRAMEWORK,
      vendors: [{ id: 'v1', name: 'Acme', status: 'Active' }],
      assessments: [assessment('a1', 'v1', 'Yes', { frameworks: [otherPack.frameworkId] })],
      now: NOW,
    });
    expect(r.metrics.assessedVendors).toBe(0);
    expect(r.vendorCoverage[0].state).toBe('Not assessed');
  });

  it('handles an unknown framework label without inventing controls', () => {
    const r = computeReadiness({
      framework: 'NYDFS Part 500',
      vendors: [{ id: 'v1', name: 'Acme', status: 'Active' }],
      assessments: [],
      now: NOW,
    });
    expect(r.packId).toBeNull();
    expect(r.controlCoverage).toEqual([]);
    expect(r.readinessScore).toBe(0);
    expect(r.redFlags[0]).toMatch(/not a shipped Guardentra assessment pack/);
    expect(r.metrics.scoreWeights).toEqual({ controls: 0.5, vendors: 0.3, hygiene: 0.2 });
    expect(r.redFlags.join(' ')).not.toMatch(/left out of the score/);
  });

  it('keeps AI facts free of vendor names, answer text and contact data', () => {
    const r = computeReadiness({
      framework: FRAMEWORK,
      vendors: [
        { id: 'v1', name: 'Acme', status: 'Active' },
        { id: 'v2', name: 'Zebracorp', status: 'Active', criticality: 'Critical' },
      ],
      assessments: [assessment('a1', 'v1', 'No', { inviteEmail: 'someone@example.com' })],
      now: NOW,
    });
    expect(r.redFlags.join(' ')).toMatch(/Zebracorp/); // shown in the app...
    const facts = readinessFactsForAi(r);
    expect(facts).not.toMatch(/example\.com/);
    expect(facts).not.toMatch(/Zebracorp|Acme/); // ...but never sent to AI
    expect(JSON.parse(facts).readinessScore).toBe(r.readinessScore);
  });

  it('keeps a reopened assessment\'s submitted snapshot as evidence', () => {
    const { questions } = packQuestions();
    const snap: Record<string, string> = {};
    for (const q of questions) snap[q.id] = 'Yes';
    const r = computeReadiness({
      framework: FRAMEWORK,
      vendors: [{ id: 'v1', name: 'Acme', status: 'Active' }],
      assessments: [
        assessment('a1', 'v1', '', {
          status: 'In Progress',
          dueAt: '2026-11-01T00:00:00Z',
          submittedSnapshot: { answers: snap },
        }),
      ],
      now: NOW,
    });
    expect(r.metrics.assessedVendors).toBe(1);
    expect(r.metrics.overdueAssessments).toBe(0);
    expect(r.coveragePercent).toBe(100);
  });

  it('marks controls missing from every questionnaire as Not asked and leaves them out of coverage', () => {
    const { questions } = packQuestions();
    const yesno = questions.filter((q) => q.type === 'yesno');
    const capped = assessment('a1', 'v1', 'Yes', { questions: questions.slice(0, Math.ceil(questions.length / 2)) });
    const r = computeReadiness({
      framework: FRAMEWORK,
      vendors: [{ id: 'v1', name: 'Acme', status: 'Active' }],
      assessments: [capped],
      now: NOW,
    });
    expect(r.metrics.notAskedControls).toBeGreaterThan(0);
    expect(r.metrics.totalControls).toBe(yesno.length);
    expect(r.coveragePercent).toBe(100);
    expect(r.controlCoverage.find((c) => c.status === 'Not asked')!.evidenceHint).toMatch(/Not in any submitted/);
    // Partly measured: normal weights, no cap, coverage sent to the notes as a number.
    expect(r.metrics.scoreWeights).toEqual({ controls: 0.5, vendors: 0.3, hygiene: 0.2 });
    expect(r.readinessScore).toBe(100);
    expect(r.summary).toMatch(/Score = 50% control coverage \(100%\)/);
    expect(JSON.parse(readinessFactsForAi(r))).toMatchObject({ coveragePercent: 100, controlsMeasured: true });
  });

  it('leaves control coverage out of the score when no control was measured, instead of counting it as zero', () => {
    const { questions } = packQuestions();
    // Submitted, but the questionnaire holds none of the pack's Yes/No controls.
    const noControls = assessment('a1', 'v1', 'Yes', { questions: questions.filter((q) => q.type !== 'yesno').slice(0, 1) });
    const r = computeReadiness({
      framework: FRAMEWORK,
      vendors: [{ id: 'v1', name: 'Acme', status: 'Active' }],
      assessments: [noControls],
      now: NOW,
    });
    expect(r.metrics.notAskedControls).toBe(r.metrics.totalControls);
    expect(r.metrics.vendorCoveragePercent).toBe(100);
    expect(r.metrics.hygienePercent).toBe(100);
    expect(r.metrics.scoreWeights).toEqual({ controls: 0, vendors: 0.6, hygiene: 0.4 });
    // 60% x 100 + 40% x 100 = 100, held at 84 so it can never read "Ready" (85+)
    // without one measured control. Under the old weighting this was 50.
    expect(r.readinessScore).toBe(84);
    expect(r.status).toBe('Near Ready');
    expect(r.summary).toMatch(/stops at 84% until at least one control is measured/);
    expect(r.redFlags.join(' ')).toMatch(/control coverage is not measured/);
    expect(r.summary).toMatch(/left out of the score\. Score = 60% vendor coverage \(100%\) \+ 40% follow-up hygiene/);
    const facts = JSON.parse(readinessFactsForAi(r));
    expect(facts.readinessScore).toBe(84);
    expect(facts.coveragePercent).toBeNull();
    expect(facts.controlsMeasured).toBe(false);
  });

  it('still counts controls as open gaps (full weights) when no vendor has submitted anything', () => {
    const r = computeReadiness({
      framework: FRAMEWORK,
      vendors: [{ id: 'v1', name: 'Acme', status: 'Active' }],
      assessments: [],
      now: NOW,
    });
    expect(r.metrics.notAskedControls).toBe(0);
    expect(r.metrics.scoreWeights).toEqual({ controls: 0.5, vendors: 0.3, hygiene: 0.2 });
    expect(r.readinessScore).toBe(Math.round(r.metrics.hygienePercent * 0.2));
    expect(r.status).toBe('Not Ready');
  });

  it('keeps the 50/30/20 weights as soon as one control is measured', () => {
    const r = computeReadiness({
      framework: FRAMEWORK,
      vendors: [{ id: 'v1', name: 'Acme', status: 'Active' }],
      assessments: [assessment('a1', 'v1', 'Yes')],
      now: NOW,
    });
    expect(r.metrics.scoreWeights).toEqual({ controls: 0.5, vendors: 0.3, hygiene: 0.2 });
    expect(r.summary).toMatch(/Score = 50% control coverage/);
  });

  it('counts only the vendors without their own line in the "send an assessment" action', () => {
    const vendors = [
      { id: 'v1', name: 'Acme', status: 'Active', criticality: 'High' },
      { id: 'v2', name: 'Beta', status: 'Active', criticality: 'Low' },
      { id: 'v3', name: 'Gamma', status: 'Active', criticality: 'Low' },
    ];
    const withCritical = computeReadiness({ framework: FRAMEWORK, vendors, assessments: [], now: NOW });
    expect(withCritical.recommendations.join(' ')).toMatch(/to the 2 other vendors that have none\./);
    const oneLeft = computeReadiness({
      framework: FRAMEWORK,
      vendors: vendors.slice(1),
      assessments: [assessment('a2', 'v2', 'Yes')],
      now: NOW,
    });
    expect(oneLeft.recommendations.join(' ')).toMatch(/to the 1 vendor that has none\./);
    // A Critical/High vendor with an open assessment is not one of the vendors with none.
    const open = { ...assessment('a1', 'v1', 'Yes'), status: 'Sent', completedAt: undefined, answers: {} };
    const withOpen = computeReadiness({ framework: FRAMEWORK, vendors, assessments: [open], now: NOW });
    expect(withOpen.vendorCoverage.find((v) => v.vendorName === 'Acme')!.state).not.toBe('Not assessed');
    expect(withOpen.recommendations.join(' ')).toMatch(/to the 2 other vendors that have none\./);
  });

  it('measures only Yes/No controls, not single or multiple choice profile questions', () => {
    const { questions } = packQuestions();
    const r = computeReadiness({ framework: FRAMEWORK, vendors: [], assessments: [], now: NOW });
    expect(r.metrics.totalControls).toBe(questions.filter((q) => q.type === 'yesno').length);
  });

  it('caps stored vendor rows', () => {
    const vendors = Array.from({ length: 250 }, (_, i) => ({ id: `v${i}`, name: `V${i}`, status: 'Active' }));
    const r = computeReadiness({ framework: FRAMEWORK, vendors, assessments: [], now: NOW });
    expect(r.metrics.activeVendors).toBe(250);
    expect(r.vendorCoverage.length).toBe(200);
  });

  it('maps score bands and strips undefined values for Firestore', () => {
    expect(statusForScore(85)).toBe('Ready');
    expect(statusForScore(60)).toBe('Near Ready');
    expect(statusForScore(59)).toBe('Not Ready');
    expect(stripUndefined({ a: 1, b: undefined, c: [{ d: undefined, e: 2 }] })).toEqual({
      a: 1,
      c: [{ e: 2 }],
    });
  });
});
