import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import * as firestore from 'firebase/firestore';
import { ExecutiveReports, REPORT_LOAD_TIMEOUT_MS, REPORT_READ_LIMIT, REPORT_RETRY_WAITS_MS } from '../pages/ExecutiveReports';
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
  vi.mocked(firestore.getDocsFromServer).mockImplementation((async (ref: { name: string }) =>
    snap(ref.name === 'vendors' ? vendors : assessments)) as never);
  vi.mocked(firestore.getDocFromServer).mockResolvedValue({ exists: () => true, data: () => org } as never);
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
    vi.mocked(firestore.getDocsFromServer).mockImplementation((async (ref: { name: string }) => ({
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
    expect(firestore.getDocsFromServer).not.toHaveBeenCalled();
  });

  it('says so when there is nothing to report', async () => {
    mockData({ planId: 'business', subscriptionStatus: 'active' }, [], []);
    open();
    expect(await screen.findByText('Nothing to report yet')).toBeInTheDocument();
  });

  it('shows an error and no numbers when the read fails', async () => {
    mockData({ planId: 'business', subscriptionStatus: 'active' });
    vi.mocked(firestore.getDocsFromServer).mockRejectedValue(new Error('offline'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded');
    expect(screen.queryByTestId('reports-coverage')).not.toBeInTheDocument();
    spy.mockRestore();
  });

  it('reads from the server only, never from what the browser remembers', async () => {
    mockData({ planId: 'business', subscriptionStatus: 'active' });
    open();
    await screen.findByTestId('reports-coverage');
    expect(firestore.getDocFromServer).toHaveBeenCalledTimes(1);
    expect(firestore.getDocsFromServer).toHaveBeenCalledTimes(2);
    expect(firestore.getDoc).not.toHaveBeenCalled();
    expect(firestore.getDocs).not.toHaveBeenCalled();
  });

  it('stops waiting and says so when the server does not answer, and a late answer changes nothing on screen', async () => {
    vi.useFakeTimers();
    try {
      mockData({ planId: 'business', subscriptionStatus: 'active' });
      let answer: (value: unknown) => void = () => {};
      vi.mocked(firestore.getDocFromServer).mockReturnValue(new Promise((resolve) => { answer = resolve; }) as never);
      open();
      await act(async () => { await vi.advanceTimersByTimeAsync(REPORT_LOAD_TIMEOUT_MS - 1000); });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      expect(screen.getByRole('alert')).toHaveTextContent('could not be loaded');
      expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
      await act(async () => {
        answer({ exists: () => true, data: () => ({ planId: 'business', subscriptionStatus: 'active' }) });
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(screen.queryByTestId('reports-coverage')).not.toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent('could not be loaded');
    } finally {
      vi.useRealTimers();
    }
  });

  it('repeats a read the server refused as "not reachable", so one click is enough when the connection is back', async () => {
    vi.useFakeTimers();
    try {
      mockData({ planId: 'business', subscriptionStatus: 'active' });
      const unreachable = Object.assign(new Error('offline'), { code: 'unavailable' });
      vi.mocked(firestore.getDocFromServer)
        .mockRejectedValueOnce(unreachable)
        .mockResolvedValue({ exists: () => true, data: () => ({ planId: 'business', subscriptionStatus: 'active' }) } as never);
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      open();
      await act(async () => { await vi.advanceTimersByTimeAsync(REPORT_RETRY_WAITS_MS[0] + 100); });
      expect(screen.getByTestId('reports-coverage')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(firestore.getDocFromServer).toHaveBeenCalledTimes(2);
      spy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives up with the error after the repeats, and does not repeat other failures', async () => {
    vi.useFakeTimers();
    try {
      mockData({ planId: 'business', subscriptionStatus: 'active' });
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.mocked(firestore.getDocFromServer).mockRejectedValue(Object.assign(new Error('offline'), { code: 'unavailable' }));
      const first = open();
      await act(async () => { await vi.advanceTimersByTimeAsync(REPORT_RETRY_WAITS_MS.reduce((a, b) => a + b, 0) + 100); });
      expect(screen.getByRole('alert')).toHaveTextContent('could not be loaded');
      expect(firestore.getDocFromServer).toHaveBeenCalledTimes(REPORT_RETRY_WAITS_MS.length + 1);
      first.unmount();

      vi.mocked(firestore.getDocFromServer).mockClear();
      vi.mocked(firestore.getDocFromServer).mockRejectedValue(Object.assign(new Error('no'), { code: 'permission-denied' }));
      open();
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      expect(screen.getByRole('alert')).toHaveTextContent('could not be loaded');
      expect(firestore.getDocFromServer).toHaveBeenCalledTimes(1);
      spy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('repeats a refused list read too, and shows the numbers when it then answers', async () => {
    vi.useFakeTimers();
    try {
      mockData({ planId: 'business', subscriptionStatus: 'active' });
      const answer = vi.mocked(firestore.getDocsFromServer).getMockImplementation()!;
      let refused = 0;
      vi.mocked(firestore.getDocsFromServer).mockImplementation(((ref: never) => {
        if (refused < 3) {
          refused += 1;
          return Promise.reject(Object.assign(new Error('offline'), { code: 'unavailable' }));
        }
        return answer(ref);
      }) as never);
      open();
      await act(async () => { await vi.advanceTimersByTimeAsync(REPORT_RETRY_WAITS_MS[0] + REPORT_RETRY_WAITS_MS[1] + 100); });
      expect(screen.getByTestId('reports-coverage')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends no further read once the page was left while it waited to repeat one', async () => {
    vi.useFakeTimers();
    try {
      mockData({ planId: 'business', subscriptionStatus: 'active' });
      vi.mocked(firestore.getDocFromServer).mockRejectedValue(Object.assign(new Error('offline'), { code: 'unavailable' }));
      const page = open();
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(firestore.getDocFromServer).toHaveBeenCalledTimes(1);
      page.unmount();
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(firestore.getDocFromServer).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives each of the two steps its own waiting time', async () => {
    vi.useFakeTimers();
    try {
      mockData({ planId: 'business', subscriptionStatus: 'active' });
      const orgAnswer = { exists: () => true, data: () => ({ planId: 'business', subscriptionStatus: 'active' }) };
      vi.mocked(firestore.getDocFromServer).mockImplementation((() =>
        new Promise((resolve) => { setTimeout(() => resolve(orgAnswer), REPORT_LOAD_TIMEOUT_MS - 5000); })) as never);
      const lists = vi.mocked(firestore.getDocsFromServer).getMockImplementation()!;
      vi.mocked(firestore.getDocsFromServer).mockImplementation(((ref: never) =>
        new Promise((resolve) => { setTimeout(() => resolve(lists(ref)), REPORT_LOAD_TIMEOUT_MS - 5000); })) as never);
      open();
      await act(async () => { await vi.advanceTimersByTimeAsync(2 * (REPORT_LOAD_TIMEOUT_MS - 5000) + 100); });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByTestId('reports-coverage')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves no timer and sends no read once the page was left while both lists waited to be repeated', async () => {
    vi.useFakeTimers();
    try {
      mockData({ planId: 'business', subscriptionStatus: 'active' });
      vi.mocked(firestore.getDocsFromServer).mockRejectedValue(Object.assign(new Error('offline'), { code: 'unavailable' }));
      const page = open();
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(firestore.getDocsFromServer).toHaveBeenCalledTimes(2);
      page.unmount();
      expect(vi.getTimerCount()).toBe(0);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(firestore.getDocsFromServer).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
