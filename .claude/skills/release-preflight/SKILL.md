---
name: release-preflight
description: Use when preparing a staging promotion or production release: pin the SHA, run read-only preflight and staging journeys, and hand the owner one approval packet.
---

# Release preflight

Follow `docs/release/STAGING_PROMOTION.md` and `docs/release/GO_LIVE_E2E.md`. This skill is the short checklist.

1. Pin one SHA. Record what production, `main`, the RC and `deploy/staging` serve now (App Hosting rollout revision, not just git).
2. Staging: after the RC merge, confirm the rollout serves that SHA, then check that `post-release-qa.yml` smoke and regression ran green on it. Run the journey with `suite=journey`, `ref=deploy/staging`, `target=staging`. List every step marked EXTERNAL.
3. Rollback: name the exact rollback image and ruleset, confirm the image has a keep rule, and rehearse on staging if the rules changed. Order: app first, then rules on the way up; rules first, then app on the way down.
4. Production: run the read-only preflight script from the release folder. Do not run any changing step yourself; cloud-changing commands are pasted by the owner.
5. Give the owner ONE packet: task and PR, pinned SHA, environment, each operation, risks and rollback, evidence links, and the STOP point. Then wait for an explicit "deploy production".
6. After the deploy, record the revision, ruleset id and smoke result on the release issue. CI green is not deployment evidence.
