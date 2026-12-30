import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import * as firestore from 'firebase/firestore';
import { ExecutiveReports, REPORT_READ_LIMIT } from '../pages/ExecutiveReports';
import { downloadExecutiveReportPdf } from '../lib/reports/executiveReportPdf';
import { fetchReportBrand } from '../lib/partner/partnerClient';

const flags = vi.hoisted(() => ({ allPlans: false, partners: false }));

vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({
    user: { uid: 'u1', email: 'ada@example.com' },
    profile: { organizationId: 'org-1', displayName: 'Ada Admin', role: 'admin' },
    loading: false,
  }),
}));

vi.mock('../lib/featureFlags', async (original) => {
  const real = await original<typeof import('../lib/featureFlags')>();
  return {
    ...real,
    FEATURES: new Proxy(real.FEATURES, {
      get: (target, key) =>
        key === 'reportsAllPlans' ? flags.allPlans : key === 'partnerWorkspaces' ? flags.partners : target[key as keyof typeof target],
    }),
  };
});

vi.mock('../lib/partner/partnerClient', () => ({ fetchReportBrand: vi.fn(async () => null) }));

vi.mock('../lib/reports/executiveReportPdf', () => ({
  downloadExecutiveReportPdf: vi.fn(async () => 'report.pdf'),
  downloadAnalyticsCsv: vi.fn(() => 'data.csv'),
}));

const recent = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();

const vendorRows = [
  { id: 'v1', name: 'Alpha Cloud', category: 'SaaS', criticality: 'Critical', status: 'Active', residualRiskLevel: 'High', createdAt: recent(10) },
  { id: 'v2', name: 'Beta Pay', category: 'Payroll', criticality: 'High', status: 'Active', createdAt: recent(200) },
];
const assessmentRows = [
  { id: 'a1', vendorId: 'v1', vendorName: 'Alpha Cloud', status: 'Completed', sentAt: recent(20), completedAt: recent(12), submittedSnapshot: { submittedAt: recent(15) }, decisionOutcome: 'conditional', decidedAt: recent(12), portalOpen: false },
  { id: 'a2', vendorId: 'v2', vendorName: 'Beta Pay', status: 'Sent', sentAt: recent(30), dueAt: recent(5), portalOpen: true },
];

function snap(rows: Record<string, unknown>[]) {
  return { size: rows.length, empty: rows.length === 0, docs: rows.map((r) => ({ id: r.id as string, data: () => r })) };
}

function mockData(org: Record<string, unknown>, vendors = vendorRows, assessments = assessmentRows) {
  vi.mocked(firestore.collection).mockImplementation(((_db: unknown, name: string) => ({ name })) as never);
  vi.mocked(firestore.query).mockImplementation(((ref: unknown) => ref) as never);
  vi.mocked(firestore.getDocs).mockImplementation((async (ref: { name: string }) =>
    snap(ref.name === 'vendors' ? vendors : assessments)) as never);
  vi.mocked(firestore.getDoc).mockResolvedValue({ exists: () => true, data: () => org } as never);
}

function open() {
  return render(
    <MemoryRouter>
      <ExecutiveReports />
    </MemoryRouter>,
  );
}

