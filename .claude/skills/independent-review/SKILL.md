---
name: independent-review
description: Use before merging any PR into the release candidate: a fresh reviewer with no prior context checks the exact diff, tests and CI, and returns PASS or FAIL.
---

# Independent review before an RC merge

The writer never reviews their own PR. Start a fresh reviewer (a new agent or session) and give it only the PR number, the base branch and this checklist, not the writer's conclusions.

The reviewer checks:

1. The exact diff (`gh api repos/{owner}/{repo}/pulls/{n}/files`), base and head SHAs.
2. Correctness bugs, tenant isolation, auth, secrets or personal data in the diff, and AGENTS.md rules.
3. Tests: new behaviour has tests; rules changes have negative tests (see the rules-change skill).
4. CI: `verify` and the dispatcher checks are green on the head SHA.
5. Scope: nothing unrelated, no change that moves a frozen release candidate without the owner's say-so.

Output: PASS or FAIL with findings, posted as one PR comment that ends with the Claude Code footer. Fix FAIL findings, then run a new fresh review. After three failed cycles, stop and report.

Merge into `release/rc-2026-10-08` only after PASS and green CI, under the grant in #124 comment 7788246072. Merges to `main`, production deploys, spend, IAM, secrets, DNS and deletions stay with the owner.
