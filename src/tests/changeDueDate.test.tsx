import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { AssessmentTrackerTable } from '../components/assessments/AssessmentTrackerTable';
import { ChangeDueDateDialog } from '../components/assessments/ChangeDueDateDialog';
import {
  canChangeDueDate,
  canEmailNewDueDate,
  changeAssessmentDueDate,
  dueDayProblem,
  latestDueDay,
  pendingConfirmedDueDates,
  withConfirmedDueDates,
} from '../lib/vendor/changeDueDate';
import type { StoredAssessment } from '../lib/vendor/localAssessmentStore';

const NOW = new Date('2026-12-23T13:00:00.000Z');

describe('change due date: what the dialog accepts', () => {
  it('accepts today up to one year ahead and names the problem otherwise', () => {
    expect(dueDayProblem('2026-12-24', '2026-12-30', NOW)).toBe('');
    expect(dueDayProblem('2026-12-23', '2026-12-30', NOW)).toBe('The earliest new due date is 2026-12-24.');
    expect(dueDayProblem(latestDueDay(NOW), null, NOW)).toBe('');
    expect(dueDayProblem('', null, NOW)).toBe('Choose a due date.');
    expect(dueDayProblem('2026-12-22', null, NOW)).toBe('The new due date cannot be in the past.');
    expect(dueDayProblem('2027-12-24', null, NOW)).toBe('Choose a due date within the next 12 months.');
    expect(dueDayProblem('2026-12-30', '2026-12-30', NOW)).toBe('This is already the due date.');
  });

  it('is offered only while the vendor still owes the first answer', () => {
    expect(canChangeDueDate({ status: 'Sent' })).toBe(true);
    expect(canChangeDueDate({ status: 'In Progress' })).toBe(true);
    expect(canChangeDueDate({ status: 'Not Started' })).toBe(true);
    expect(canChangeDueDate({ status: 'Under Review' })).toBe(false);
    expect(canChangeDueDate({ status: 'Archived' })).toBe(false);
    expect(canChangeDueDate({ status: 'Sent', archivedAt: '2026-12-20T00:00:00.000Z' })).toBe(false);
    expect(canChangeDueDate({ status: 'Completed' })).toBe(false);
    expect(canChangeDueDate({ status: 'In Progress', submittedAt: 'x' })).toBe(false);
    expect(canChangeDueDate({ status: 'Sent', decisionOutcome: 'approved' })).toBe(false);
  });
});

describe('change due date: saving', () => {
  const ok = (body: unknown) => ({ ok: true, json: async () => body }) as Response;
  const headers = async (extra: Record<string, string>) => extra;

  it('saves first and then asks for the email', async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`save ${String(url)} ${String(init?.body)}`);
      return ok({ ok: true, changed: true, dueDate: '2027-01-15' });
    });
    const notify = vi.fn(async (input: { intentType: string; objectId: string }) => {
      calls.push(`mail ${input.intentType} ${input.objectId}`);
    });
    const result = await changeAssessmentDueDate(
      { assessmentId: 'asm-1', dueDate: '2027-01-15', notifyVendor: true },
      { fetchImpl: fetchImpl as unknown as typeof fetch, headers, notify },
    );
    expect(result).toEqual({ dueDate: '2027-01-15', changed: true, mail: 'sent' });
    expect(calls).toEqual([
      'save /api/org/assessment-due-date {"assessmentId":"asm-1","dueDate":"2027-01-15"}',
      'mail assessment_due_changed asm-1',
    ]);
  });

  it('sends no email when not asked, or when the date did not change', async () => {
    const notify = vi.fn();
    const changed = vi.fn(async () => ok({ changed: true, dueDate: '2027-01-15' }));
    const same = vi.fn(async () => ok({ changed: false, dueDate: '2027-01-15' }));
    expect(
      (await changeAssessmentDueDate(
        { assessmentId: 'a', dueDate: '2027-01-15', notifyVendor: false },
        { fetchImpl: changed as unknown as typeof fetch, headers, notify },
      )).mail,
    ).toBe('skipped');
    expect(
      (await changeAssessmentDueDate(
        { assessmentId: 'a', dueDate: '2027-01-15', notifyVendor: true },
        { fetchImpl: same as unknown as typeof fetch, headers, notify },
      )).mail,
    ).toBe('skipped');
    expect(notify).not.toHaveBeenCalled();
  });

  it('asks for the email again when a repeated save finds the change already recorded', async () => {
    const notify = vi.fn(async () => {});
    const result = await changeAssessmentDueDate(
      { assessmentId: 'a', dueDate: '2027-01-15', notifyVendor: true },
      {
        fetchImpl: (async () => ok({ changed: false, dueDate: '2027-01-15', dueRevision: 1 })) as unknown as typeof fetch,
        headers,
        notify,
      },
    );
    expect(notify).toHaveBeenCalledWith({ intentType: 'assessment_due_changed', objectId: 'a' });
    expect(result).toMatchObject({ changed: false, mail: 'sent' });
  });

  it('keeps the saved date and reports the reason when the email is refused', async () => {
    const result = await changeAssessmentDueDate(
      { assessmentId: 'a', dueDate: '2027-01-15', notifyVendor: true },
      {
        fetchImpl: (async () => ok({ changed: true, dueDate: '2027-01-15' })) as unknown as typeof fetch,
        headers,
        notify: async () => {
          throw new Error('This workspace has reached its email limit for today.');
        },
      },
    );
    expect(result).toMatchObject({ changed: true, mail: 'failed', mailError: 'This workspace has reached its email limit for today.' });
  });

  it('throws the server reason when the date is refused, and asks for no email', async () => {
    const notify = vi.fn();
    await expect(
      changeAssessmentDueDate(
        { assessmentId: 'a', dueDate: '2027-01-15', notifyVendor: true },
        {
          fetchImpl: (async () => ({ ok: false, json: async () => ({ error: 'Assessment not found.' }) })) as unknown as typeof fetch,
          headers,
          notify,
        },
      ),
    ).rejects.toThrow('Assessment not found.');
    expect(notify).not.toHaveBeenCalled();
  });
});

