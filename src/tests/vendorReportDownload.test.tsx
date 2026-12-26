import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { StoredAssessment } from '../lib/vendor/localAssessmentStore';
import { downloadVendorReportPdf } from '../lib/vendor/vendorReportPdf';
import { emitAuditBestEffort } from '../lib/auditClient';

const state = vi.hoisted(() => ({
  orgId: 'org-1',
  reviewOverlay: 'ready' as 'loading' | 'ready' | 'error',
  assessments: [] as StoredAssessment[],
}));

vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({
    user: { uid: 'reviewer-1' },
    profile: { organizationId: state.orgId, displayName: 'Org Admin', email: 'admin@org.example' },
    loading: false,
  }),
}));

vi.mock('../lib/vendor/useOrgAssessments', () => ({
  useOrgAssessments: () => ({
    assessments: state.assessments,
    mode: 'firestore',
    loading: false,
    reviewOverlay: state.reviewOverlay,
    refreshLocal: vi.fn(),
    retryFirestore: vi.fn(),
  }),
}));

vi.mock('../lib/vendor/useOrgVendors', () => ({
  useOrgVendors: () => ({
    vendors: [{ id: 'v1', name: 'Visible Vendor', category: 'SaaS', criticality: 'High' }],
  }),
}));

vi.mock('../lib/vendor/orgFrameworkPacks', () => ({
  loadOrgFrameworkPackDefaults: vi.fn(async () => ({})),
}));

vi.mock('../lib/auditClient', () => ({ emitAuditBestEffort: vi.fn(async () => undefined) }));

vi.mock('../lib/vendor/vendorReportPdf', () => ({
  downloadVendorReportPdf: vi.fn(async () => 'report.pdf'),
}));

import { Assessments } from '../pages/Assessments';

function row(extra: Partial<StoredAssessment> = {}): StoredAssessment {
  return {
    id: 'asm-1',
    vendorId: 'v1',
    vendorName: 'Visible Vendor',
    organizationId: 'org-1',
    frameworkName: 'SOC 2',
    status: 'Completed',
    progressPct: 100,
    decisionOutcome: 'approved',
    decidedAt: '2026-12-01T10:00:00.000Z',
    decidedBy: 'reviewer-1',
    decisionNotes: 'internal note',
    residualRiskLevel: 'High',
    requesterOrgName: 'Northwind Health',
    createdAt: '2026-11-01T10:00:00.000Z',
    portalOpen: false,
    questions: [
      { id: 'q1', question: 'MFA?', category: 'Access Control', required: true },
      { id: 'q2', question: 'DLP?', category: 'Data Protection', required: true },
    ],
    answers: { q1: 'Yes' },
    comments: { q1: 'Enforced by SSO' },
    evidenceByQuestion: { q1: [{ fileName: 'a.pdf' }, { fileName: 'b.pdf' }] },
    ...extra,
  } as StoredAssessment;
}

function renderPage() {
  return render(
    <MemoryRouter>
      <Assessments />
    </MemoryRouter>,
  );
}

async function openReview() {
  fireEvent.click(screen.getByRole('button', { name: 'Review' }));
  return screen.findByTestId('download-vendor-report', {}, { timeout: 8000 });
}

