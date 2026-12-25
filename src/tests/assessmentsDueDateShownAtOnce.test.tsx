import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { StoredAssessment } from '../lib/vendor/localAssessmentStore';

// The live list is frozen here on purpose: it never delivers the saved date
// unless the test moves it, which is the lag a customer can meet.
const state = vi.hoisted(() => ({ assessments: [] as StoredAssessment[] }));

vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({
    user: { uid: 'admin-1' },
    profile: { organizationId: 'org-1', displayName: 'Org Admin', email: 'admin@org.example' },
    loading: false,
  }),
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

vi.mock('../lib/vendor/useOrgVendors', () => ({
  useOrgVendors: () => ({ vendors: [] }),
}));

vi.mock('../lib/vendor/orgFrameworkPacks', () => ({
  loadOrgFrameworkPackDefaults: vi.fn(async () => ({})),
}));

const save = vi.hoisted(() => vi.fn());
vi.mock('../lib/vendor/changeDueDate', async () => {
  const actual = await vi.importActual<typeof import('../lib/vendor/changeDueDate')>(
    '../lib/vendor/changeDueDate',
  );
  return { ...actual, changeAssessmentDueDate: save };
});

import { Assessments } from '../pages/Assessments';
import { earliestDueDay } from '../lib/vendor/changeDueDate';

const DAY_MS = 86_400_000;
const dayFromNow = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10);
const oldDay = dayFromNow(14);
const newDay = dayFromNow(40);
const laterDay = dayFromNow(60);

function sent(dueDate: string): StoredAssessment {
  return {
    id: 'asm-1',
    vendorId: 'v1',
    vendorName: 'Lagging Vendor',
    organizationId: 'org-1',
    frameworkName: 'SOC 2',
    status: 'Sent',
    sentAt: '2026-12-20T12:00:00.000Z',
    progressPct: 0,
    portalOpen: true,
    dueDate,
    dueAt: `${dueDate}T12:00:00.000Z`,
    questions: [{ id: 'q1', question: 'MFA?', required: true }],
  } as StoredAssessment;
}

const page = () => (
  <MemoryRouter>
    <Assessments />
  </MemoryRouter>
);
const vendorRow = () => screen.getAllByRole('row').find((r) => within(r).queryByText('Lagging Vendor'))!;

describe('a saved due date shows in the list before the live list delivers it', () => {
  beforeEach(() => {
    state.assessments = [sent(oldDay)];
    save.mockReset();
    save.mockResolvedValue({ dueDate: newDay, changed: true, mail: 'skipped' });
  });

  async function saveNewDay() {
    fireEvent.click(screen.getByRole('button', { name: 'Change due date for Lagging Vendor' }));
    fireEvent.change(screen.getByLabelText('New due date'), { target: { value: newDay } });
    fireEvent.click(screen.getByRole('button', { name: 'Save due date' }));
    await waitFor(() => expect(screen.queryByTestId('change-due-date-dialog')).not.toBeInTheDocument());
  }

  it('shows the confirmed day at once, although the live list still holds the old one', async () => {
    expect(newDay >= earliestDueDay()).toBe(true);
    render(page());
    expect(vendorRow()).toHaveTextContent(`Due ${oldDay}`);
    await saveNewDay();
    expect(save).toHaveBeenCalledWith({ assessmentId: 'asm-1', dueDate: newDay, notifyVendor: false });
    expect(state.assessments[0].dueDate).toBe(oldDay);
    expect(vendorRow()).toHaveTextContent(`Due ${newDay}`);
    expect(vendorRow()).not.toHaveTextContent(`Due ${oldDay}`);
  });

  it('gives way to the live list when it arrives, also with a different day', async () => {
    const view = render(page());
    await saveNewDay();
    expect(vendorRow()).toHaveTextContent(`Due ${newDay}`);
    // A teammate's later change reaches the live list: that day shows, not the one saved here.
    state.assessments = [sent(laterDay)];
    view.rerender(page());
    await waitFor(() => expect(vendorRow()).toHaveTextContent(`Due ${laterDay}`));
    // And the old overlay does not come back if the list returns to the earlier day.
    state.assessments = [sent(oldDay)];
    view.rerender(page());
    await waitFor(() => expect(vendorRow()).toHaveTextContent(`Due ${oldDay}`));
  });

  it('does not bring the saved day back when the live list was faster than the answer', async () => {
    let answer: (value: unknown) => void = () => {};
    save.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const view = render(page());
    fireEvent.click(screen.getByRole('button', { name: 'Change due date for Lagging Vendor' }));
    fireEvent.change(screen.getByLabelText('New due date'), { target: { value: newDay } });
    fireEvent.click(screen.getByRole('button', { name: 'Save due date' }));
    // The live list delivers the new day while the save is still unanswered.
    state.assessments = [sent(newDay)];
    view.rerender(page());
    answer({ dueDate: newDay, changed: true, mail: 'skipped' });
    await waitFor(() => expect(screen.queryByTestId('change-due-date-dialog')).not.toBeInTheDocument());
    expect(vendorRow()).toHaveTextContent(`Due ${newDay}`);
    // Later the day is set back elsewhere: the list's own day shows, not the one saved here.
    state.assessments = [sent(oldDay)];
    view.rerender(page());
    await waitFor(() => expect(vendorRow()).toHaveTextContent(`Due ${oldDay}`));
    expect(vendorRow()).not.toHaveTextContent(`Due ${newDay}`);
  });

  it('keeps the old day when the save fails', async () => {
    save.mockRejectedValue(new Error('The due date could not be changed.'));
    render(page());
    fireEvent.click(screen.getByRole('button', { name: 'Change due date for Lagging Vendor' }));
    fireEvent.change(screen.getByLabelText('New due date'), { target: { value: newDay } });
    fireEvent.click(screen.getByRole('button', { name: 'Save due date' }));
    expect(await screen.findByText('The due date could not be changed.')).toBeInTheDocument();
    expect(vendorRow()).toHaveTextContent(`Due ${oldDay}`);
  });
});
