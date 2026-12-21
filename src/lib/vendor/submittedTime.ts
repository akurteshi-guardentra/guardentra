/**
 * When the vendor sent a questionnaire back. The submit step stamps `completedAt`
 * on the assessment and `submittedSnapshot.submittedAt` beside the frozen answers;
 * there is no top-level `submittedAt`. Returns an ISO string or null.
 */
export function submittedTimeOf(row: Record<string, unknown>): string | null {
  const snapshot = row.submittedSnapshot;
  const fromSnapshot =
    snapshot && typeof snapshot === 'object'
      ? (snapshot as { submittedAt?: unknown }).submittedAt
      : undefined;
  for (const value of [fromSnapshot, row.completedAt]) {
    if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return value;
  }
  return null;
}
