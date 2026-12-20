import { describe, expect, it } from 'vitest';
import {
  DAY_MS,
  MAX_OVERDUE_HORIZON_DAYS,
  overdueHorizonDays,
  overdueSteps,
  planReminder,
} from '../../server/lib/reminders/plan';
import {
  DEFAULT_REMINDER_SCHEDULE_ID,
  REMINDER_SCHEDULES,
  reminderScheduleById,
} from '../lib/vendor/reminderSchedule';

const DUE = Date.parse('2026-12-10T09:00:00.000Z');
const FULL = { daysBeforeDue: 3, onDue: true, daysAfterDue: 3 };
// `rest` instead of a default value: an explicit `undefined` schedule must stay undefined.
const at = (days: number, ...rest: unknown[]) =>
  planReminder({
    nowMs: DUE + days * DAY_MS,
    dueMs: DUE,
    schedule: (rest.length ? rest[0] : FULL) as never,
  });

describe('#365 reminder plan', () => {
  it('follows the first overdue step with 7 and 14 days', () => {
    expect(overdueSteps(3)).toEqual([3, 7, 14]);
    expect(overdueSteps(7)).toEqual([7, 14]);
    expect(overdueSteps(10)).toEqual([10, 14]);
    // A first step later than the last follow-up is capped, so the scan window always covers it.
    expect(overdueSteps(20)).toEqual([14]);
    expect(overdueSteps(60)).toEqual([14]);
    expect(overdueSteps(0)).toEqual([]);
    expect(overdueSteps(undefined)).toEqual([]);
    expect(overdueSteps('x')).toEqual([]);
    expect(overdueSteps(-2)).toEqual([]);
  });

  it('stops looking one window after the last step', () => {
    expect(overdueHorizonDays(3)).toBe(21);
    expect(overdueHorizonDays(0)).toBe(1);
    for (const first of [1, 3, 7, 14, 20, 60]) {
      expect(overdueHorizonDays(first)).toBeLessThanOrEqual(MAX_OVERDUE_HORIZON_DAYS);
    }
  });

  it('sends the before reminder only inside its one-day window', () => {
    expect(at(-3.5)).toBeNull();
    expect(at(-3)).toEqual({ kind: 'before_3', phase: 'before', daysUntilDue: 3 });
    expect(at(-2.01)?.kind).toBe('before_3');
    expect(at(-2)).toBeNull();
    expect(at(-0.5)).toBeNull();
  });

  it('skips the before reminder when the invitation is less than a day old', () => {
    const plan = (sentMs: number | null | undefined) =>
      planReminder({ nowMs: DUE - 3 * DAY_MS, dueMs: DUE, schedule: FULL, sentMs });
    expect(plan(DUE - 3 * DAY_MS - 60_000)).toBeNull();
    expect(plan(DUE - 4 * DAY_MS + 1)).toBeNull();
    expect(plan(DUE - 4 * DAY_MS)?.kind).toBe('before_3');
    expect(plan(null)?.kind).toBe('before_3');
    expect(plan(undefined)?.kind).toBe('before_3');
    expect(plan(Number.NaN)?.kind).toBe('before_3');
    // Only the before reminder is held back; a late invitation still gets its overdue mail.
    expect(
      planReminder({ nowMs: DUE + 3 * DAY_MS, dueMs: DUE, schedule: FULL, sentMs: DUE + 3 * DAY_MS - 1 })?.kind,
    ).toBe('after_3');
  });

  it('sends the due-day reminder for one day from the due moment', () => {
    expect(at(0)).toEqual({ kind: 'on_due', phase: 'due', dueIsToday: true });
    // DUE is 09:00 UTC: 14 hours later is still the due day, 16 hours later is the next day.
    expect(at(14 / 24)).toEqual({ kind: 'on_due', phase: 'due', dueIsToday: true });
    expect(at(16 / 24)).toEqual({ kind: 'on_due', phase: 'due', dueIsToday: false });
    expect(at(0.99)?.kind).toBe('on_due');
    expect(at(1)).toBeNull();
    expect(at(2.9)).toBeNull();
  });

  it('walks the overdue steps and reports whole days late', () => {
    expect(at(3)).toEqual({ kind: 'after_3', phase: 'overdue', daysLate: 3, step: 3, isLast: false });
    expect(at(7)).toEqual({ kind: 'after_7', phase: 'overdue', daysLate: 7, step: 7, isLast: false });
    expect(at(14)).toEqual({ kind: 'after_14', phase: 'overdue', daysLate: 14, step: 14, isLast: true });
  });

  it('catches up a missed step until the next one starts', () => {
    expect(at(5.5)).toMatchObject({ kind: 'after_3', daysLate: 5 });
    expect(at(6.99)?.kind).toBe('after_3');
    expect(at(11)).toMatchObject({ kind: 'after_7', daysLate: 11 });
    expect(at(20.9)).toMatchObject({ kind: 'after_14', daysLate: 20 });
  });

  it('never mails about an assessment that went stale before the worker saw it', () => {
    expect(at(21)).toBeNull();
    expect(at(90)).toBeNull();
  });

  it('sends nothing overdue for a schedule without an overdue step', () => {
    for (const schedule of [
      { daysBeforeDue: 3, onDue: true, daysAfterDue: 0 },
      { daysBeforeDue: 0, onDue: true },
      { daysBeforeDue: 0, onDue: false, daysAfterDue: 0 },
      null,
      undefined,
    ]) {
      for (const d of [3, 7, 14, 20]) expect(at(d, schedule)).toBeNull();
    }
  });

  it('does not treat a truthy non-boolean as "on due"', () => {
    expect(at(0, { onDue: 'yes', daysAfterDue: 0 })).toBeNull();
  });

  it('returns nothing for an unreadable clock or due date', () => {
    expect(planReminder({ nowMs: Number.NaN, dueMs: DUE, schedule: FULL })).toBeNull();
    expect(planReminder({ nowMs: DUE, dueMs: Number.NaN, schedule: FULL })).toBeNull();
    expect(planReminder({ nowMs: 9e15, dueMs: 9e15, schedule: FULL })).toBeNull();
  });

  it('gives each moment at most one kind, and kinds only move forward', () => {
    const order = ['before_3', 'on_due', 'after_3', 'after_7', 'after_14'];
    let last = -1;
    for (let hours = -5 * 24; hours <= 30 * 24; hours += 1) {
      const planned = planReminder({ nowMs: DUE + hours * 3_600_000, dueMs: DUE, schedule: FULL });
      if (!planned) continue;
      const idx = order.indexOf(planned.kind);
      expect(idx).toBeGreaterThanOrEqual(last);
      last = idx;
    }
    expect(last).toBe(order.length - 1);
  });
});

describe('#365 wizard schedule', () => {
  it('starts a new assessment on the schedule that chases overdue vendors', () => {
    const schedule = reminderScheduleById(DEFAULT_REMINDER_SCHEDULE_ID);
    expect(schedule.daysAfterDue).toBe(3);
    expect(schedule.label).toBe('3 days before, on the due date, then 3, 7 and 14 days overdue');
    expect(overdueSteps(schedule.daysAfterDue)).toEqual([3, 7, 14]);
  });

  it('keeps "no automatic reminders" and the older choices available', () => {
    expect(REMINDER_SCHEDULES.map((s) => s.id)).toEqual([
      'none',
      'due_only',
      'before_and_due',
      'before_due_after',
    ]);
    // An assessment stored without a known id keeps the old fallback (no overdue mail it never chose).
    expect(reminderScheduleById('unknown').id).toBe('before_and_due');
  });
});
