---
name: slack-update
description: Use when the chief operator posts in Slack: only #all-guardentra, one short daily update plus immediate posts for owner gate asks or incidents.
---

# Slack update

Only the chief operator posts, and only in `#all-guardentra`. Lane threads never post in Slack.

Daily update, at most ten lines:

- **Done**: merged or verified items, each with its PR or issue link.
- **In progress**: lane and issue, one line each.
- **Waiting on owner**: each gate ask, linking its approval packet.
- **Next**: the one or two items picked next.

Post at once, outside the daily update, only for an owner gate ask or a production incident.

Never post secrets, customer data, personal data, internal hostnames or tokens. Link GitHub instead of pasting logs.
