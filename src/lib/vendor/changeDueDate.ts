/**
 * Browser side of "Change due date" (#436 B1). The server validates and
 * records the change (server/lib/assessmentDueDate.ts); the helpers here only
 * decide what the dialog offers and call the two routes.
 */
import { authHeaders } from '../authHeaders';
import { sendNotificationIntent } from '../notifications';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** Same limit as the server (MAX_DUE_DAYS_AHEAD). */
export const MAX_DUE_DAYS_AHEAD = 365;

/** Today as a UTC calendar day, the day the server compares against. */
export function todayUtcDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** The first day the server accepts: tomorrow on the UTC calendar. */
export function earliestDueDay(now: Date = new Date()): string {
  return new Date(Date.parse(`${todayUtcDay(now)}T12:00:00.000Z`) + DAY_MS).toISOString().slice(0, 10);
}

/** The new-date email is only for a vendor that already received the invitation. */
export function canEmailNewDueDate(a: { status?: string; sentAt?: unknown }): boolean {
  return a.status !== 'Not Started' && Boolean(a.sentAt);
}

export function latestDueDay(now: Date = new Date()): string {
  return new Date(Date.parse(`${todayUtcDay(now)}T12:00:00.000Z`) + MAX_DUE_DAYS_AHEAD * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** Why this day cannot be saved, or '' when it can. */
export function dueDayProblem(day: string, currentDay: string | null, now: Date = new Date()): string {
  if (!DAY_RE.test(day)) return 'Choose a due date.';
  if (day < todayUtcDay(now)) return 'The new due date cannot be in the past.';
  if (day < earliestDueDay(now)) return `The earliest new due date is ${earliestDueDay(now)}.`;
  if (day > latestDueDay(now)) return 'Choose a due date within the next 12 months.';
  if (currentDay && day === currentDay) return 'This is already the due date.';
  return '';
}

/** The due date can move only while the vendor still owes the first answer. */
export function canChangeDueDate(a: {
  status?: string;
  submittedAt?: unknown;
  completedAt?: unknown;
  decidedAt?: unknown;
  decisionOutcome?: unknown;
  archivedAt?: unknown;
}): boolean {
  if (a.status === 'Completed' || a.status === 'Under Review' || a.status === 'Archived') return false;
  return !(a.submittedAt || a.completedAt || a.decidedAt || a.decisionOutcome || a.archivedAt);
}

export type DueDateChangeResult = {
  dueDate: string;
  changed: boolean;
  /** 'sent' queued, 'skipped' not asked for or nothing changed, 'failed' with the reason in mailError. */
  mail: 'sent' | 'skipped' | 'failed';
  mailError?: string;
};

type Deps = {
  fetchImpl?: typeof fetch;
  headers?: (extra: Record<string, string>) => Promise<Record<string, string>>;
  notify?: typeof sendNotificationIntent;
};

/**
 * Saves the new date, then (if asked) emails it to the vendor. A failed email
 * does not undo the saved date: the result says so and the caller tells the user.
 */
export async function changeAssessmentDueDate(
  input: { assessmentId: string; dueDate: string; notifyVendor: boolean },
  deps: Deps = {},
): Promise<DueDateChangeResult> {
  const fetchImpl = deps.fetchImpl || fetch;
  const headers = deps.headers || ((extra) => authHeaders(extra) as Promise<Record<string, string>>);
  const notify = deps.notify || sendNotificationIntent;
  const response = await fetchImpl('/api/org/assessment-due-date', {
    method: 'POST',
    headers: await headers({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ assessmentId: input.assessmentId, dueDate: input.dueDate }),
  });
  const body = (await response.json().catch(() => ({}))) as {
    error?: string;
    dueDate?: string;
    changed?: boolean;
    dueRevision?: number;
  };
  if (!response.ok) throw new Error(body.error || 'The due date could not be changed.');
  const changed = body.changed === true;
  const result: DueDateChangeResult = { dueDate: body.dueDate || input.dueDate, changed, mail: 'skipped' };
  // "Not changed" with a recorded revision and the day that was asked for is a
  // repeat of a save whose answer was lost. The email may not have gone out
  // then; asking again is safe, because the server queues it once per change.
  const repeatOfSavedChange =
    !changed && body.dueDate === input.dueDate && typeof body.dueRevision === 'number' && body.dueRevision >= 1;
  if (!input.notifyVendor || !(changed || repeatOfSavedChange)) return result;
  try {
    await notify({ intentType: 'assessment_due_changed', objectId: input.assessmentId });
    result.mail = 'sent';
  } catch (err) {
    result.mail = 'failed';
    result.mailError = err instanceof Error ? err.message : 'The email could not be queued.';
  }
  return result;
}
