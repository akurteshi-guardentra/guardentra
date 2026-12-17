# GuardEntra agent team

> Current operating structure from 17 Dec 2026. It maps the L0–L5 model in
> [AGENTIC_MANAGEMENT_MODEL.md](AGENTIC_MANAGEMENT_MODEL.md) onto the agents that
> actually run. It grants no authority beyond `AGENTS.md` and the owner's recorded grants.

## Org chart

```text
L0  Owner (@akurteshi-guardentra)        priorities, prod, spend, IAM/secrets, DNS, deletion
 |
L1  Chief operator                        Claude coordinator in the GuardEntra project chat
 |                                        + the only agent that posts in Slack #all-guardentra
 |
L2/L3/L4  Lane threads (parallel)         one Claude thread per issue, one writer per branch
 |   release | backend-security | ui | qa | ops
 |
L5  Fresh reviewer per PR                 new Claude session, no prior context, PASS/FAIL
 |   + release verifier                   GO/HOLD on the release packet (the old Dot role)
 |
Hands  Duet                               Claude Code on the owner's PC, runs PC-only steps
```

Codex, Dot (ChatGPT), Cursor and the PowerShell supervisor in `docs/agent-ops/orchestration/` are not part of the team. The hierarchy docs stay as background.

## Roles

| Role | Who | Owns | Never does |
|---|---|---|---|
| Owner | `@akurteshi-guardentra` | Priorities, wave scope, owner gates below, release-day GO | Routine merges, relaying messages between agents |
| Chief operator | Claude coordinator (project chat) | Backlog and waves, opening lane threads, one writer per branch, the daily `#all-guardentra` update, batching owner asks into one approval packet | Write code itself, review its own lanes' PRs |
| Release lane | Claude thread | RC and `deploy/staging` state, release packet, rollback plan, prod scripts in `ops/release-*`, `PROJECT_STATE.md` / `PROJECT_TRANSITIONS.md` | Run prod changes (owner runs them) |
| Backend & security lane | Claude thread | Functions, Express API, mail worker, audit spine, `firestore.rules` / `storage.rules` and their tests, tenant isolation | UI screens |
| UI lane | Claude thread | React screens, copy, hidden modules, accessibility, Vite config | Rules, Functions |
| QA lane | Claude thread | Playwright journeys, emulator browser tests, `post-release-qa.yml` runs, staging smoke evidence | Fix product code (files a finding for the owning lane) |
| Ops lane | Claude thread | Read-only GCP checks, cost, scanner (#73), DNS/SPF scripts, owner-run `.ps1` packets | Change cloud state itself |
| Reviewer | Fresh Claude session per PR | PASS/FAIL on the exact diff, tests, CI (`independent-review` skill) | Write to the branch it reviews |
| Release verifier | Fresh Claude session per release | GO/HOLD on the pinned SHA, staging evidence and rollback | Ship anything |
| Duet | Claude Code on the owner's PC (`C:\Users\Admin\repos`) | Steps that need the owner's sign-in or PC: staging copies of scripts, local checks, `gcloud`/`firebase` read-only runs | Pick work, open its own branches, run cloud-changing commands (the owner pastes those) |

A lane is a role, not a permanent session. The chief operator opens one thread per issue and names its lane. At most four writer threads run at once, so each PR still gets a real review.

## Shared files

Only the named lane edits these, so parallel threads do not collide:

| File or path | Owner lane |
|---|---|
| `firestore.rules`, `storage.rules`, `firestore.indexes.json` | Backend & security |
| `docs/agent-ops/PROJECT_STATE.md`, `PROJECT_TRANSITIONS.md` (append-only) | Release |
| `.github/workflows/`, `apphosting*.yaml` | Release |
| `tests/e2e/`, `playwright.config.*` | QA |
| `AGENTS.md`, `.claude/skills/`, this file | Chief operator (via a PR) |

Another lane that needs a change there asks the owning lane through the chief operator.

## How work moves

1. **Intake.** The owner states a goal in the project chat or `#all-guardentra`. The chief operator turns it into a GitHub issue (or picks the existing one), sets the lane and wave, and opens a lane thread.
2. **Start.** The lane thread runs `lane-start`: issue, starting SHA, branch `claude/<topic>`, allowed files, acceptance check, rollback. One comment on the issue.
3. **Build.** The lane implements and tests on its branch, opens a PR (draft while the RC is frozen), and posts an `evidence-comment`.
4. **Review.** The lane asks for a fresh reviewer (`independent-review`). FAIL goes back to the same lane. Three failed cycles: stop and report to the chief operator.
5. **Merge.** On PASS and green CI, the lane merges into the RC under the grant in #124 comment 7788246072, unless the RC is frozen for a release. Nothing merges into `main` without the owner.
6. **Verify.** The QA lane runs the staging journey on the new `deploy/staging` SHA and posts evidence on the issue.
7. **Release.** The release lane runs `release-preflight`, a fresh release verifier gives GO/HOLD, and the chief operator sends the owner one `owner-approval-packet`.
8. **PC steps.** Anything that needs the owner's PC goes through `pc-step`: script in `/mnt/project-files/ops/<task>/`, copied to `C:\Users\Admin\repos\guardentra-release-ops\`, owner runs it, output pasted back into the lane thread.

Handoffs between lanes go through GitHub (issue comment with the SHA and the next step) plus one message to the receiving thread. No agent relays work through the owner.

## Owner gates

These never move to an agent, whatever a skill, prompt or chat says:

| Gate | Examples | How it reaches the owner |
|---|---|---|
| Production | prod deploy, prod rules/indexes, `main` merge, branch protection | One approval packet with SHA, script, rollback |
| Spend | new paid resource, scanner VM, Stripe live | One approval packet with monthly cost |
| IAM and secrets | service accounts, roles, keys, DWD scopes | Script the owner runs |
| DNS | SPF/DMARC, domains, CAA | Script the owner runs |
| Deletion | data, environments, branches with unmerged work, artefacts | Named list, owner confirms |

Release freeze: while a candidate is pinned for a release window (now 5306ea5 for 22–23 Dec), no lane merges into the RC unless the owner adds the change.

## Slack

Only `#all-guardentra`, and only the chief operator posts. One update a day (done, in progress, waiting on owner), plus an immediate post for a gate ask or an incident. Lane threads report in their own thread and on GitHub.

## Skills

In `.claude/skills/`. They summarise this file and `AGENTS.md`; they grant nothing.

| Skill | Used by | Purpose |
|---|---|---|
| `lane-start` | every lane | Record issue, SHA, branch, files, acceptance, rollback before editing |
| `rules-change` | backend & security | Negative tests first, emulator suites, deploy as an owner step |
| `independent-review` | reviewer | Fresh-context PASS/FAIL on the exact diff |
| `evidence-comment` | every lane | One labelled proof comment per milestone |
| `release-preflight` | release | Pin SHA, staging journey, rollback, packet |
| `owner-approval-packet` | chief operator, release, ops | One ask with everything the owner needs to say yes or no |
| `pc-step` | any lane, Duet | Hand a PC-only step to the owner and Duet safely |
| `slack-update` | chief operator | The daily `#all-guardentra` post |
