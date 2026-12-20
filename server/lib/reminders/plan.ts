/**
 * Which automatic reminder, if any, an open assessment is due right now (#365).
 *
 * Pure and clock-injected so every step is testable. The worker turns the
 * returned kind into one deterministic mail queue id, so a kind is sent at
 * most once per assessment however often the worker runs.
 */

export const DAY_MS = 86_400_000;

/** Follow-ups after the first overdue reminder, in days after the due date. */
export const OVERDUE_FOLLOW_UP_DAYS = [7, 14] as const;

/** How long after the last overdue step a missed reminder may still be caught up. */
export const OVERDUE_LAST_STEP_WINDOW_DAYS = 7;

/** Widest look-ahead any schedule may ask for; bounds the worker's due-date scan. */
export const MAX_DAYS_BEFORE_DUE = 30;

export type ReminderScheduleInput = {
  daysBeforeDue?: unknown;
  onDue?: unknown;
  daysAfterDue?: unknown;
} | null | undefined;

export type PlannedReminder =
  | { kind: string; phase: 'before'; daysUntilDue: number }
  | { kind: 'on_due'; phase: 'due' }
  | { kind: string; phase: 'overdue'; daysLate: number; step: number; isLast: boolean };

function wholeDays(value: unknown, max: number): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(n, max);
}

/**
 * Overdue steps for a schedule: the configured first step, then the fixed
 * follow-ups that come after it. A schedule without an overdue step has none.
 */
export function overdueSteps(daysAfterDue: unknown): number[] {
  const first = wholeDays(daysAfterDue, 60);
  if (!first) return [];
  return [first, ...OVERDUE_FOLLOW_UP_DAYS.filter((d) => d > first)];
}

/** Days after the due date at which the worker stops looking at an assessment. */
export function overdueHorizonDays(daysAfterDue: unknown): number {
  const steps = overdueSteps(daysAfterDue);
  if (!steps.length) return 1;
  return steps[steps.length - 1] + OVERDUE_LAST_STEP_WINDOW_DAYS;
}

export function planReminder(input: {
  nowMs: number;
  dueMs: number;
  schedule: ReminderScheduleInput;
}): PlannedReminder | null {
  const { nowMs, dueMs } = input;
  if (!Number.isFinite(nowMs) || !Number.isFinite(dueMs)) return null;

  const daysBefore = wholeDays(input.schedule?.daysBeforeDue, MAX_DAYS_BEFORE_DUE);
  const onDue = input.schedule?.onDue === true;

  // Before and on-due reminders keep a one-day window: a late "due in 3 days"
  // would be wrong by the time it arrived.
  if (
    daysBefore > 0 &&
    nowMs >= dueMs - daysBefore * DAY_MS &&
    nowMs < dueMs - (daysBefore - 1) * DAY_MS
  ) {
    return { kind: `before_${daysBefore}`, phase: 'before', daysUntilDue: daysBefore };
  }
  if (onDue && nowMs >= dueMs && nowMs < dueMs + DAY_MS) {
    return { kind: 'on_due', phase: 'due' };
  }

  // Overdue reminders catch up: a step stays due until the next one starts, so
  // a worker that was off or idle on the exact day still sends it once. After
  // the last step's window nothing is sent, which also keeps a first switch-on
  // from mailing vendors about assessments that went stale long ago.
  const steps = overdueSteps(input.schedule?.daysAfterDue);
  if (!steps.length || nowMs < dueMs) return null;
  const daysLate = Math.floor((nowMs - dueMs) / DAY_MS);
  const lastStep = steps[steps.length - 1];
  if (daysLate >= lastStep + OVERDUE_LAST_STEP_WINDOW_DAYS) return null;
  let step = 0;
  for (const s of steps) if (s <= daysLate) step = s;
  if (!step) return null;
  return {
    kind: `after_${step}`,
    phase: 'overdue',
    daysLate,
    step,
    isLast: step === lastStep,
  };
}
