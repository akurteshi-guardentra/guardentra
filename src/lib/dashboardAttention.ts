import { assessmentDueDay, formatDueDay } from './vendor/dueDate';

export type AttentionKind = 'review' | 'overdue';

export type AttentionItem = {
  id: string;
  kind: AttentionKind;
  vendorId: string;
  vendorName: string;
  /** Short reason shown next to the vendor name. */
  detail: string;
  href: string;
};

type AssessmentRow = {
  id: string;
  status?: unknown;
  vendorId?: unknown;
  vendorName?: unknown;
  dueDate?: unknown;
  dueAt?: unknown;
  decisionOutcome?: unknown;
};


/**
 * What the signed-in team should act on next, from assessments they can already read:
 * answers waiting for a review first, then open questionnaires past their due day
 * (oldest first). A row is overdue from the UTC day after its due day, so the
 * Assessments tracker (which flips at the due instant) can show it up to a day earlier. Read-only; `today` is a UTC calendar day (YYYY-MM-DD).
 */
export function deriveAttentionItems(rows: AssessmentRow[], today: string): AttentionItem[] {
  const review: AttentionItem[] = [];
  const overdue: (AttentionItem & { due: string })[] = [];
  for (const row of rows) {
    const vendorId = typeof row.vendorId === 'string' ? row.vendorId : '';
    const vendorName = typeof row.vendorName === 'string' && row.vendorName.trim() ? row.vendorName.trim() : 'Vendor';
    const href = vendorId ? `/assessments?vendorId=${encodeURIComponent(vendorId)}` : '/assessments';
    const status = typeof row.status === 'string' ? row.status : 'Sent';
    if (status === 'Completed') continue;
    if (status === 'Under Review') {
      // After a "remediate" decision the row stays Under Review while the vendor follows up.
      if (row.decisionOutcome === 'remediate') continue;
      review.push({ id: row.id, kind: 'review', vendorId, vendorName, detail: 'Answers are in. Ready for your review.', href });
      continue;
    }
    const due = assessmentDueDay(row);
    if (due && due < today) {
      overdue.push({ id: row.id, kind: 'overdue', vendorId, vendorName, detail: `${status === 'Not Started' ? 'Questionnaire not started' : 'Vendor has not finished'}. Was due ${formatDueDay(due, 'en-US')}.`, href, due });
    }
  }
  overdue.sort((a, b) => a.due.localeCompare(b.due));
  return [...review, ...overdue.map(({ due: _due, ...item }) => item)];
}
