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
};

const WAITING_ON_VENDOR = new Set(['Sent', 'In Progress']);

/**
 * What the signed-in team should act on next, from assessments they can already read:
 * answers waiting for a review first, then questionnaires past their due day
 * (oldest first). Read-only; `today` is a UTC calendar day (YYYY-MM-DD).
 */
export function deriveAttentionItems(rows: AssessmentRow[], today: string): AttentionItem[] {
  const review: AttentionItem[] = [];
  const overdue: (AttentionItem & { due: string })[] = [];
  for (const row of rows) {
    const vendorId = typeof row.vendorId === 'string' ? row.vendorId : '';
    const vendorName = typeof row.vendorName === 'string' && row.vendorName.trim() ? row.vendorName.trim() : 'Vendor';
    const href = vendorId ? `/assessments?vendorId=${encodeURIComponent(vendorId)}` : '/assessments';
    const status = typeof row.status === 'string' ? row.status : 'Sent';
    if (status === 'Under Review') {
      review.push({ id: row.id, kind: 'review', vendorId, vendorName, detail: 'Answers are in. Ready for your review.', href });
      continue;
    }
    if (!WAITING_ON_VENDOR.has(status)) continue;
    const due = assessmentDueDay(row);
    if (due && due < today) {
      overdue.push({ id: row.id, kind: 'overdue', vendorId, vendorName, detail: `Vendor has not finished. Was due ${formatDueDay(due, 'en-US')}.`, href, due });
    }
  }
  overdue.sort((a, b) => a.due.localeCompare(b.due));
  return [...review, ...overdue.map(({ due: _due, ...item }) => item)];
}
