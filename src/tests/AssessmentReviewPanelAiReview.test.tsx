import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssessmentReviewPanel } from '../components/assessments/AssessmentReviewPanel';
import type { StoredAssessment } from '../lib/vendor/localAssessmentStore';

const storedReview = {
  reviewId: 'rev-1',
  createdAt: '2026-12-20T10:00:00.000Z',
  createdByName: 'Ada Admin',
  model: 'gemini-test',
  promptVersion: 'evidence-review-v1',
  stale: false,
  locked: false,
  coverage: { sourcesReviewed: 1, sourcesOmitted: 0, truncatedFields: 0 },
  discarded: 0,
  findings: [
    {
      id: 'f1',
      type: 'gap',
      severity: 'medium',
      title: 'MFA claim has no detail',
      detail: 'The vendor answered Yes with no description.',
      citations: [{ sourceId: 'S1', questionId: 'q1', questionNumber: 1, field: 'answer', quote: 'Yes' }],
      decision: { decision: 'accepted', decidedByName: 'Ada Admin', decidedAt: '2026-12-20T10:05:00.000Z', note: '' },
    },
  ],
};

const LINE =
  '- [Gap, medium] MFA claim has no detail. The vendor answered Yes with no description. (Q1 answer: "Yes")';

function renderPanel(opts: { notes?: string; isLocal?: boolean; questions?: unknown[] } = {}) {
  const onDecisionNotesChange = vi.fn();
  render(
    <AssessmentReviewPanel
      assessment={{
        id: 'a1',
        vendorId: 'v1',
        vendorName: 'Acme',
        frameworkName: 'SOC 2',
        status: 'Under Review',
        progressPct: 100,
        questions: opts.questions ?? [{ id: 'q1', category: 'Access', question: 'MFA enforced?', required: true }],
        answers: { q1: 'Yes' },
      } as unknown as StoredAssessment}
      reviewAnalysis={null}
      reviewAiError=""
      reviewAiLoading={false}
      reviewFilter="exceptions"
      onReviewFilterChange={() => {}}
      reviewExceptions={[]}
      decisionNotes={opts.notes ?? ''}
      onDecisionNotesChange={onDecisionNotesChange}
      decisionOutcome="conditional"
      onDecisionOutcomeChange={() => {}}
      remediationOwner=""
      onRemediationOwnerChange={() => {}}
      remediationDueDate=""
      onRemediationDueDateChange={() => {}}
      residualRiskLevel="Medium"
      onResidualRiskLevelChange={() => {}}
      archiveReason=""
      onArchiveReasonChange={() => {}}
      approving={false}
      recoveringEmpty={false}
      archivingEmpty={false}
      orgPackDefaults={{} as any}
      isLocal={opts.isLocal ?? false}
      onClose={() => {}}
      onOpenPortalLink={() => {}}
      onRecoverEmpty={() => {}}
      onArchiveEmpty={() => {}}
      onDecide={() => {}}
    />,
  );
  return { onDecisionNotesChange };
}

function stubReview() {
  const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ review: storedReview }) }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('AI evidence review inside the assessment review panel', () => {
  it('adds accepted findings to empty decision notes', async () => {
    stubReview();
    const { onDecisionNotesChange } = renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: /add accepted findings to decision notes/i }));
    expect(onDecisionNotesChange).toHaveBeenCalledWith(LINE);
  });

  it('appends below existing notes and never adds the same line twice', async () => {
    stubReview();
    const first = renderPanel({ notes: 'Call with vendor on 3 Dec.\n' });
    fireEvent.click(await screen.findByRole('button', { name: /add accepted findings to decision notes/i }));
    expect(first.onDecisionNotesChange).toHaveBeenCalledWith(`Call with vendor on 3 Dec.\n${LINE}`);
  });

  it('does nothing when the notes already hold the finding', async () => {
    stubReview();
    const { onDecisionNotesChange } = renderPanel({ notes: `Earlier note\n${LINE}` });
    fireEvent.click(await screen.findByRole('button', { name: /add accepted findings to decision notes/i }));
    expect(onDecisionNotesChange).not.toHaveBeenCalled();
  });

  it('is absent for local demo assessments and for an empty question snapshot', async () => {
    const fetchMock = stubReview();
    renderPanel({ isLocal: true });
    renderPanel({ questions: [] });
    await Promise.resolve();
    expect(screen.queryByTestId('ai-evidence-review')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