describe('ChangeDueDateDialog', () => {
  const renderDialog = (props: Partial<React.ComponentProps<typeof ChangeDueDateDialog>> = {}) => {
    const onSave = vi.fn();
    const onClose = vi.fn();
    render(
      <ChangeDueDateDialog
        vendorName="Acme"
        currentDay="2026-12-30"
        contactEmail="vera@acme.example"
        invitationSent
        saving={false}
        error=""
        onClose={onClose}
        onSave={onSave}
        {...props}
      />,
    );
    return { onSave, onClose };
  };
  const future = () => new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);

  it('shows the current date and saves the chosen day with the email ticked by default', () => {
    const { onSave } = renderDialog();
    expect(screen.getByText(/currently due Dec 30, 2026/)).toBeTruthy();
    expect(screen.getByText('Goes to vera@acme.example.')).toBeTruthy();
    const day = future();
    fireEvent.change(screen.getByLabelText('New due date'), { target: { value: day } });
    fireEvent.click(screen.getByRole('button', { name: 'Save due date' }));
    expect(onSave).toHaveBeenCalledWith({ dueDate: day, notifyVendor: true });
  });

  it('does not save without a date or with a past date, and says why', () => {
    const { onSave } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Save due date' }));
    expect(screen.getByRole('alert').textContent).toBe('Choose a due date.');
    fireEvent.change(screen.getByLabelText('New due date'), { target: { value: '2020-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save due date' }));
    expect(screen.getByRole('alert').textContent).toBe('The new due date cannot be in the past.');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('cannot email a vendor without a contact and saves without it', () => {
    const { onSave } = renderDialog({ contactEmail: '' });
    const box = screen.getByRole('checkbox') as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(false);
    const day = future();
    fireEvent.change(screen.getByLabelText('New due date'), { target: { value: day } });
    fireEvent.click(screen.getByRole('button', { name: 'Save due date' }));
    expect(onSave).toHaveBeenCalledWith({ dueDate: day, notifyVendor: false });
  });

  it('offers no email while the vendor has not received the invitation', () => {
    const { onSave } = renderDialog({ invitationSent: false });
    const box = screen.getByRole('checkbox') as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(false);
    expect(screen.getByText(/has not received the invitation yet/)).toBeTruthy();
    const day = future();
    fireEvent.change(screen.getByLabelText('New due date'), { target: { value: day } });
    fireEvent.click(screen.getByRole('button', { name: 'Save due date' }));
    expect(onSave).toHaveBeenCalledWith({ dueDate: day, notifyVendor: false });
    expect(canEmailNewDueDate({ status: 'Sent', sentAt: '2026-12-01T00:00:00.000Z' })).toBe(true);
    expect(canEmailNewDueDate({ status: 'Not Started' })).toBe(false);
    expect(canEmailNewDueDate({ status: 'Sent' })).toBe(false);
  });

  it('shows the server error and blocks a second save while saving', () => {
    renderDialog({ error: 'Assessment not found.', saving: true });
    expect(screen.getByRole('alert').textContent).toBe('Assessment not found.');
    expect((screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('assessment list: change due date action', () => {
  const row = (extra: Partial<StoredAssessment>) =>
    ({ id: 'a1', vendorId: 'v1', vendorName: 'Acme', frameworkName: 'SOC 2', status: 'Sent', progressPct: 0, ...extra }) as StoredAssessment;
  const renderTable = (rows: StoredAssessment[], onChangeDueDate?: (a: StoredAssessment) => void, local = false) => {
    const onReview = vi.fn();
    render(
      <MemoryRouter>
        <AssessmentTrackerTable
          search=""
          onSearchChange={() => {}}
          vendorFilter="all"
          onVendorFilterChange={() => {}}
          vendorOptions={[]}
          onClearVendorFilter={() => {}}
          loading={false}
          filtered={rows}
          assessmentsCount={rows.length}
          reminderState={{}}
          isLocalAssessment={() => local}
          onOpenPortalLink={() => {}}
          onSendReminder={() => {}}
          onChangeDueDate={onChangeDueDate}
          onReview={onReview}
          onCreateNew={() => {}}
        />
      </MemoryRouter>,
    );
    return { onReview };
  };

  it('opens the dialog for an open assessment without opening the review', () => {
    const onChange = vi.fn();
    const open = row({});
    const { onReview } = renderTable([open], onChange);
    fireEvent.click(screen.getByRole('button', { name: 'Change due date for Acme' }));
    expect(onChange).toHaveBeenCalledWith(open);
    expect(onReview).not.toHaveBeenCalled();
  });

  it('is not shown for a submitted or closed assessment, a local one, or when the page gives no handler', () => {
    renderTable([row({ status: 'Under Review' }), row({ id: 'a2', status: 'Completed' })], vi.fn());
    expect(screen.queryByRole('button', { name: /Change due date/ })).toBeNull();
  });

  it('is not shown for a local assessment', () => {
    renderTable([row({})], vi.fn(), true);
    expect(screen.queryByRole('button', { name: /Change due date/ })).toBeNull();
  });

  it('is not shown when the page gives no handler', () => {
    renderTable([row({})]);
    expect(screen.queryByRole('button', { name: /Change due date/ })).toBeNull();
  });
});

describe('a confirmed due date shows before the live list catches up', () => {
  const row = (id: string, dueDate: string) => ({ id, dueDate, dueAt: `${dueDate}T12:00:00.000Z`, vendorName: id });

  it('lays the confirmed day over the row that still carries the day seen at save time', () => {
    const live = [row('a1', '2027-01-08'), row('a2', '2027-01-08')];
    const shown = withConfirmedDueDates(live, { a1: { dueDate: '2027-02-03', seenDay: '2027-01-08' } });
    expect(shown[0]).toMatchObject({ id: 'a1', dueDate: '2027-02-03', dueAt: '2027-02-03T12:00:00.000Z', vendorName: 'a1' });
    // Other rows and the live objects themselves are untouched.
    expect(shown[1]).toBe(live[1]);
    expect(live[0].dueDate).toBe('2027-01-08');
  });

  it('returns the live list itself when nothing is confirmed', () => {
    const live = [row('a1', '2027-01-08')];
    expect(withConfirmedDueDates(live, {})).toBe(live);
  });

  it('lets the live list win as soon as it moves, to the confirmed day or to any other', () => {
    const confirmed = { a1: { dueDate: '2027-02-03', seenDay: '2027-01-08' } };
    const caughtUp = [row('a1', '2027-02-03')];
    expect(withConfirmedDueDates(caughtUp, confirmed)[0]).toBe(caughtUp[0]);
    expect(pendingConfirmedDueDates(caughtUp, confirmed)).toEqual({});
    // A teammate saved a later change in the meantime: that day shows, not ours.
    const movedOn = [row('a1', '2027-03-01')];
    expect(withConfirmedDueDates(movedOn, confirmed)[0].dueDate).toBe('2027-03-01');
    expect(pendingConfirmedDueDates(movedOn, confirmed)).toEqual({});
  });

  it('keeps a confirmed day while the list lags, and drops it when the row is gone', () => {
    const confirmed = { a1: { dueDate: '2027-02-03', seenDay: '2027-01-08' } };
    expect(pendingConfirmedDueDates([row('a1', '2027-01-08')], confirmed)).toBe(confirmed);
    expect(pendingConfirmedDueDates([], confirmed)).toEqual({});
  });

  it('reads a row that only has dueAt, and ignores a malformed confirmed day', () => {
    const live = [{ id: 'a1', dueAt: '2027-01-08T12:00:00.000Z' }];
    expect(withConfirmedDueDates(live, { a1: { dueDate: '2027-02-03', seenDay: '2027-01-08' } })[0]).toMatchObject({
      dueDate: '2027-02-03',
    });
    expect(withConfirmedDueDates(live, { a1: { dueDate: 'soon', seenDay: '2027-01-08' } })[0]).toBe(live[0]);
  });
});
