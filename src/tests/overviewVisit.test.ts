import { beforeEach, describe, expect, it } from 'vitest';
import { readAndMarkOverviewVisit, resetOverviewVisitForTests } from '../lib/overviewVisit';

describe('overview last-visit marker', () => {
  beforeEach(() => {
    localStorage.clear();
    resetOverviewVisitForTests();
  });

  it('returns null on a first visit and the earlier time on the next page load', () => {
    expect(readAndMarkOverviewVisit('u1', new Date('2026-12-19T08:00:00.000Z'))).toBeNull();
    resetOverviewVisitForTests(); // a new page load
    expect(readAndMarkOverviewVisit('u1', new Date('2026-12-20T08:00:00.000Z'))).toBe('2026-12-19T08:00:00.000Z');
  });

  it('gives the same answer for every data load within one page load', () => {
    readAndMarkOverviewVisit('u1', new Date('2026-12-19T08:00:00.000Z'));
    resetOverviewVisitForTests();
    const first = readAndMarkOverviewVisit('u1', new Date('2026-12-20T08:00:00.000Z'));
    const second = readAndMarkOverviewVisit('u1', new Date('2026-12-20T08:00:05.000Z'));
    expect(second).toBe(first);
  });

  it('keeps people apart', () => {
    readAndMarkOverviewVisit('u1', new Date('2026-12-19T08:00:00.000Z'));
    resetOverviewVisitForTests();
    expect(readAndMarkOverviewVisit('u2', new Date('2026-12-20T08:00:00.000Z'))).toBeNull();
  });
});
