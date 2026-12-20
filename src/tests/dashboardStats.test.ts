import { describe, expect, it } from 'vitest';
import { latestReadinessRow, parseReadinessScore, readinessMetricCaption } from '../lib/dashboardStats';

describe('parseReadinessScore (#42)', () => {
  it('preserves a valid zero readiness score', () => {
    expect(parseReadinessScore({ readinessScore: 0 })).toBe(0);
    expect(parseReadinessScore({ score: 0 })).toBe(0);
  });

  it('returns null for missing values', () => {
    expect(parseReadinessScore(null)).toBeNull();
    expect(parseReadinessScore(undefined)).toBeNull();
    expect(parseReadinessScore({})).toBeNull();
    expect(parseReadinessScore({ readinessScore: null })).toBeNull();
    expect(parseReadinessScore({ readinessScore: '' })).toBeNull();
  });

  it('returns null for invalid numbers', () => {
    expect(parseReadinessScore({ readinessScore: 'nope' })).toBeNull();
    expect(parseReadinessScore({ readinessScore: Number.NaN })).toBeNull();
    expect(parseReadinessScore({ readinessScore: Infinity })).toBeNull();
  });

  it('rejects whitespace, booleans, and arrays instead of coercing them', () => {
    expect(parseReadinessScore({ readinessScore: ' 72' })).toBeNull();
    expect(parseReadinessScore({ readinessScore: '72 ' })).toBeNull();
    expect(parseReadinessScore({ readinessScore: true })).toBeNull();
    expect(parseReadinessScore({ readinessScore: false })).toBeNull();
    expect(parseReadinessScore({ readinessScore: [] })).toBeNull();
    expect(parseReadinessScore({ readinessScore: [72] })).toBeNull();
    expect(parseReadinessScore({ score: ' 0 ' })).toBeNull();
  });

  it('returns finite nonzero scores', () => {
    expect(parseReadinessScore({ readinessScore: 72 })).toBe(72);
    expect(parseReadinessScore({ score: '41.5' })).toBe(41.5);
    expect(parseReadinessScore({ readinessScore: undefined, score: 9 })).toBe(9);
  });
});

describe('readinessMetricCaption', () => {
  it('labels a synthetic readiness row and leaves a real score unlabeled', () => {
    expect(readinessMetricCaption('LOCAL_FIXTURE_NOT_AN_AUDIT')).toMatch(/Sample data/);
    expect(readinessMetricCaption('  sample  ')).toMatch(/Sample data/);
    expect(readinessMetricCaption('')).toBe('Latest readiness score');
    expect(readinessMetricCaption(undefined)).toBe('Latest readiness score');
    expect(readinessMetricCaption(64)).toBe('Latest readiness score');
  });
});

describe('latestReadinessRow', () => {
  it('picks the newest report whatever order the rows arrive in', () => {
    const rows = [
      { readinessScore: 20, createdAt: '2026-12-01T10:00:00Z' },
      { readinessScore: 84, createdAt: '2026-12-20T10:00:00Z' },
      { readinessScore: 55, createdAt: '2026-12-10T10:00:00Z' },
    ];
    expect(latestReadinessRow(rows)?.readinessScore).toBe(84);
    expect(latestReadinessRow([...rows].reverse())?.readinessScore).toBe(84);
  });

  it('reads epoch numbers and Firestore Timestamps, and keeps the first row on a tie', () => {
    const iso = { id: 'iso', createdAt: '2026-12-10T00:00:00Z' as unknown };
    const stamp = { id: 'stamp', createdAt: { toMillis: () => Date.parse('2026-12-20T00:00:00Z') } as unknown };
    const epoch = { id: 'epoch', createdAt: Date.parse('2026-12-15T00:00:00Z') as unknown };
    expect(latestReadinessRow([iso, stamp, epoch])).toMatchObject({ id: 'stamp' });
    expect(latestReadinessRow([iso, epoch])).toMatchObject({ id: 'epoch' });
    const twin = { id: 'twin', createdAt: '2026-12-10T00:00:00Z' as unknown };
    expect(latestReadinessRow([iso, twin])).toMatchObject({ id: 'iso' });
  });

  it('puts rows with a missing or bad date last, and returns null for no rows', () => {
    const mixed: { id: string; createdAt?: unknown }[] = [
      { id: 'old' },
      { id: 'dated', createdAt: '2026-01-01T00:00:00Z' },
      { id: 'bad', createdAt: 'nope' },
    ];
    expect(latestReadinessRow(mixed)).toMatchObject({ id: 'dated' });
    expect(latestReadinessRow(mixed.slice(0, 1))).toMatchObject({ id: 'old' });
    expect(latestReadinessRow([])).toBeNull();
  });
});
