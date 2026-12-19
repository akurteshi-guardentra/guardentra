---
name: lane-start
description: Use at the start of any lane thread before editing: confirm the issue and lane, check no other writer owns the branch or shared files, and record the start on the issue.
---

# Start a lane

The structure is in `docs/agent-ops/AGENT_TEAM.md`. One writer per branch; the chief operator assigns the lane.

1. Read the GitHub issue and only the docs, tests and runbooks it touches.
2. Check for another writer: open PRs and branches that touch the same files (`gh api repos/{owner}/{repo}/pulls?state=open`), and the shared-file table in `AGENT_TEAM.md`. If another lane owns a file you need, stop and ask the chief operator.
3. Check the freeze: if the RC is pinned for a release window, your PR stays a draft and does not merge into the RC until the owner adds it.
4. Branch from the current RC head as `claude/<topic>`.
5. Post one start comment on the issue:
   - lane and thread
   - starting SHA and branch
   - files and services you may change
   - acceptance check (the exact test or hosted result that proves it)
   - rollback
   - owner gates involved, if any (prod, spend, IAM/secrets, DNS, deletion)

Then build. Finish with `evidence-comment` and `independent-review`.
