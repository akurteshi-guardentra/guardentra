import { authHeaders } from './authHeaders';
import type { ReviewWorkflow } from './reviewWorkflow/workflow';

/** A first approval that waits for (or got) its second person, as the server shows it (#530). */
export type ApprovalView = {
  assessmentId: string;
  status: 'pending' | 'confirmed' | 'closed';
  outcome: string;
  residualRiskLevel: string;
  decisionNotes: string;
  remediationOwner: string;
  remediationDueAt: string;
  requestedByName: string;
  requestedAt: string;
  /** The signed-in person asked for it, so someone else has to confirm. */
  mine: boolean;
  /** False when the signed-in person could not give the second approval. Absent on older answers. */
  canConfirm?: boolean;
  confirmedByName: string;
  confirmedAt: string;
};

/** The workspace's own review workflow, as the server returns it. */
export type ReviewWorkflowView = {
  available: boolean;
  /** The workspace's plan does not include custom workflows. */
  planRequired?: boolean;
  canEdit: boolean;
  version: number;
  updatedAt: string;
  updatedByName: string;
  workflow: ReviewWorkflow;
  pendingApprovals: ApprovalView[];
};

type Failure = Error & { status: number; code?: string; workflow?: ReviewWorkflowView };

async function failure(response: Response, fallback: string): Promise<Failure> {
  const body = (await response.json().catch(() => ({}))) as { error?: unknown; code?: unknown; workflow?: ReviewWorkflowView };
  return Object.assign(new Error(typeof body.error === 'string' && body.error ? body.error : fallback), {
    status: response.status,
    code: typeof body.code === 'string' ? body.code : undefined,
    workflow: body.workflow,
  });
}

/** `workspaceHeaders` names a client workspace when partner staff work in one; empty at home. */
export async function loadReviewWorkflow(workspaceHeaders: Record<string, string> = {}): Promise<ReviewWorkflowView> {
  const response = await fetch('/api/org/review-workflow', { headers: await authHeaders({ ...workspaceHeaders }) });
  if (!response.ok) throw await failure(response, 'The review workflow could not be loaded.');
  return (await response.json()) as ReviewWorkflowView;
}

/** Refused with status 409 and the newer workflow when someone else saved first. */
export async function saveReviewWorkflow(
  workflow: ReviewWorkflow,
  expectedVersion: number,
): Promise<ReviewWorkflowView & { changed: boolean }> {
  const response = await fetch('/api/org/review-workflow', {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ workflow, expectedVersion }),
  });
  if (!response.ok) throw await failure(response, 'The review workflow could not be saved.');
  const body = (await response.json()) as { workflow: ReviewWorkflowView; changed?: boolean };
  return { ...body.workflow, changed: body.changed === true };
}

/** The first approval on file for one assessment in its current round of answers, or null. */
export async function loadAssessmentApproval(
  assessmentId: string,
  workspaceHeaders: Record<string, string> = {},
): Promise<ApprovalView | null> {
  const response = await fetch(`/api/org/review-workflow/approval?assessmentId=${encodeURIComponent(assessmentId)}`, {
    headers: await authHeaders({ ...workspaceHeaders }),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw await failure(response, 'The approval could not be loaded.');
  return ((await response.json()) as { approval?: ApprovalView | null }).approval || null;
}

const OUTCOME_WORDS: Record<string, string> = {
  approved: 'approve',
  conditional: 'approve with conditions',
};

/** "approve" / "approve with conditions", for sentences about a first approval. */
export function approvalOutcomeWords(outcome: string): string {
  return OUTCOME_WORDS[outcome] || 'approve';
}
