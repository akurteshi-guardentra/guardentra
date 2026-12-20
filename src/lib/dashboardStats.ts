/**
 * Pure helpers for Dashboard spine stats (#42).
 * Distinguishes a real readiness score of 0 from missing/invalid values.
 */

export function parseReadinessScore(row: {
  readinessScore?: unknown;
  score?: unknown;
} | null | undefined): number | null {
  if (!row) return null;
  const raw = row.readinessScore ?? row.score;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string' || !/^-?(?:\d+|\d+\.\d+)$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * The newest readiness report among the rows read. Firestore returns them in no useful
 * order, so the first row is not the latest. Rows with a missing or bad createdAt sort last.
 */
export function latestReadinessRow<T extends { createdAt?: unknown }>(rows: T[]): T | null {
  const time = (v: unknown) => {
    // ISO string or epoch number from the app; a Firestore Timestamp from older seed data.
    const stamp = v as { toMillis?: unknown } | null;
    const t =
      typeof v === 'string' || typeof v === 'number'
        ? new Date(v).getTime()
        : stamp && typeof stamp.toMillis === 'function'
          ? Number(stamp.toMillis())
          : NaN;
    return Number.isFinite(t) ? t : -Infinity;
  };
  let best: T | null = null;
  for (const row of rows) {
    if (!best || time(row.createdAt) > time(best.createdAt)) best = row;
  }
  return best;
}

/** Visible caption. A synthetic label is sample data, never an audit result. */
export function readinessMetricCaption(syntheticLabel: unknown): string {
  return typeof syntheticLabel === 'string' && syntheticLabel.trim()
    ? 'Sample data — not an audit result'
    : 'Latest readiness score';
}
