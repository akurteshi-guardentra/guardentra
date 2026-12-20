import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AssessmentReviewPanel } from '../components/assessments/AssessmentReviewPanel';
import type { StoredAssessment } from '../lib/vendor/localAssessmentStore';

function renderPanel(
  assessment: Partial<StoredAssessment>,
  extra: { decidedByLabel?: string; exceptions?: unknown[]; filter?: 'exceptions' | 'all'; note?: string } = {},
) {
  const onDecide = vi.fn();
  render(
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
        ...assessment,
      } as unknown as StoredAssessment}
      reviewAnalysis={null}
      decidedByLabel={extra.decidedByLabel}
      reviewAiError=""
      reviewAiLoading={false}
      reviewFilter={extra.filter || 'exceptions'}
      onReviewFilterChange={() => {}}
      reviewExceptions={(extra.exceptions || []) as never}
      exceptionsNote={extra.note}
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
      onDecide={onDecide}
    />
  );
  return { onDecide };
}


const questions = [
  { id: 'd1', category: 'Data Protection', question: 'Encrypted at rest?', required: true },
  { id: 'a2', category: 'Access Control', question: 'Access reviewed?', required: true },
  { id: 'c1', category: 'Company Profile', question: 'Describe your service', required: true },
  { id: 'a1', category: 'Access Control', question: 'MFA enforced?', required: true },
  { id: 'i1', category: 'Incident Response', question: 'Response plan?', required: true },
];
const answers = { d1: 'No', a2: 'Partially', c1: 'We host clinic records', a1: 'Yes' };

describe('review dialog: answer summary and questionnaire order', () => {
  it('counts Yes, Partially, No and missing answers per category, in questionnaire order', () => {
    renderPanel({ questions, answers } as never);
    const rows = within(screen.getByTestId('answer-summary')).getAllByRole('row').slice(1);
    const cells = rows.map((r) => within(r).getAllByRole('cell').map((c) => c.textContent));
    expect(rows.map((r) => within(r).getByRole('rowheader').textContent)).toEqual([
      'Company Profile(1)', 'Access Control(2)', 'Data Protection(1)', 'Incident Response(1)',
    ]);
    // Yes, Partially, No, N/A, Other, No answer
    expect(cells).toEqual([
      ['0', '0', '0', '0', '1', '0'],
      ['1', '1', '0', '0', '0', '0'],
      ['0', '0', '1', '0', '0', '0'],
      ['0', '0', '0', '0', '0', '1'],
    ]);
  });

  it('lists all answers in the order the vendor saw them', () => {
    renderPanel({ questions, answers } as never, { filter: 'all' });
    const texts = ['Describe your service', 'Access reviewed?', 'MFA enforced?', 'Encrypted at rest?', 'Response plan?'];
    const nodes = texts.map((t) => screen.getByText(t));
    for (let i = 1; i < nodes.length; i++) {
      expect(nodes[i - 1].compareDocumentPosition(nodes[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('lists exceptions in questionnaire order with the question number', () => {
    const ex = (id: string, category: string, question: string, reason: string) => ({
      id, category, question, reason, answer: (answers as Record<string, string>)[id], evidenceStatus: 'none',
    });
    renderPanel({ questions, answers } as never, {
      exceptions: [
        ex('i1', 'Incident Response', 'Response plan?', 'unanswered'),
        ex('d1', 'Data Protection', 'Encrypted at rest?', 'negative_answer'),
        ex('a2', 'Access Control', 'Access reviewed?', 'negative_answer'),
      ],
    });
    const a2 = screen.getByText('Access reviewed?');
    const d1 = screen.getByText('Encrypted at rest?');
    const i1 = screen.getByText('Response plan?');
    expect(a2.compareDocumentPosition(d1) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(d1.compareDocumentPosition(i1) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // a2 is question 2 of the questionnaire, d1 question 4, i1 question 5.
    expect(screen.getByText('02')).toBeInTheDocument();
    expect(screen.getByText('04')).toBeInTheDocument();
    expect(screen.getByText('05')).toBeInTheDocument();
  });

  it('shows no summary before the vendor has answered anything', () => {
    renderPanel({ questions, answers: {}, status: 'Sent', progressPct: 0 } as never);
    expect(screen.queryByTestId('answer-summary')).toBeNull();
  });

  it('never shows the table together with "not started", and shows it whenever answers are listed', () => {
    renderPanel({ questions, answers: {}, status: 'Under Review', progressPct: 0 } as never);
    expect(screen.getByText('Vendor has not started this assessment yet.')).toBeInTheDocument();
    expect(screen.queryByTestId('answer-summary')).toBeNull();
  });

  it('shows the table when answers exist although progress reads 0', () => {
    renderPanel({ questions, answers, status: 'Sent', progressPct: 0 } as never);
    expect(screen.getByTestId('answer-summary')).toBeInTheDocument();
  });

  it('with uploads off the table still counts every question while the list is the filtered one', () => {
    renderPanel({ questions, answers } as never, {
      exceptions: [{ id: 'd1', category: 'Data Protection', question: 'Encrypted at rest?', reason: 'negative_answer', answer: 'No', evidenceStatus: 'none' }],
      note: 'File uploads are off: 2 answered questions have no evidence file and are not listed as exceptions. This review rests on written answers.',
    });
    expect(screen.getByTestId('no-file-evidence-note')).toBeInTheDocument();
    expect(within(screen.getByTestId('answer-summary')).getAllByRole('row')).toHaveLength(5);
    expect(screen.getByRole('tab', { name: /^Findings\s*1$/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('keeps the table on a recorded decision', () => {
    renderPanel({
      questions, answers, status: 'Completed', decisionOutcome: 'rejected', decidedBy: 'owner@example.com',
      decidedAt: '2026-10-26T20:49:00.000Z', residualRiskLevel: 'High', decisionNotes: 'Encryption missing',
    } as never);
    expect(screen.getByText('Decision recorded')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Answers per category' })).toBeInTheDocument();
  });

  it('a question without a category is counted under General and gets no badge of its own', () => {
    renderPanel({ questions: [...questions, { id: 'x1', question: 'Anything else?', required: false }], answers } as never, { filter: 'all' });
    const headers = within(screen.getByTestId('answer-summary')).getAllByRole('rowheader').map((h) => h.textContent);
    expect(headers[headers.length - 1]).toBe('General(1)');
    expect(screen.getAllByText('General')).toHaveLength(1);
  });
});
