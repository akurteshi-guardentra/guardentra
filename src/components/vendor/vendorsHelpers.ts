import type { AssessmentStatus, Vendor } from '../../lib/vendor/types';
import { deriveStatusFromAssessments } from '../../lib/vendor/localAssessmentStore';

export function deriveAssessmentStatus(
  vendor: Vendor,
  linkedAssessments?: { status?: string; dueAt?: string; dueDate?: string; progressPct?: number; progress?: number }[]
): AssessmentStatus {
  if (linkedAssessments?.length) {
    const fromAsm = deriveStatusFromAssessments(
      linkedAssessments as Parameters<typeof deriveStatusFromAssessments>[0]
    );
    if (fromAsm) return fromAsm;
  }
  if (vendor.assessmentStatus) return vendor.assessmentStatus;
  // The next review date is not an assessment stage: a vendor with no
  // questionnaire out is "Not Started" here, and reviewDueState (#431) says
  // separately whether its review is due.
  return 'Not Started';
}
