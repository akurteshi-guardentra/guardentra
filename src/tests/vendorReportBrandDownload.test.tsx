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

vi.mock('../lib/featureFlags', async (original) => {
  const actual = await original<typeof import('../lib/featureFlags')>();
  return { ...actual, FEATURES: { ...actual.FEATURES, partnerWorkspaces: true } };
});

vi.mock('../lib/partner/partnerClient', async (original) => {
  const actual = await original<typeof import('../lib/partner/partnerClient')>();
  return { ...actual, fetchReportBrand: vi.fn(), loadWorkspaceList: vi.fn(async () => []) };
});

import { fetchReportBrand, REPORT_BRAND_LOAD_ERROR } from '../lib/partner/partnerClient';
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

describe("a partner's brand on the downloaded report", () => {
  beforeEach(() => {
    state.orgId = 'org-1';
    state.reviewOverlay = 'ready';
    state.assessments = [row()];
    vi.mocked(downloadVendorReportPdf).mockReset();
    vi.mocked(downloadVendorReportPdf).mockResolvedValue('report.pdf');
    vi.mocked(emitAuditBestEffort).mockClear();
    vi.mocked(fetchReportBrand).mockReset();
  });

  it("asks for the brand of the assessment's organization and passes it to the report", async () => {
    const brand = { mode: 'whitelabel' as const, partnerName: 'Northwind MSP' };
    vi.mocked(fetchReportBrand).mockResolvedValue(brand);
    renderPage();
    fireEvent.click(await openReview());
    await waitFor(() => expect(downloadVendorReportPdf).toHaveBeenCalledTimes(1));
    expect(fetchReportBrand).toHaveBeenCalledWith('org-1');
    expect(vi.mocked(downloadVendorReportPdf).mock.calls[0][0].brand).toEqual(brand);
  });

  it('no partner brand: the report is made as before', async () => {
    vi.mocked(fetchReportBrand).mockResolvedValue(null);
    renderPage();
    fireEvent.click(await openReview());
    await waitFor(() => expect(downloadVendorReportPdf).toHaveBeenCalledTimes(1));
    expect(vi.mocked(downloadVendorReportPdf).mock.calls[0][0].brand).toBeNull();
  });

  it('makes no report and records no export when the brand cannot be checked', async () => {
    vi.mocked(fetchReportBrand).mockRejectedValue(new Error(REPORT_BRAND_LOAD_ERROR));
    renderPage();
    const button = await openReview();
    fireEvent.click(button);
    await screen.findByText(new RegExp(REPORT_BRAND_LOAD_ERROR.slice(0, 40)));
    expect(downloadVendorReportPdf).not.toHaveBeenCalled();
    expect(emitAuditBestEffort).not.toHaveBeenCalled();
    await waitFor(() => expect(button).not.toBeDisabled());
  });
});
