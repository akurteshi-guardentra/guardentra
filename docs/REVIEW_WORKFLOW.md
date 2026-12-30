# Review workflow (#530)

A workspace's own rules for deciding on a vendor. First version, three rules, set by an administrator in Settings, "Review workflow":

| Rule | Choices | Default |
|---|---|---|
| Who records the final decision (approve, approve with conditions, reject) | Any reviewer / Administrators only | Any reviewer |
| Second approval | Off / For high-risk vendors / For every vendor | Off |
| Review deadline | Off, or 1 to 90 days after the vendor submits | Off |

The default is the behaviour before this feature. "Send back for corrections" is never restricted and never needs a second person; rejecting never needs a second person.

## Switch

`REVIEW_WORKFLOW_ENABLED` (`true` or `1`). It is in no hosting file: the feature is off on staging and in production. Off means the server reads, stores and enforces nothing (the Settings page still reads the person's own organization for the plan, as other plan features do), the Settings card and the review screen notice are not shown, and `POST /api/org/assessment-decision` behaves exactly as before. The local browser suite sets it (`scripts/run-local-browser-tests.mjs`).

Turning it on for staging or production is a one-line change to the hosting file (release lane) and, for production, the owner's decision. The plan check below applies on top of the switch.

## Plan

Custom workflows are the `customWorkflows` row of `PLAN_FEATURES` (Enterprise; see `docs/PLAN_FEATURES.md`). The plan counts only while it is paid for.

- A workspace on another plan sees "Custom workflows is part of the Enterprise plan" in Settings instead of the card, cannot save rules (403 `plan_feature_required`), and its decisions are recorded as they are today.
- The plan is read inside the decision itself. If a plan ends, stored rules are kept but no longer applied or shown; a first approval that was waiting is closed by the next decision, which one person records, and the journal entry says what was closed. Back on the plan, the stored rules apply again. Accepted for this version: a decision recorded while the plan was not in force carries no extra mark in the journal beyond `closedWaitingApproval`; the plan's history is on the organization and billing records.
- Partner staff working in a client's workspace are decided by the client's plan and are not shown it.

## How a second approval works

1. A person who may decide records an approval. Every existing check runs first (answers, evidence, notes, remediation plan). If the workflow asks for a second person, **no decision is recorded**: the request is kept as a first approval and the route answers `202 { pending: true }`.
2. A different person who may decide records the same outcome with the same residual risk (and, for "approve with conditions", the same remediation owner and date). That is the second approval: the decision is recorded as usual, by them, and its journal entry names the first approver and says whether their notes differ from the first approver's.
3. A different outcome, residual risk or remediation plan from the second person replaces the first approval with theirs. Rejecting or sending back closes it, and the decision's journal entry keeps who had asked, when, and for which outcome and risk (`closedWaitingApproval`).
4. A first approval stops counting when the vendor submits again, when an administrator changes the workflow, or when the person who gave it may no longer decide (removed, or no longer an administrator where only administrators decide; partner staff no longer assigned). The next approval is then a new first approval, and the list and the review screen stop showing the old one as waiting.
5. Both approvals need answers the vendor can no longer change. While a questionnaire is not submitted, or is open again for corrections, an approval that needs a second person is refused (409); rejecting and sending back still work.

"High-risk" is the vendor's criticality on the vendor record, or the residual risk the reviewer records, High or Critical. A reviewer who records a lower residual risk for a low-criticality vendor decides alone; the journal shows the level they recorded. Once a first approval is waiting, a lower residual risk no longer makes it a one-person decision: it needs the second person at whatever level is chosen.

Partner staff acting in a client's workspace count as a member, never as an administrator. They can give a first or second approval where any reviewer may decide, but only one of the two: if the first approval came from partner staff, the second must come from a person of the workspace itself. An approval by a second person of a partner firm becomes the new first approval. Partner staff do not see a first approver's name when it is an email address.

Saving a workflow that needs a second approval is refused while fewer than two people in the workspace may decide. This is checked when the workflow is saved, not afterwards: if people leave later and one decider remains, approvals that need two people cannot complete until an administrator changes the workflow or adds a person. The Settings card does not warn about this yet.

Roles: `admin` and the legacy `owner` role both count as administrator for deciding; only `admin` changes the workflow, as for the other Settings cards.

## Data (server-only, no security rule matches)

- `organizations/{orgId}/serverSettings/reviewWorkflow` (+ `versions/{n}`): the rules, version, who changed them.
- `assessment_approvals/{assessmentId}`: the first approval (outcome, residual risk, notes, remediation owner and date, who and when), `pending`, `confirmed` or `closed`. The notes are the same reviewer-only notes a decision carries.

No `firestore.rules` change; `src/tests/firestore.rules.test.mjs` proves a browser can neither read nor write both.

## Routes

- `GET /api/org/review-workflow`: rules and waiting approvals of the caller's workspace (or the client workspace named by the workspace header, read only). The list names the assessment and the people, not the notes or the plan. The browser asks this route on the assessment list, the review screen and Settings even while the switch is off; the answer is then "not available" and none of the new documents is read.
- `POST /api/org/review-workflow`: administrators, `{ workflow, expectedVersion }`.
- `GET /api/org/review-workflow/approval?assessmentId=`: the first approval of one assessment, for people who may review it.
- `POST /api/org/assessment-decision`: applies the rules inside the decision transaction (`gateOrgDecision` in `server/lib/reviewWorkflow.ts`).

## Audit journal

`organization.review_workflow_changed` (the rules before and after), `decision.approval_requested` (outcome, residual risk, workflow version, whether notes were given), and `decision.finalized` gains `secondApproval`, `firstApprovedBy`, `firstApprovedAt`, `workflowVersion`, `notesDifferFromFirstApproval` when it is a second approval, and `closedWaitingApproval` when it ends a waiting first approval without confirming it. No notes text in the journal.

## Not in this version

- No email or weekly-summary line for a waiting approval or a late review: people see them in the assessment list ("Needs your approval", "Waiting for a second approval", "Review N days late") and on the review screen.
- The decision PDF does not name the first approver yet.
- No per-vendor or per-framework rules, no named approver groups, no more than two approvers.
- Retention of `assessment_approvals` follows the open question for reviewer notes and names.

## Switching on

A browser tab that was opened before the switch goes on does not know the `202` answer and would say "Approved" for a first approval until it is reloaded; nothing wrong is stored. Switch on outside working hours or tell users to reload.

## Tests

- `src/tests/reviewWorkflow.test.ts`: rules, routes, wording.
- `src/tests/reviewWorkflow.firestore.test.ts` (in `npm run test:mail-worker-firestore`): the decision route on the emulator, switch off and on.
- `src/tests/firestore.rules.test.mjs`: server-only documents.
- `e2e/tests/local/review-workflow.spec.mjs`: Settings, first approval, second approval in a browser. The local browser suite runs its one server with the switch on, so its other specs run the gate with no saved workflow; the switch-off path is proven by the emulator test "switched off" and by every hosted run, where the switch is not set.

## Rollback

Unset the switch (stored rules and approvals become inert; a waiting first approval was never a decision), or revert the PR.
