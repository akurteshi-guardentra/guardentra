---
name: evidence-comment
description: Use when recording proof on a GitHub issue or PR: one comment with SHAs, runs, environment and limits, labelled by evidence type, with no secrets or customer data.
---

# Evidence comment

Post evidence on the existing issue or PR, never a new duplicate issue. One comment per milestone.

Include:

- What was checked, and the label: SOURCE, CI, DEPLOYED, LIVE VERIFIED or OWNER REPORTED.
- Exact SHAs, PR numbers, workflow run links, App Hosting revision or ruleset id, environment, UTC time.
- Result per check (PASS, FAIL, EXTERNAL) and what was not checked.
- Remaining gates and who owns each.

Never include secret values, tokens, personal data, customer evidence or unredacted logs. Never claim a review or approval that did not happen. End with the Claude Code footer. For a closed issue, link the landed fix and the passing check, following `docs/agent-ops/COMPLETION_EVIDENCE_TEMPLATE.md`.
