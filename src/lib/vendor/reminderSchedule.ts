/**
 * FastTrack send-step reminder configuration (stored on assessment docs).
 * Delivery still depends on Trigger Email + SMTP (see docs/ENVIRONMENTS.md).
 *
 * `daysAfterDue` is the first overdue reminder. The server follows it up at 7
 * and 14 days late and then stops (server/lib/reminders/plan.ts, #365).
 */
export type ReminderScheduleId = 'none' | 'due_only' | 'before_and_due' | 'before_due_after';

export type ReminderSchedule = {
  id: ReminderScheduleId;
  /** Days before dueAt to send first reminder (0 = skip). */
  daysBeforeDue: number;
  /** Send on the due date. */
  onDue: boolean;
  /** Days after dueAt for the first overdue reminder (0 = no overdue reminders). */
  daysAfterDue: number;
  label: string;
};

export const REMINDER_SCHEDULES: ReminderSchedule[] = [
  {
    id: 'none',
    daysBeforeDue: 0,
    onDue: false,
    daysAfterDue: 0,
    label: 'No automatic reminders (manual only)',
  },
  {
    id: 'due_only',
    daysBeforeDue: 0,
    onDue: true,
    daysAfterDue: 0,
    label: 'On due date only',
  },
  {
    id: 'before_and_due',
    daysBeforeDue: 3,
    onDue: true,
    daysAfterDue: 0,
    label: '3 days before + on due date',
  },
  {
    id: 'before_due_after',
    daysBeforeDue: 3,
    onDue: true,
    daysAfterDue: 3,
    label: '3 days before, on the due date, then 3, 7 and 14 days overdue',
  },
];

/** What a new assessment starts with: overdue vendors are chased without anyone pressing Remind. */
export const DEFAULT_REMINDER_SCHEDULE_ID: ReminderScheduleId = 'before_due_after';

export function reminderScheduleById(id: string | null | undefined): ReminderSchedule {
  return REMINDER_SCHEDULES.find((s) => s.id === id) || REMINDER_SCHEDULES[2];
}
