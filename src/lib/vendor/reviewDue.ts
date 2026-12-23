/**
 * Is it time to assess a vendor again? (#431)
 *
 * `nextReviewAt` on the vendor is the date the customer's own choices set: the
 * review cadence picked in triage, or the periodic review a recorded decision
 * schedules. This is the one place that turns that date into "review due", so
 * the vendor list, the overview and the reminder email cannot disagree.
 *
 * A vendor with an assessment under way is never "due": the reassessment has
 * already started, and its own stage and reminders speak for it.
 */

const DAY_MS = 86_400_000;

/** A review date this close is shown as coming up. */
export const REVIEW_SOON_DAYS = 14;

export type ReviewDueState = 'due' | 'soon' | null;

type VendorLike = { nextReviewAt?: unknown; status?: unknown };
type AssessmentLike = { status?: unknown };

/** The vendor is no longer in the register; nothing is asked of it. */
function retired(status: unknown): boolean {
  return status === 'Archived' || status === 'Terminated';
}

/** Any assessment that is not finished: sent, being answered, waiting for a review or for a follow-up. */
export function hasAssessmentUnderWay(assessments: readonly AssessmentLike[] | undefined): boolean {
  return (assessments ?? []).some((a) => a.status !== 'Completed');
}

export function reviewDueState(
  vendor: VendorLike,
  assessments: readonly AssessmentLike[] | undefined,
  nowMs: number,
): ReviewDueState {
  if (retired(vendor.status)) return null;
  if (typeof vendor.nextReviewAt !== 'string') return null;
  const at = Date.parse(vendor.nextReviewAt);
  if (!Number.isFinite(at) || !Number.isFinite(nowMs)) return null;
  if (hasAssessmentUnderWay(assessments)) return null;
  if (at <= nowMs) return 'due';
  if (at <= nowMs + REVIEW_SOON_DAYS * DAY_MS) return 'soon';
  return null;
}

/** Whole days since the review date arrived; 0 on the day itself. Null when it has not arrived. */
export function reviewDaysPast(nextReviewAt: unknown, nowMs: number): number | null {
  if (typeof nextReviewAt !== 'string') return null;
  const at = Date.parse(nextReviewAt);
  if (!Number.isFinite(at) || !Number.isFinite(nowMs) || at > nowMs) return null;
  return Math.floor((nowMs - at) / DAY_MS);
}

/**
 * Where "Start review" goes: the new-assessment step with the vendor chosen.
 * That step loads the vendor's stored triage (tier, frameworks, cadence), so a
 * reassessment starts from the last choices instead of from an empty form.
 */
export function startReviewHref(vendorId: string): string {
  return `/assessments/new?vendorId=${encodeURIComponent(vendorId)}`;
}

/** The vendor list filtered to the vendors whose review is due. Used by the overview and the reminder email. */
export const REVIEW_DUE_LIST_PATH = '/vendors?review=due';
