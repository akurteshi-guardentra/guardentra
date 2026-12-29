import { describe, expect, it } from 'vitest';
import { DEFAULT_DUE_IN_DAYS, MAX_DUE_IN_DAYS, assessmentDueDay, clampDueInDays, formatDueDay } from '../lib/vendor/dueDate';

describe('assessment due day (#124 finding 4)', () => {
  it('prefers the stored calendar dueDate', () => {
    expect(assessmentDueDay({ dueDate: '2026-11-13', dueAt: '2026-11-13T23:40:00.000Z' })).toBe('2026-11-13');
  });

  it('falls back to the UTC day of dueAt', () => {
    expect(assessmentDueDay({ dueAt: '2026-11-13T23:40:00.000Z' })).toBe('2026-11-13');
    expect(assessmentDueDay({ dueDate: 'bad', dueAt: 'also bad' })).toBeNull();
    expect(assessmentDueDay({})).toBeNull();
  });

  it('formats the same calendar day regardless of the viewer timezone', () => {
    // Journey run: dueAt 2026-11-13T23:xxZ, portal (UTC+1) showed Nov 14, tracker 2026-11-13.
    const day = assessmentDueDay({ dueAt: '2026-11-13T23:40:00.000Z' });
    expect(formatDueDay(day, 'en-US')).toBe('Nov 13, 2026');
  });

  it('renders a dash when there is no due day', () => {
    expect(formatDueDay(null)).toBe('—');
    expect(formatDueDay('2026/11/13')).toBe('—');
  });
});

describe('clampDueInDays (the "Due in (days)" field of the send step)', () => {
  it('uses what was typed when it is a whole number in range', () => {
    expect(clampDueInDays('7')).toBe(7);
    expect(clampDueInDays('1')).toBe(1);
    expect(clampDueInDays('180')).toBe(MAX_DUE_IN_DAYS);
    expect(clampDueInDays(30)).toBe(30);
  });
  it('falls back to the default for an empty field or text', () => {
    expect(clampDueInDays('')).toBe(DEFAULT_DUE_IN_DAYS);
    expect(clampDueInDays('   ')).toBe(DEFAULT_DUE_IN_DAYS);
    expect(clampDueInDays('abc')).toBe(DEFAULT_DUE_IN_DAYS);
    expect(clampDueInDays(null)).toBe(DEFAULT_DUE_IN_DAYS);
    expect(clampDueInDays('1e999')).toBe(DEFAULT_DUE_IN_DAYS);
  });
  it('keeps the result between 1 and the longest allowed time', () => {
    expect(clampDueInDays('0')).toBe(1);
    expect(clampDueInDays('-5')).toBe(1);
    expect(clampDueInDays('2.9')).toBe(2);
    expect(clampDueInDays('5000')).toBe(MAX_DUE_IN_DAYS);
    expect(clampDueInDays('99999999')).toBe(MAX_DUE_IN_DAYS);
  });
});
