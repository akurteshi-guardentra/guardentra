# GuardEntra Task Packet — staging cleanup apply gate

- Packet: GPT-124-CLEANUP-20261129; #124 ownership7256900296.
- Authority: owner Control Center item3, Slack1795892944.801619; current user resolve.
- Repository: akurteshi-guardentra/guardentra.
- Base: release/rc-2026-10-08 @ba8e09dd2cd31e126dac2661d4a2026e02eaaf66.
- Branch: fix/124-cleanup-explicit-apply; sole writer tool:codex.
- L2 Engineering / L3 Backend+QA; T2 source safeguard, destructive live action excluded.
- Requirement: cleanup must be dry-run by default; deletion only with --apply.
- Existing script defaults to deletion. This is source evidence, not an executed exploit.

## Scope and acceptance

Allowed: scripts/delete-e2e-staging-data.mjs, src/tests/stagingCleanup.test.ts,
this packet, PROJECT_STATE.md and append-only PROJECT_TRANSITIONS.md.
Preserve existing fixed staging project/bucket and synthetic fixture IDs.
Reject unknown/conflicting flags before SDK/client initialization. Importing the
module never executes cleanup. Default and --dry-run may list/read but must not
call Firestore delete/batch commit, Auth delete or Storage delete. --apply keeps
the existing deletion scope and requires separate live owner approval. Refuse
an already initialized Firebase app pointing elsewhere.

Tests inject synthetic clients and cover all mutation sinks, existing audit
retention, argument errors before clients, and explicit apply. TypeScript and
CI required. No cloud script invocation, actual credentials, migration, rules,
IAM, live records, paid operation, merge or deploy. Reuse unchanged source tests;
no hosted acceptance claimed. No new controller/agent/tracker.

## Impact and rollback

CLI safeguard only; no product UI/API change. No data format or schema change.
Dry run still performs read-only listings if deliberately run against staging;
this task runs only synthetic clients. Existing script is fixture-specific and
retains historical best-effort errors; --apply is not an acceptance/approval
receipt. Revert source commit if required; no live data restore is relevant to
this task because no real cleanup is executed.

## Handoff

Exact published SHA/files/commands/tree state and CI are bound in the PR.
Source CHECKPOINT, NOT DEPLOYED. Existing #289/#291 unchanged. Independent
review as requested; owner merge and any future live cleanup remain separate.
Readiness not recalculated; no runtime gates or numeric gain claimed.
