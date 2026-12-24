import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { StoredAssessment } from '../lib/vendor/localAssessmentStore';
import {
  APPROVAL_NEEDS_ANSWERS,
  APPROVAL_NEEDS_QUESTIONS,
  APPROVAL_UNLINKED_EVIDENCE,
  APPROVAL_UNVERIFIED_EVIDENCE,
} from '../lib/vendor/assessmentExceptions';

/** #304 third finding: the review page must apply the same Approve rule as the decision API. */

const state = vi.hoisted(() => ({
  uploads: 'off' as 'on' | 'off' | 'unknown',
  assessments: [] as StoredAssessment[],
}));

vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({
    user: { uid: 'reviewer-1' },
    profile: { organizationId: 'org-1', displayName: 'Org Admin', email: 'admin@org.example' },
    loading: false,
  }),
}));
vi.mock('../lib/uploadsSwitch', async (original) => ({
  ...(await original<typeof import('../lib/uploadsSwitch')>()),
  useUploadsSwitchState: () => state.uploads,
}));
vi.mock('../lib/vendor/useOrgAssessments', () => ({
  useOrgAssessments: () => ({
    assessments: state.assessments,
    mode: 'firestore',
    loading: false,
    reviewOverlay: 'ready',
    refreshLocal: vi.fn(),
    retryFirestore: vi.fn(),
  }),
}));
vi.mock('../lib/vendor/useOrgVendors', () => ({ useOrgVendors: () => ({ vendors: [] }) }));
vi.mock('../lib/vendor/orgFrameworkPacks', () => ({
  loadOrgFrameworkPackDefaults: vi.fn(async () => ({})),
}));
vi.mock('../lib/authHeaders', () => ({ authHeaders: vi.fn(async () => ({})) }));
vi.mock('../lib/auditClient', () => ({ emitAuditBestEffort: vi.fn(async () => undefined) }));

import { Assessments } from '../pages/Assessments';

const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true }) }));
const NOTICE = 'answers-only-approval-notice';

