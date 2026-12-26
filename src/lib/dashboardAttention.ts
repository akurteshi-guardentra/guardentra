import { submittedTimeOf } from './vendor/submittedTime';
import { isBackWithVendorForRemediation } from './vendor/assessmentLifecycle';
import { assessmentDueDay, formatDueDay } from './vendor/dueDate';
import { reviewDaysPast, reviewDueState, startReviewHref } from './vendor/reviewDue';

export type AttentionKind = 'review' | 'overdue' | 'reassess';

export type AttentionItem = {
  id: string;
  kind: AttentionKind;
  vendorId: string;
  vendorName: string;
  /** Short reason shown next to the vendor name. */
  detail: string;
  href: string;
  /** What pressing the row does, in the reader's words. */
  action: string;
  /** Whole days this has been waiting (review) or is late (overdue); null when the dates do not say. */
  waitingDays: number | null;
};

type AssessmentRow = {
  id: string;
  status?: unknown;
  vendorId?: unknown;
  vendorName?: unknown;
  dueDate?: unknown;
  dueAt?: unknown;
  decisionOutcome?: unknown;
  portalOpen?: unknown;
  completedAt?: unknown;
  submittedSnapshot?: unknown;
};

const DAY_MS = 86_400_000;

/** Whole UTC days from `from` (a day or an ISO time) to the `today` calendar day; null when unusable or in the future. */
function daysBetween(from: unknown, today: string): number | null {
  if (typeof from !== 'string' || from.length < 10) return null;
  const start = Date.parse(`${from.slice(0, 10)}T00:00:00.000Z`);
  const end = Date.parse(`${today}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) return null;
  return Math.round((end - start) / DAY_MS);
}

/** "today", "1 day", "12 days". */
export function formatWaiting(item: Pick<AttentionItem, 'kind' | 'waitingDays'>): string | null {
  if (item.waitingDays === null) return null;
  const days = `${item.waitingDays} ${item.waitingDays === 1 ? 'day' : 'days'}`;
  if (item.kind === 'overdue') return `${days} late`;
  if (item.kind === 'reassess') return item.waitingDays === 0 ? 'Due today' : `Due ${days} ago`;
  return item.waitingDays === 0 ? 'Came in today' : `Waiting ${days}`;
}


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
    // After a "remediate" decision the row is with the vendor until they submit again.
    // The first due date no longer applies.
    if (isBackWithVendorForRemediation(row)) continue;
    if (status === 'Under Review') {
      review.push({ id: row.id, kind: 'review', vendorId, vendorName, detail: 'Answers are in. Ready for your review.', href, action: 'Review answers', waitingDays: daysBetween(submittedTimeOf(row), today) });
      continue;
    }
    const due = assessmentDueDay(row);
    if (due && due < today) {
      overdue.push({ id: row.id, kind: 'overdue', vendorId, vendorName, detail: `${status === 'Not Started' ? 'Questionnaire not started' : 'Vendor has not finished'}. Was due ${formatDueDay(due, 'en-US')}.`, href, action: 'Open questionnaire', waitingDays: daysBetween(due, today), due });
    }
  }
  overdue.sort((a, b) => a.due.localeCompare(b.due));
  return [...review, ...overdue.map(({ due: _due, ...item }) => item)];
}

type VendorRow = { id: string; name?: unknown; status?: unknown; nextReviewAt?: unknown };

/**
 * Vendors whose next review date has arrived and who have no assessment under
 * way (#431), longest waiting first. Pressing the row starts the reassessment
 * with the vendor chosen. Read-only, from rows the team can already read.
 */
export function deriveReassessItems(vendors: VendorRow[], assessments: AssessmentRow[], nowMs: number): AttentionItem[] {
  const byVendor = new Map<string, AssessmentRow[]>();
  for (const row of assessments) {
    if (typeof row.vendorId !== 'string' || !row.vendorId) continue;
    const list = byVendor.get(row.vendorId);
    if (list) list.push(row);
    else byVendor.set(row.vendorId, [row]);
  }
  const items: AttentionItem[] = [];
  for (const vendor of vendors) {
    if (reviewDueState(vendor, byVendor.get(vendor.id), nowMs) !== 'due') continue;
    const day = String(vendor.nextReviewAt).slice(0, 10);
    items.push({
      id: `reassess_${vendor.id}`,
      kind: 'reassess',
      vendorId: vendor.id,
      vendorName: typeof vendor.name === 'string' && vendor.name.trim() ? vendor.name.trim() : 'Vendor',
      detail: `Review due. The review date was ${formatDueDay(day, 'en-US')}.`,
      href: startReviewHref(vendor.id),
      action: 'Start review',
      waitingDays: reviewDaysPast(vendor.nextReviewAt, nowMs),
    });
  }
  return items.sort((a, b) => (b.waitingDays ?? 0) - (a.waitingDays ?? 0));
}
