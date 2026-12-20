import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssessmentReviewPanel } from '../components/assessments/AssessmentReviewPanel';
import type { StoredAssessment } from '../lib/vendor/localAssessmentStore';

const onFilter = vi.fn();

function Harness(props: { assessment: Partial<StoredAssessment> }) {
  const [filter, setFilter] = React.useState<'exceptions' | 'all'>('exceptions');
  return (
    <AssessmentReviewPanel
      assessment={{
        id: 'a1',
        vendorId: 'v1',
        vendorName: 'Acme',
        frameworkName: 'SOC 2',
        status: 'Under Review',
        progressPct: 100,
        questions: [{ id: 'q1', category: 'Access Control', question: 'MFA enforced?', required: true }],
        answers: { q1: 'Yes' },
        ...props.assessment,
      } as unknown as StoredAssessment}
      reviewAnalysis={null}
      
      reviewAiError=""
      reviewAiLoading={false}
      reviewFilter={filter}
      onReviewFilterChange={(f) => { onFilter(f); setFilter(f); }}
      reviewExceptions={[]}
      decisionNotes=""
      onDecisionNotesChange={() => {}}
      decisionOutcome="rejected"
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
      isLocal={false}
      onClose={() => {}}
      onOpenPortalLink={() => {}}
      onRecoverEmpty={() => {}}
      onArchiveEmpty={() => {}}
      onDecide={() => {}}
    />
  );
}

function stubViewport(narrow: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: narrow && query.includes('max-width: 1023px'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

const questions = [
  { id: 'q1', category: 'Access Control', question: 'MFA enforced?', required: true },
  { id: 'q2', category: 'Data Protection', question: 'Encrypted at rest?', required: true },
];

afterEach(() => {
  vi.unstubAllGlobals();
  onFilter.mockClear();
});

describe('review dialog tabs', () => {
  it('wide screen: Findings and All answers switch the list, the decision stays beside it', () => {
    stubViewport(false);
    render(<Harness assessment={{ questions, answers: { q1: 'Yes', q2: 'No' } } as never} />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Findings0', 'All answers2']);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(document.getElementById('review-pane-decision')).not.toHaveAttribute('hidden');
    expect(screen.getByText('Your decision')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /^All answers\s*2$/ }));
    expect(onFilter).toHaveBeenLastCalledWith('all');
    expect(screen.getByRole('tab', { name: /^All answers\s*2$/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('MFA enforced?')).toBeInTheDocument();
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'review-tab-answers');
    expect(document.getElementById('review-pane-decision')).not.toHaveAttribute('hidden');
    expect(screen.getByText('Your decision')).toBeInTheDocument();
  });

  it('arrow keys move between tabs and take focus along', async () => {
    stubViewport(false);
    render(<Harness assessment={{ questions, answers: { q1: 'Yes' } } as never} />);
    const findings = screen.getByRole('tab', { name: /Findings/ });
    expect(findings).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('tab', { name: /All answers/ })).toHaveAttribute('tabindex', '-1');
    fireEvent.keyDown(findings, { key: 'ArrowRight' });
    expect(onFilter).toHaveBeenLastCalledWith('all');
    await waitFor(() => expect(screen.getByRole('tab', { name: /All answers/ })).toHaveFocus());
    fireEvent.keyDown(screen.getByRole('tab', { name: /All answers/ }), { key: 'ArrowRight' });
    expect(onFilter).toHaveBeenLastCalledWith('exceptions');
    fireEvent.keyDown(screen.getByRole('tab', { name: /Findings/ }), { key: 'End' });
    expect(onFilter).toHaveBeenLastCalledWith('all');
  });

  it('narrow screen: a Decision tab replaces the long scroll', () => {
    stubViewport(true);
    render(<Harness assessment={{ questions, answers: { q1: 'Yes' } } as never} />);
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Findings0', 'All answers2', 'Decision']);
    const answersPane = document.getElementById('review-pane-answers')!;
    const decisionPane = document.getElementById('review-pane-decision')!;
    expect(answersPane).not.toHaveAttribute('hidden');
    expect(decisionPane).toHaveAttribute('hidden');

    fireEvent.click(screen.getByRole('tab', { name: 'Decision' }));
    expect(screen.getByRole('tab', { name: 'Decision' })).toHaveAttribute('aria-selected', 'true');
    expect(answersPane).toHaveAttribute('hidden');
    expect(decisionPane).not.toHaveAttribute('hidden');
    expect(decisionPane).toHaveAttribute('role', 'tabpanel');
    expect(decisionPane).toHaveAttribute('aria-labelledby', 'review-tab-decision');
    // The filter is left alone by the Decision tab.
    expect(onFilter).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('tab', { name: /Findings/ }));
    expect(answersPane).not.toHaveAttribute('hidden');
    expect(decisionPane).toHaveAttribute('hidden');

    // Keyboard reaches the Decision tab too, and the hidden pane uses the
    // attribute the dialog's focus wrap skips.
    fireEvent.keyDown(screen.getByRole('tab', { name: /Findings/ }), { key: 'End' });
    expect(screen.getByRole('tab', { name: 'Decision' })).toHaveAttribute('aria-selected', 'true');
    expect(answersPane.hidden).toBe(true);
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Decision' }), { key: 'Home' });
    expect(screen.getByRole('tab', { name: /Findings/ })).toHaveAttribute('aria-selected', 'true');
    expect(decisionPane.hidden).toBe(true);
  });

  it('shows no finding count before the vendor has answered', () => {
    stubViewport(false);
    render(<Harness assessment={{ questions, answers: {}, status: 'Sent', progressPct: 0 } as never} />);
    expect(screen.getByRole('tab', { name: 'Findings' })).toBeInTheDocument();
  });

  it('an empty question snapshot shows the recovery view without tabs, on any screen', () => {
    stubViewport(true);
    render(<Harness assessment={{ questions: [], answers: {}, status: 'Under Review', progressPct: 0 } as never} />);
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(document.getElementById('review-pane-answers')).not.toHaveAttribute('hidden');
    expect(document.getElementById('review-pane-decision')).not.toHaveAttribute('hidden');
  });
});
