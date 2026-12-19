---
name: rules-change
description: Use for any change to firestore.rules or storage.rules: write negative tests first, run the emulator suites, and keep the deploy as a separate owner-approved step.
---

# Firestore or Storage rules change

Rules decide tenant isolation, so every change needs a test that proves a forbidden write or read is refused.

1. Read the current rule and its tests: `firestore.rules` with `src/tests/firestore.rules.test.mjs`, or `storage.rules` with `scripts/run-storage-rules-tests.mjs`.
2. Add the negative cases first (other tenant, unclaimed invite seat, anonymous portal session, wrong role, frozen field). Run them and confirm they fail against the old rule.
3. Change the rule. Keep helpers (`isOrgMember`, `callerSeatSettled`, `seatCountAppliedCreateOk`) instead of inlining copies.
4. Run `npm run test:firestore-rules` and `npm run test:storage-rules`. Behind an HTTPS proxy the storage suite can fail for proxy reasons; unset `HTTPS_PROXY` for the emulator run and say so in the PR.
5. In the PR, state: which collections change, the negative tests added, and the rollback ruleset.
6. Merging does not deploy rules. Staging and production rules publishes are separate owner-run scripts with a readback of the released ruleset id. Never publish RC rules to production without the owner's explicit OK.