describe('Reports page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    flags.allPlans = false;
    flags.partners = false;
  });

  it('shows the numbers and the lists to a Business workspace', async () => {
    mockData({ name: 'Acme Ltd', planId: 'business', subscriptionStatus: 'active' });
    open();
    await waitFor(() => expect(screen.getByTestId('reports-coverage')).toHaveTextContent('50%'));
    expect(screen.getByTestId('reports-high-risk')).toHaveTextContent('1');
    expect(screen.getByTestId('reports-time-to-answer')).toHaveTextContent('5 days');
    expect(screen.getByTestId('reports-time-to-decide')).toHaveTextContent('3 days');
    expect(within(screen.getByTestId('reports-summary')).getByText(/1 of 2 active vendors have a recorded review result/)).toBeInTheDocument();
    expect(within(screen.getByTestId('reports-open')).getByText('Beta Pay')).toBeInTheDocument();
    expect(within(screen.getByTestId('reports-open')).getByText('5 days late')).toBeInTheDocument();
    expect(within(screen.getByTestId('reports-high-risk-list')).getByText('Alpha Cloud')).toBeInTheDocument();
    expect(within(screen.getByTestId('reports-outcomes')).getByText('Approved with conditions')).toBeInTheDocument();
    expect(screen.getByTestId('reports-trend-table')).toBeInTheDocument();
  });

  it('changes the period', async () => {
    mockData({ planId: 'business', subscriptionStatus: 'active' });
    open();
    await screen.findByTestId('reports-period');
    expect(within(screen.getByTestId('reports-period')).getByText('Last 90 days')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Last 12 months' }));
    expect(screen.getByRole('button', { name: 'Last 12 months' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(screen.getByTestId('reports-period')).getByText('Compared with the 365 days before.')).toBeInTheDocument();
    expect(within(screen.getByTestId('reports-trend-table')).getAllByRole('row')).toHaveLength(13);
  });

  it('downloads the executive report with the workspace name', async () => {
    mockData({ name: 'Acme Ltd', planId: 'enterprise', subscriptionStatus: 'active' });
    open();
    fireEvent.click(await screen.findByTestId('reports-download-pdf'));
    await waitFor(() => expect(downloadExecutiveReportPdf).toHaveBeenCalledTimes(1));
    expect(vi.mocked(downloadExecutiveReportPdf).mock.calls[0][0]).toMatchObject({
      organizationName: 'Acme Ltd',
      preparedBy: 'Ada Admin',
      incomplete: false,
    });
    expect(await screen.findByText('Report downloaded.')).toBeInTheDocument();
  });

  it('does not ask for a partner style where partner workspaces are off', async () => {
    mockData({ name: 'Acme Ltd', planId: 'enterprise', subscriptionStatus: 'active' });
    open();
    fireEvent.click(await screen.findByTestId('reports-download-pdf'));
    await waitFor(() => expect(downloadExecutiveReportPdf).toHaveBeenCalledTimes(1));
    expect(fetchReportBrand).not.toHaveBeenCalled();
    expect(vi.mocked(downloadExecutiveReportPdf).mock.calls[0][0].brand).toBeNull();
  });

  it('puts the partner style of this workspace on the report', async () => {
    flags.partners = true;
    const brand = { mode: 'whitelabel' as const, partnerName: 'Northwind MSP' };
    vi.mocked(fetchReportBrand).mockResolvedValueOnce(brand);
    mockData({ name: 'Acme Ltd', planId: 'enterprise', subscriptionStatus: 'active' });
    open();
    fireEvent.click(await screen.findByTestId('reports-download-pdf'));
    await waitFor(() => expect(downloadExecutiveReportPdf).toHaveBeenCalledTimes(1));
    expect(fetchReportBrand).toHaveBeenCalledWith('org-1');
    expect(vi.mocked(downloadExecutiveReportPdf).mock.calls[0][0].brand).toEqual(brand);
  });

  it('makes no report when the partner style cannot be checked', async () => {
    flags.partners = true;
    vi.mocked(fetchReportBrand).mockRejectedValueOnce(new Error('offline'));
    mockData({ name: 'Acme Ltd', planId: 'enterprise', subscriptionStatus: 'active' });
    open();
    fireEvent.click(await screen.findByTestId('reports-download-pdf'));
    expect(await screen.findByText('Could not create the report. Please try again.')).toBeInTheDocument();
    expect(downloadExecutiveReportPdf).not.toHaveBeenCalled();
    expect(screen.getByTestId('reports-download-pdf')).toBeEnabled();
  });

  it('shows a smaller plan what reports are, without numbers or downloads', async () => {
    mockData({ planId: 'starter', subscriptionStatus: 'active' });
    open();
    expect(await screen.findByTestId('reports-plan-notice')).toHaveTextContent('Reports come with the Business plan');
    expect(screen.queryByTestId('reports-coverage')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reports-download-pdf')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See plans' })).toHaveAttribute('href', '/pricing');
  });

  it('shows every plan the page where the all-plans switch is on', async () => {
    flags.allPlans = true;
    mockData({ planId: 'starter' });
    open();
    expect(await screen.findByTestId('reports-coverage')).toBeInTheDocument();
  });

  it('warns when the read was cut off and passes that on to the report', async () => {
    mockData({ planId: 'business', subscriptionStatus: 'active' });
    vi.mocked(firestore.getDocs).mockImplementation((async (ref: { name: string }) => ({
      ...snap(ref.name === 'vendors' ? vendorRows : assessmentRows),
      size: ref.name === 'vendors' ? vendorRows.length : REPORT_READ_LIMIT,
    })) as never);
    open();
    expect(await screen.findByText(/more records than one report reads/)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('reports-download-pdf'));
    await waitFor(() => expect(downloadExecutiveReportPdf).toHaveBeenCalledTimes(1));
    const input = vi.mocked(downloadExecutiveReportPdf).mock.calls[0][0];
    expect(input.incomplete).toBe(true);
    expect(input.analytics.vendors.reviewOverdue).toBeNull();
  });

  it('does not read the rows of a workspace whose plan has no reports', async () => {
    mockData({ planId: 'starter', subscriptionStatus: 'active' });
    open();
    await screen.findByTestId('reports-plan-notice');
    expect(firestore.getDocs).not.toHaveBeenCalled();
  });

  it('says so when there is nothing to report', async () => {
    mockData({ planId: 'business', subscriptionStatus: 'active' }, [], []);
    open();
    expect(await screen.findByText('Nothing to report yet')).toBeInTheDocument();
  });

  it('shows an error and no numbers when the read fails', async () => {
    mockData({ planId: 'business', subscriptionStatus: 'active' });
    vi.mocked(firestore.getDocs).mockRejectedValue(new Error('offline'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded');
    expect(screen.queryByTestId('reports-coverage')).not.toBeInTheDocument();
    spy.mockRestore();
  });
});
