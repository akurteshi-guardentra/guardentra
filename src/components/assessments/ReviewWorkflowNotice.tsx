import React, { useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import { Button } from '../ui/button';
import { useWorkspace } from '../../lib/partner/activeWorkspace';
import {
  approvalOutcomeWords,
  loadAssessmentApproval,
  loadReviewWorkflow,
  type ApprovalView,
  type ReviewWorkflowView,
} from '../../lib/reviewWorkflowClient';
import { describeWorkflow, reviewDeadline } from '../../lib/reviewWorkflow/workflow';

/**
 * Review screen, above "Your decision" (#530): the workspace's rules for this
 * decision, the review deadline, and a first approval that waits for a second
 * person. Shows nothing where the workflow is off, unchanged from the default,
 * or could not be loaded: the server applies the rules either way.
 */

function day(iso: string): string {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function ReviewWorkflowNotice({
  assessment,
  isLocal,
  onUseApproval,
}: {
  assessment: {
    id: string;
    submittedAt?: unknown;
    submittedSnapshot?: unknown;
    decisionOutcome?: unknown;
    portalOpen?: unknown;
  };
  isLocal: boolean;
  /** Puts the first approver's decision into the form, for the second person to confirm. */
  onUseApproval: (approval: ApprovalView) => void;
}) {
  const workspace = useWorkspace();
  const workspaceId = workspace.organizationId;
  const [view, setView] = useState<ReviewWorkflowView | null>(null);
  const [approval, setApproval] = useState<ApprovalView | null>(null);

  useEffect(() => {
    setView(null);
    setApproval(null);
    if (isLocal || !workspaceId) return;
    let cancelled = false;
    loadReviewWorkflow(workspace.headers)
      .then(async (next) => {
        if (cancelled || !next.available) return;
        setView(next);
        const found = await loadAssessmentApproval(assessment.id, workspace.headers);
        if (!cancelled) setApproval(found);
      })
      .catch(() => {
        // Not knowing is shown as nothing.
      });
    return () => {
      cancelled = true;
    };
    // workspace.headers follows workspaceId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assessment.id, isLocal, workspaceId]);

  if (!view?.available) return null;
  const rules = describeWorkflow(view.workflow).filter((line) => !line.startsWith('Reviews should'));
  const deadline = reviewDeadline({ workflow: view.workflow, assessment, nowMs: Date.now() });
  if (rules.length === 0 && !deadline && !approval) return null;

  return (
    <div
      className="mb-4 rounded-2xl border border-blue-500/20 bg-blue-500/10 p-4 text-xs text-slate-200"
      data-testid="review-workflow-notice"
    >
      <p className="mb-2 flex items-center gap-2 font-semibold text-blue-100">
        <Users className="h-4 w-4" aria-hidden="true" />
        Your company’s review workflow
      </p>
      {approval?.status === 'pending' ? (
        <div className="mb-2 rounded-lg border border-amber-400/30 bg-amber-500/10 p-3" data-testid="review-workflow-pending">
          {approval.mine ? (
            <p>
              You gave the first approval{day(approval.requestedAt) ? ` on ${day(approval.requestedAt)}` : ''} (
              {approvalOutcomeWords(approval.outcome)}, residual risk {approval.residualRiskLevel}). The decision is
              recorded once another person confirms it.
            </p>
          ) : (
            <>
              <p>
                {approval.requestedByName || 'A colleague'} wants to {approvalOutcomeWords(approval.outcome)} this vendor
                with residual risk {approval.residualRiskLevel}
                {day(approval.requestedAt) ? ` (${day(approval.requestedAt)})` : ''} and needs a second person.
              </p>
              {approval.decisionNotes ? (
                <p className="mt-1 whitespace-pre-wrap break-words text-slate-300">Their notes: {approval.decisionNotes}</p>
              ) : null}
              {approval.canConfirm === false ? (
                <p className="mt-2 text-slate-300" data-testid="review-workflow-cannot-confirm">
                  The second approval has to come from someone else in this workspace who may decide.
                </p>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2 min-h-10 border-white/20"
                  onClick={() => onUseApproval(approval)}
                  data-testid="review-workflow-use-approval"
                >
                  Fill in their decision
                </Button>
              )}
              <p className="mt-1 text-slate-400">
                Check the answers yourself, then record the same decision to confirm it. A different decision
                replaces theirs.
              </p>
            </>
          )}
        </div>
      ) : null}
      {approval?.status === 'confirmed' ? (
        <p className="mb-2" data-testid="review-workflow-confirmed">
          First approval by {approval.requestedByName || 'a colleague'}
          {day(approval.requestedAt) ? ` on ${day(approval.requestedAt)}` : ''}, confirmed by{' '}
          {approval.confirmedByName || 'a second person'}
          {day(approval.confirmedAt) ? ` on ${day(approval.confirmedAt)}` : ''}.
        </p>
      ) : null}
      {rules.length > 0 ? (
        <ul className="list-disc space-y-0.5 pl-5">
          {rules.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
      {deadline ? (
        <p className={deadline.overdue ? 'mt-2 font-semibold text-amber-300' : 'mt-2'} data-testid="review-workflow-deadline">
          {deadline.overdue
            ? `This review is ${deadline.days === 0 ? 'less than a day' : `${deadline.days} ${deadline.days === 1 ? 'day' : 'days'}`} late (it was due ${day(deadline.dueAt)}).`
            : `Decide by ${day(deadline.dueAt)}.`}
        </p>
      ) : null}
    </div>
  );
}