async function openReview(extra: Partial<StoredAssessment>) {
  state.assessments = [
    {
      id: 'asm-1',
      vendorId: 'v1',
      vendorName: 'Visible Vendor',
      organizationId: 'org-1',
      frameworkName: 'SOC 2',
      status: 'In Progress',
      progressPct: 100,
      portalOpen: true,
      questions: [{ id: 'q1', question: 'MFA?', required: true }],
      answers: { q1: 'Yes' },
      ...extra,
    } as StoredAssessment,
  ];
  render(
    <MemoryRouter>
      <Assessments />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Review' }));
  // Nothing is selected in advance: the record button is off until an outcome is picked.
  const record = await screen.findByRole('button', { name: 'Record decision' }, { timeout: 8000 });
  expect(record).toBeDisabled();
  for (const name of ['Approve', 'Conditional', 'Remediate', 'Reject']) {
    expect(screen.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'false');
  }
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  return screen.findByRole('button', { name: 'Approve & close' }, { timeout: 8000 });
}

describe('Approve on the review page', () => {
  beforeEach(() => {
    state.uploads = 'off';
    fetchMock.mockClear();
    vi.stubGlobal('fetch', fetchMock);
  });

  it.each([
    ['absent', undefined],
    ['empty', {}],
  ])('uploads off, %s evidence map: says the approval relies on written answers, then sends it', async (_l, map) => {
    const approve = await openReview({ evidenceByQuestion: map });
    expect(screen.getByTestId(NOTICE)).toBeInTheDocument();
    fireEvent.click(approve);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/org/assessment-decision', expect.anything()),
    );
  });

  // Owner decision "Allow written answers" (22 Dec 2026, #73): the same with uploads on.
  it.each(['on', 'unknown'] as const)(
    'uploads %s, absent map: says the approval relies on written answers, then sends it',
    async (uploads) => {
      state.uploads = uploads;
      const approve = await openReview({});
      expect(screen.getByTestId(NOTICE)).toBeInTheDocument();
      expect(screen.getByTestId(NOTICE).textContent).not.toMatch(/uploads are off/i);
      fireEvent.click(approve);
      await waitFor(() =>
        expect(fetchMock).toHaveBeenCalledWith('/api/org/assessment-decision', expect.anything()),
      );
    },
  );

  it('uploads on: a quarantined file on the question blocks, with no notice, and nothing is sent', async () => {
    state.uploads = 'on';
    const approve = await openReview({
      evidenceByQuestion: { q1: [{ storagePath: 'portal/asm-1/bad.pdf', fileName: 'bad.pdf' }] },
      evidenceTrustByStoragePath: { 'portal/asm-1/bad.pdf': 'quarantined' },
    });
    expect(screen.queryByTestId(NOTICE)).toBeNull();
    fireEvent.click(approve);
    expect(await screen.findByText(/quarantined, failed its malware scan/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith('/api/org/assessment-decision', expect.anything());
  });

  it('uploads off: a blank required answer blocks, with no notice', async () => {
    const approve = await openReview({ answers: { q1: '' } });
    expect(screen.queryByTestId(NOTICE)).toBeNull();
    fireEvent.click(approve);
    expect(await screen.findByText(APPROVAL_NEEDS_ANSWERS)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith('/api/org/assessment-decision', expect.anything());
  });

  it('uploads off: a question snapshot without usable questions blocks', async () => {
    const approve = await openReview({ questions: [{ question: 'MFA?', required: true }] as any });
    expect(screen.queryByTestId(NOTICE)).toBeNull();
    fireEvent.click(approve);
    expect(await screen.findByText(APPROVAL_NEEDS_QUESTIONS)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith('/api/org/assessment-decision', expect.anything());
  });

  it('uploads off: a clean file does not hide an unverified one kept from before a rebuild', async () => {
    const approve = await openReview({
      evidenceByQuestion: {
        old_q: [
          { storagePath: 'portal/asm-1/ok.pdf', fileName: 'ok.pdf' },
          { storagePath: 'portal/asm-1/bad.pdf', fileName: 'bad.pdf' },
        ],
      },
      evidenceTrustByStoragePath: { 'portal/asm-1/ok.pdf': 'clean', 'portal/asm-1/bad.pdf': 'quarantined' },
    });
    expect(screen.queryByTestId(NOTICE)).toBeNull();
    fireEvent.click(approve);
    expect(await screen.findByText(APPROVAL_UNLINKED_EVIDENCE)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith('/api/org/assessment-decision', expect.anything());
  });

  it.each([
    ['quarantined', false],
    ['clean', true],
  ])('uploads off: a clean file plus a %s one on a current question, sent: %s', async (second, sent) => {
    const approve = await openReview({
      evidenceByQuestion: {
        q1: [
          { storagePath: 'portal/asm-1/ok.pdf', fileName: 'ok.pdf' },
          { storagePath: 'portal/asm-1/second.pdf', fileName: 'second.pdf' },
        ],
      },
      evidenceTrustByStoragePath: { 'portal/asm-1/ok.pdf': 'clean', 'portal/asm-1/second.pdf': second },
    } as Partial<StoredAssessment>);
    fireEvent.click(approve);
    if (sent) {
      await waitFor(() =>
        expect(fetchMock).toHaveBeenCalledWith('/api/org/assessment-decision', expect.anything()),
      );
    } else {
      expect(await screen.findByText(APPROVAL_UNVERIFIED_EVIDENCE)).toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalledWith('/api/org/assessment-decision', expect.anything());
    }
  });

  // #436 B4: the server counts the flagged answers inside the decision entry.
  it('a hosted decision sends no separate flagged-answers note from the browser', async () => {
    const { emitAuditBestEffort } = await import('../lib/auditClient');
    vi.mocked(emitAuditBestEffort).mockClear();
    const approve = await openReview({});
    fireEvent.click(approve);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/org/assessment-decision', expect.anything()),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(
      vi.mocked(emitAuditBestEffort).mock.calls.filter(([event]) => event.eventType === 'exception.reviewed'),
    ).toEqual([]);
  });

  it('uploads off: a reopened correction can be approved before resubmit while its answers are complete', async () => {
    const approve = await openReview({
      completedAt: '2026-12-01T00:00:00.000Z',
      correctionReopenedAt: '2026-12-02T00:00:00.000Z',
    } as Partial<StoredAssessment>);
    expect(screen.getByTestId(NOTICE)).toBeInTheDocument();
    fireEvent.click(approve);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/org/assessment-decision', expect.anything()),
    );
  });

  it('uploads off: an unverified file kept from before a rebuild blocks', async () => {
    const approve = await openReview({
      evidenceByQuestion: { old_q: [{ storagePath: 'portal/asm-1/bad.pdf', fileName: 'bad.pdf' }] },
    });
    expect(screen.queryByTestId(NOTICE)).toBeNull();
    fireEvent.click(approve);
    expect(await screen.findByText(APPROVAL_UNLINKED_EVIDENCE)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith('/api/org/assessment-decision', expect.anything());
  });

  it('reopening a review starts with no outcome again', async () => {
    await openReview({});
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(screen.getByRole('button', { name: 'Reject & close' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Close review' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    const record = await screen.findByRole('button', { name: 'Record decision' }, { timeout: 8000 });
    expect(record).toBeDisabled();
    expect(record).toHaveAccessibleDescription(/Outcome chosen/);
    expect(screen.getByRole('button', { name: 'Reject' })).toHaveAttribute('aria-pressed', 'false');
  });
});
