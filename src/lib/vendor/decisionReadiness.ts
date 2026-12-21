/**
 * What still has to be true before a reviewer can record a decision. The
 * review dialog shows this list beside the confirm button so a greyed-out
 * button always comes with its reason.
 */

export type DecisionOutcomeChoice = 'approved' | 'conditional' | 'remediate' | 'rejected';

export type DecisionReadinessInput = {
  /** The vendor has started answering or has sent the questionnaire back. */
  vendorHasAnswered: boolean;
  /** null until the reviewer picks one: no outcome is selected in advance. */
  outcome: DecisionOutcomeChoice | null;
  notes: string;
  remediationOwner: string;
  remediationDueDate: string;
};

export type DecisionReadinessItem = {
  id: 'answers' | 'outcome' | 'notes' | 'owner' | 'dueDate';
  label: string;
  done: boolean;
};

export function decisionReadiness(input: DecisionReadinessInput): DecisionReadinessItem[] {
  const items: DecisionReadinessItem[] = [
    { id: 'answers', label: 'The vendor has answered', done: input.vendorHasAnswered },
    { id: 'outcome', label: 'Outcome chosen', done: input.outcome !== null },
  ];
  if (input.outcome === 'conditional' || input.outcome === 'remediate') {
    items.push(
      {
        id: 'notes',
        label: input.outcome === 'conditional' ? 'Conditions written down' : 'Remediation notes written down',
        done: input.notes.trim().length > 0,
      },
      { id: 'owner', label: 'Remediation owner named', done: input.remediationOwner.trim().length > 0 },
      { id: 'dueDate', label: 'Due date set', done: Boolean(input.remediationDueDate) },
    );
  }
  return items;
}

export function isDecisionReady(input: DecisionReadinessInput): boolean {
  return decisionReadiness(input).every((item) => item.done);
}