describe('PDF vendor report download from the review panel', () => {
  beforeEach(() => {
    state.orgId = 'org-1';
    state.reviewOverlay = 'ready';
    state.assessments = [row()];
    vi.mocked(downloadVendorReportPdf).mockReset();
    vi.mocked(downloadVendorReportPdf).mockResolvedValue('report.pdf');
    vi.mocked(emitAuditBestEffort).mockClear();
  });

  it('prints the submitted answers, not a correction the vendor has not sent yet (#481)', async () => {
    state.assessments = [row({
      status: 'In Progress',
      portalOpen: true,
      decisionOutcome: 'remediate',
      answers: { q1: 'No' },
      comments: { q1: 'unsent draft' },
      submittedSnapshot: {
        answers: { q1: 'Yes' }, comments: { q1: 'as submitted' }, submittedAt: '2026-11-20T10:00:00.000Z',
      },
    })];
    renderPage();
    fireEvent.click(await openReview());
    expect(downloadVendorReportPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        submittedAt: '2026-11-20T10:00:00.000Z',
        answers: [
          expect.objectContaining({ answer: 'Yes', comment: 'as submitted', evidenceCount: 2 }),
          expect.objectContaining({ answer: undefined }),
        ],
        // The exceptions belong to the same answers, so none rests on the unsent "No".
        exceptions: expect.not.arrayContaining([expect.objectContaining({ answer: 'No' })]),
      }),
    );
  });

  it('exports the recorded decision with every question, answer, comment and file count', async () => {
    renderPage();
    const button = await openReview();
    expect(button).toHaveTextContent('Download PDF report');
    fireEvent.click(button);

    expect(downloadVendorReportPdf).toHaveBeenCalledTimes(1);
    expect(downloadVendorReportPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        vendorName: 'Visible Vendor',
        assessmentId: 'asm-1',
        outcome: 'approved',
        decisionNotes: 'internal note',
        residualRiskLevel: 'High',
        requesterOrgName: 'Northwind Health',
        vendorCategory: 'SaaS',
        vendorCriticality: 'High',
        assessmentStatus: 'Completed',
        answers: [
          {
            category: 'Access Control',
            question: 'MFA?',
            answer: 'Yes',
            comment: 'Enforced by SSO',
            evidenceCount: 2,
          },
          {
            category: 'Data Protection',
            question: 'DLP?',
            answer: undefined,
            comment: undefined,
            evidenceCount: 0,
          },
        ],
      }),
    );
    await waitFor(() =>
      expect(emitAuditBestEffort).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: 'report.exported',
          objectId: 'asm-1',
          payload: { kind: 'vendor_report_pdf' },
        }),
      ),
    );
    expect(await screen.findByText('PDF report downloaded.')).toBeInTheDocument();
  });

  it('exports a draft with no decision fields before a decision is recorded', async () => {
    state.assessments = [
      row({
        status: 'Under Review',
        decisionOutcome: undefined,
        decidedAt: undefined,
        decidedBy: undefined,
        // Leftovers that must not be exported without a recorded decision.
        decisionNotes: 'unsaved thought',
        residualRiskLevel: 'Low',
      }),
    ];
    renderPage();
    const button = await openReview();
    expect(button).toHaveTextContent('Download draft PDF report');
    fireEvent.click(button);

    const input = vi.mocked(downloadVendorReportPdf).mock.calls[0][0];
    expect(input.outcome).toBeNull();
    for (const key of ['decisionNotes', 'decidedBy', 'decidedAt', 'residualRiskLevel', 'approvalBasis']) {
      expect(input).not.toHaveProperty(key);
    }
    await waitFor(() =>
      expect(emitAuditBestEffort).toHaveBeenCalledWith(
        expect.objectContaining({ payload: { kind: 'vendor_report_pdf_draft' } }),
      ),
    );
  });

  it('does not export a recorded decision while the reviewer record is not ready', async () => {
    state.reviewOverlay = 'error';
    renderPage();
    fireEvent.click(await openReview());
    expect(downloadVendorReportPdf).not.toHaveBeenCalled();
    expect(emitAuditBestEffort).not.toHaveBeenCalled();
    expect(screen.getByText(/Reviewer record unavailable/)).toBeInTheDocument();
  });

  it('builds one PDF at a time and shows that it is working', async () => {
    let finish: (name: string) => void = () => undefined;
    vi.mocked(downloadVendorReportPdf).mockImplementation(
      () => new Promise<string>((resolve) => (finish = resolve)),
    );
    renderPage();
    const button = await openReview();
    // Two clicks before any re-render: the second must be ignored.
    fireEvent.click(button);
    fireEvent.click(button);
    expect(downloadVendorReportPdf).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveTextContent('Preparing PDF…');
    expect(button).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(button);
    expect(downloadVendorReportPdf).toHaveBeenCalledTimes(1);
    expect(emitAuditBestEffort).not.toHaveBeenCalled();

    finish('report.pdf');
    await waitFor(() => expect(button).not.toBeDisabled());
    expect(button).toHaveTextContent('Download PDF report');
    expect(emitAuditBestEffort).toHaveBeenCalledTimes(1);
  });

  it('names the report, not the decision packet, when the reviewer record is not ready', async () => {
    state.reviewOverlay = 'error';
    renderPage();
    fireEvent.click(await openReview());
    expect(
      screen.getByText('Reviewer record unavailable. The PDF report was not exported.'),
    ).toBeInTheDocument();
  });

  it('reports a failed export and does not record it as exported', async () => {
    vi.mocked(downloadVendorReportPdf).mockRejectedValue(new Error('chunk failed'));
    renderPage();
    fireEvent.click(await openReview());
    expect(
      await screen.findByText('Could not create the PDF report. chunk failed'),
    ).toBeInTheDocument();
    expect(emitAuditBestEffort).not.toHaveBeenCalled();
    // The button is usable again after a failure.
    await waitFor(() => expect(screen.getByTestId('download-vendor-report')).not.toBeDisabled());
  });
});
