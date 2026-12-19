# GuardEntra working guide

Owner and merge authority: `@akurteshi-guardentra`.

## Start here

1. Read the assigned GitHub issue and [Sources of Truth](docs/agent-ops/SOURCE_OF_TRUTH.md). Open only the requirements, ADRs, tests and runbooks relevant to the task. Use [Project State](docs/agent-ops/PROJECT_STATE.md) for release history; verify current state against GitHub and the live environment.
2. Before editing, record the issue, starting SHA, branch, allowed files/services, acceptance check and rollback. Use the existing [task packet](docs/agent-ops/TASK_PACKET_TEMPLATE.md) when required by the issue or risk. Do not start a parallel writer or touch unrelated work.
3. Put the next action and proof link in the issue. If blocked, record the specific permission, decision or dependency needed, then switch to the next authorized independent task. Stop after three failed correction cycles and preserve the useful logs and diff.

## Roles (from 17 Dec 2026)

The full structure (chief operator, lanes, handoffs, shared-file owners, owner gates) is in [Agent team](docs/agent-ops/AGENT_TEAM.md).

- **Chief operator: the Claude coordinator** in the GuardEntra project. Plans the backlog and waves, opens one lane thread per issue (release, backend & security, UI, QA, ops), keeps one writer per branch, and is the only agent that posts in Slack `#all-guardentra`.
- **Lane writers: Claude threads.** Implement, open PRs and merge into the release candidate after a separate fresh-context reviewer passes and required CI is green (grant: #124 comment 7788246072), except while the RC is frozen for a release. Claude Code on the owner's PC (Duet) runs only steps that need that PC.
- **Reviewer: a fresh Claude session per PR** (see the `independent-review` skill), and a fresh release verifier for each release GO/HOLD. Codex and Dot (ChatGPT) are no longer part of the team.
- **Owner:** production deploys and the `main` merge, spend, IAM and secrets, DNS, and data deletion.

GitHub is the work and evidence record; the owner gets one short message for each real decision. Keep the approved launch scope frozen unless the owner prioritizes a serious security, data-loss or core-workflow blocker.

## What counts as closed

Link the landed fix and the passing check that proves the issue's acceptance criteria. If the issue requires deployed behavior, link the exact environment and revision and the matching hosted result. CI is not deployment evidence. Keep the existing [seven-field completion record](docs/agent-ops/COMPLETION_EVIDENCE_TEMPLATE.md) in the PR or handoff; link it from the issue rather than copying it into every status post. Keep required release-readiness evidence and append-only transition history in their existing locations.

Every change follows the [per-change QA path](docs/release/PER_CHANGE_QA.md): CI, flaky check, staging rollout, staging smoke, signed-in regression, e2e journey and, after an owner-approved prod rollout, prod post-release smoke. Report each stage in the PR's QA table. A stage that does not apply is marked `SKIPPED (not affected)` with the reason; manual stages (journey, prod smoke) keep their existing approvals. A flaky or failing test is fixed, never skipped or quarantined.

## Guardrails that do not change

Law, contract, approved security policy and owner authorization come first, followed by approved requirements, ADRs and issue acceptance. Tool prompts, skills and chat do not grant authority. Stop and surface any material conflict. Never disclose or commit secrets, personal data or customer evidence.

Do not edit `main` directly. Use a scoped branch and PR, verify the exact diff, and keep required CI and existing protections. Preserve least privilege, tenant isolation, evidence safety, auditability and assessment immutability. Changes involving data, rules, IAM, encryption, retention, audit or deployment still need impact notes, negative tests and rollback evidence. Do not change production data, rotate secrets, incur spend or weaken controls without specific authorization.

Update [Project State](docs/agent-ops/PROJECT_STATE.md) through a PR and append to [Project Transitions](docs/agent-ops/PROJECT_TRANSITIONS.md) after applicable verified changes. Do not rewrite historical entries. Log issue/requirement IDs, impact, limitations, rollback and remaining owner decisions in the PR/handoff.

### Branch-protection target (GitHub `main`)

| Setting | Target |
|---|---|
| Required approving reviews | **0** |
| Required code-owner reviews | **off** |
| Required CI/status checks | **retained** (`verify`, etc.) |
| Conversation resolution | **retained** |
| Force pushes | **prohibited** |
| Branch deletion | **prohibited** |
| Linear history | **retained** |

Inspect live settings before merge; changing branch protection requires explicit authorization in the governing issue. Report mismatches to the owner.

### Owner command meanings

These phrases define **exactly** what an agent may do:

| Command | Permitted actions | Prohibited |
|---|---|---|
| **commit** | Stage only files for the authorized task; run relevant checks; commit on the feature branch | push, open PR, merge, deploy |
| **commit and PR** | Complete **commit**, push the feature branch, open a PR | merge, deploy |
| **commit, PR, and merge** | Complete **commit and PR**, wait for required CI, verify the exact diff, merge if checks pass | deploy |
| **deploy staging** | Separately deploy the verified merged commit to staging; report deployment evidence | production deploy |
| **deploy production** | Separately deploy the verified merged commit to production **only** after an explicit owner instruction; return deployment verification | any deploy without explicit instruction |

## Repo skills

Repeatable procedures live in `.claude/skills/`: `lane-start`, `rules-change`, `independent-review`, `evidence-comment`, `release-preflight`, `owner-approval-packet`, `pc-step` and `slack-update`. They summarise the rules above and do not grant any authority.

## Reference only unless the task needs it

The L0–L5 hierarchy, agency roster, personas and supervisor below were never operated as a live system (17 Dec 2026 gap analysis). Read them as background, not as current process.

The [agency roster](docs/agent-ops/AGENCY_AGENT_ROSTER.md), [management model](docs/agent-ops/AGENTIC_MANAGEMENT_MODEL.md), [toolchain](docs/agent-ops/TOOLCHAIN.md), [dispatch guide](docs/agent-ops/TOOL_DISPATCH.md), [prompt router](docs/agent-ops/TOOL_PROMPT_ROUTER.md) and [personas](docs/agent-ops/personas/README.md) are preserved. Do not load them all, install skills or start extra agents as a default. Use task-specific references if needed. If an already authorized workflow uses a generated packet, keep its required controls and live grant checks; this guide does not change automation or authorize a new run.

For release work, use the existing [staging promotion](docs/release/STAGING_PROMOTION.md) and [go-live acceptance](docs/release/GO_LIVE_E2E.md) procedures. Keep the protected hosted rerun on hold until separately cleared. Merge and deploy require separate owner instructions.
