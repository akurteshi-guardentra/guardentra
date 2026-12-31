# GuardEntra Project Transitions

Append-only verified transition log. Never rewrite an earlier entry to conceal a correction; append a correction citing the superseded entry.

## Required entry

Date/verifier; issue; previous → new state; branch/commit/PR; checks; deployment target and revision/ruleset or `NOT DEPLOYED`; repository/live reconciliation; evidence; blockers; next authorized action; remaining owner authorization.

## 2026-08-14 — P0-1 repository completion and live-state correction

- Issue: #10 / P0-1
- Repository: PRs #23/#24 are `MERGED`; `main` is `2aae09a237b615ecd78ec5bb6f3b67723a952c36`.
- Checks: lint PASS; lifecycle 8/8 PASS; Firestore emulator 36/36 PASS; build PASS; required CI PASS.
- Rules: `DEPLOYED` to `guardentra-7f582`; live rules match P0-1 source.
- Application: PR #23/#24 client is `NOT DEPLOYED`; public site remains on `build-2026-08-10-001` / `aa213558d6ce40d89060e96f2d72db660f1230f1`.
- Reconciliation: **MISMATCHED**. Old client submits but lacks intended close/snapshot payload.
- Permitted wording: code merged and rules live; intended behavior not fully live verified.
- Next: prepare production-equivalent application rollout; no deploy without explicit owner command.

## 2026-08-14 — Framework track recorded

- Issues #25–#32 created.
- #25 ready; #26/#32 blocked; #27–#31 not ready.
- Deployment: `NOT DEPLOYED`.
- Next: #25 inventory after current P0 reconciliation.

## 2026-08-14 — Project-control protocol started

- Issue #33.
- Transition: continuity proposal → authorized documentation work.
- Deployment: `NOT DEPLOYED`.
- Next: commit and PR; no merge or deployment.

## 2026-08-14 — P0-1 application rollout and live-bundle verification

- App Hosting serves application commit `2aae09a237b615ecd78ec5bb6f3b67723a952c36` on `guardentra.com`.
- PR #35 merged at `2ca586db1f10266577cbc0a29ff363ac2b2377aa`; probe/documentation only.
- Live probe: PASS for current FastTrack spine and P0-1 markers `submittedSnapshot`, `correctionReopenedAt`, and `portalOpen:!1`.
- Reconciliation: product application code and rules are deployed; `main` is ahead only by probe/docs.
- Limitation: bundle-marker verification is not a production end-to-end vendor submission.
- Next: merge issue #33 governance after required checks, then issue #11 investigation.

## 2026-08-14 — P0-2 investigation complete; implementation issue opened

- Verifier: owner-authorized GitHub metadata + documentation PR.
- Issue #11: previous `open investigation` → **CONFIRMED DEFECT / investigation complete / closed**. Verdict is **not FIXED**.
- Issue #37: created, **approved, not started**. Title: `[P0-2] Authoritative evidence states and backend-only trust enforcement`. Owner decision: **Option B**. Writer `tool:antigravity`; optional `review:codex`.
- PR #36: **closed unmerged** (`REQUEST CHANGES`). Head `eecdd3561b53b6f887096af339f6355826cc1f33` on `fix/p0-2-evidence-before-scan` **retained**. Do not merge or deploy.
- Repository `main`: `8d3e66e76e0e75ce7f9e64c05c985173310c2f42` (verified). Product code for P0-2 **not** on `main`.
- Checks for this documentation PR: as reported on the PR.
- Deployment: **NOT DEPLOYED**. Production application/rules **unchanged**. **P0-1 remains live.** **No malware scanner exists.**
- Reconciliation: live still matches P0-1; P0-2 trust enforcement is not live.
- Next authorized action: implement #37 after owner start; merge this documentation PR only if the owner later authorizes merge. No production deploy.

## 2026-08-15 — P0-2 Option B implementation (repository only)

- Verifier: Cursor (`tool:cursor` reassigned from Antigravity by owner).
- Issue #37: previous `approved, not started` → **implemented on feature branch / PR opened**. Not merged. Not live verified.
- Starting `origin/main`: `dbcd2c4d97a0de307eba2aa27c88030e5e45e580`.
- Branch: `fix/p0-2-authoritative-evidence-states`.
- Commit: `e944e451d6feba49340446b3588e47ae2a6c8be5`.
- PR: https://github.com/akurteshi-guardentra/guardentra/pull/39 (**open, not merged**).
- PR #36 remains closed unmerged. That branch was not used.
- Checks (local): `npm run lint` PASS; `npm test` 1/1 PASS; `npm run test:vitest` 160/160 PASS; `npm run test:firestore-rules` 39/39 PASS; `npm run test:storage-rules` 14/14 PASS; `npm run build` PASS.
- Deployment: **NOT DEPLOYED**. Production unchanged. **P0-1 remains live.** **No malware scanner exists.** `clean` is never produced by metadata validation.
- Limitations: malware scanning out of scope; evidence remains `scan_pending` after `validated`; AI/approval treat non-`clean` as untrusted.
- Next: Codex security review; owner merge authorization separate from deploy.

## 2026-08-15 — PR #39 merged at rejected head (emergency)

- Verifier: Cursor (`tool:cursor`).
- GitHub merged PR #39 at 2026-08-15T10:55:20Z. This writer did **not** merge it.
- Rejected reviewed HEAD: `6acbd63de0b52a1697d16221ac5eb1be4a916124` (Codex REQUEST CHANGES).
- Merge commit on `main`: `85f718de43b19fa9a8d10312d726d2bf0899aaeb`.
- Security blockers reached `main`. Corrective commit `8e9aa693bc8589ec2c6b5b2461a3b98563572146` was **not** in that merge.
- Deployment/rollout: **UNKNOWN — VERIFY APP HOSTING ROLLOUT**. Not deployed by this task.

## 2026-08-15 — Post-merge P0-2 security recovery (repository only)

- Verifier: Cursor (`tool:cursor`).
- Branch: `fix/p0-2-post-merge-security-recovery` from `origin/main` `85f718de43b19fa9a8d10312d726d2bf0899aaeb`.
- Cherry-pick source: `8e9aa693bc8589ec2c6b5b2461a3b98563572146` (no conflicts).
- Additional: reviewer downloads require matching Storage generation + path. Implementation commit `42ef2176158b2afb3df3cfa186d5ddff15f6c0f7`.
- Corrective PR: https://github.com/akurteshi-guardentra/guardentra/pull/40 (**open, not merged**). Recovery HEAD `1561ef1`.

## 2026-08-15 — PR #40 Codex REQUEST CHANGES (remediate + legacy keys)

- Verifier: Cursor (`tool:cursor`).
- `remediate` is not terminal; terminal lock is `approved` / `conditional` / `rejected` only.
- Trust lookup/merge recognizes raw, PR #39 `__`, and canonical percent-encoded keys. New writes use `FieldPath` + canonical encoding only.
- Deployment: **NOT DEPLOYED**. **NOT MERGED**. Rollout of `85f718d`: **UNKNOWN — VERIFY APP HOSTING ROLLOUT**.
- Next: Codex re-review of PR #40. HEAD `a163cbad205481235c37676f46f15ce0adab4dcc`. Local: lint PASS; test 1/1; vitest 187/187; firestore-rules 42/42; storage-rules 19/19; build PASS.
- Checks (local): `npm run lint` PASS; `npm test` 1/1 PASS; `npm run test:vitest` 178/178 PASS; `npm run test:firestore-rules` 42/42 PASS (includes P0-1 correction reopen); `npm run test:storage-rules` 19/19 PASS; `npm run build` PASS.
- Deployment: **NOT DEPLOYED BY THIS TASK**. Rollout of `85f718d`: **UNKNOWN — VERIFY APP HOSTING ROLLOUT**.
- Limitations: no malware scanner; metadata validation never produces `clean`; reviewer download stays fail-closed until an authoritative scanner writes `clean`.
- Next: independent Codex security review. Do not merge. Do not deploy. Do not reopen PR #39.

## 2026-08-15 — PR #40 production recovery (deploy production recovery)

- Verifier: Cursor (`tool:cursor`). Owner phrase: `deploy production recovery`.
- Old `main`: `85f718de43b19fa9a8d10312d726d2bf0899aaeb`. PR #40 head: `e54fcc2eb02c5439794d8dddc9846ee9fcaf6938`. Squash merge: `8ea4b24e1a15b03e518de8d928d56d7491bc8599`. GitHub `reviewDecision` unset at merge; no Codex APPROVE object on the head.
- Storage previous `ebffb056-6adb-4522-8086-061ecf70064e` → live `7bf9df8c-474f-4100-b5cc-77d019d7b2a9` (`releases/firebase.storage/guardentra-7f582.firebasestorage.app`). Published text: portal read is matching open session only; attachments `allow read: if false`.
- Firestore `(default)` previous `6a2b8292-1fc2-41da-b77b-48dd5165071b` → live `c12a5117-1675-4775-b25b-ca463b36e7dc` (`releases/cloud.firestore`). Live text includes `orgPreservesEvidenceTrust()` and `orgDeniesClientDecisionWrites()`. AI Studio ruleset `546970cd-d45f-48c0-85c3-5cf73c0016b2` unchanged.
- App Hosting previous `guardentra-build-2026-08-15-001` (`sha256:b2afbc7d81ac403c1a5999e9f8d087ba0c41faef7a765f15270c1fd78c320da9`) → **100%** `guardentra-build-2026-08-15-002` (`sha256:211e44bd9551d7c99966e4b74db5bead8510ca568520af57674539ebe8c01fa0`), created `2026-08-15T16:56:48Z`, Ready `2026-08-15T16:57:40Z`. Rollback remains `guardentra-build-2026-08-14-006`.
- Live checks: homepage 200; `/login` 200; `npm run verify:live` PASS (P0-1 portal markers); unauthenticated org/portal APIs 401 except `POST /api/org/assessment-decision` 400 on empty body. Live bundle contains `/api/org/assessment-decision` and `/api/org/archive-empty-assessment`. Dedicated test-assessment SDK matrix **BLOCKED/NOT RUN**.
- **No malware scanner exists.** Metadata validation does not produce `clean`. Reviewer download remains fail-closed without authoritative `clean` + matching path + generation.
- Issue #37: **OPEN** (dedicated live SDK verification not completed).

## 2026-08-15 — PR #40 dedicated live verification (mixed)

- Verifier: Cursor (`tool:cursor`). Disposable org `6b61d58cdd61427ca7fa` assessments A–D (synthetic PDF only). No customer assessments used. No `clean` fabricated.
- Historical audit: **14** `assessments` documents; **0** `evidenceTrustByStoragePath` maps; **0** `state=clean` (object or string); **0** terminal `decisionOutcome`/`decidedAt`. No assessment `updateTime` in 2026-08-15T10:56Z–16:54Z.
- PASS: org client trust/decision writes 403; ordinary vendor field write 200; org Storage SDK portal/attachment reads 403; portal A→A 200 / A→B 403; portal read after submit close 403; propose-answers none 401 / org 403 / cross 403 / bound 200; unauthenticated valid-shaped decision **401**; P0-1 submit 200 then rewrite 403.
- FAIL: `/api/org/evidence-download` and `/api/org/attachment-download` **500** (`getStorage().bucket()` — bucket name not specified). `/api/org/assessment-decision` after successful remediate: rejected/second terminal **500** (`decisionNotes` undefined in Firestore `update`). Concurrent: 500 + 200, not 409.
- **No malware scanner exists.** Metadata validation does not produce `clean`.
- Issue #37 **OPEN**. PR #43 remains open (do not merge until owner instructs). Do not deploy a follow-up from this task.

## 2026-08-17 — PR #44 production recovery deployed and live-verified

- Verifier: Cursor (`tool:cursor`). Owner phrase: `deploy production recovery`. Documentation close-out only in this PR; **no further deploy**.
- Supersedes, as **current** live state, the 2026-08-15 notes that dedicated verification was **BLOCKED/NOT RUN**, that the live matrix still had **500** failures, and that #37 must stay open **because verification is incomplete**. Those 2026-08-15 entries remain historical fact for that date.
- PR #44 head: `1e90a37507b4623aba3f7f855ff28f07bc345657`. Squash merge on `main`: `d233eaa09fa7cd0b0c9f5a4518ae2850f7d34eb9`.
- Project `guardentra-7f582`; region `us-central1`; App Hosting backend `guardentra`.
- Auto-roll on merge to `main` **did not start**. Manual build+rollout of the exact merge SHA succeeded: revision `guardentra-build-2026-08-17-001` at **100%**. Image `sha256:9031ec3eb08516847c42e3db47f589cd37642d22f59dc405901532464e519659`. Rollback: `guardentra-build-2026-08-15-002`.
- Firestore and Storage rules were **unchanged in PR #44 and NOT redeployed**. Live rulesets remain Firestore `c12a5117-1675-4775-b25b-ca463b36e7dc` and Storage `7bf9df8c-474f-4100-b5cc-77d019d7b2a9`.
- Bundle/unauth checks: `npm run verify:live` **PASS**; homepage **200**; `/login` **200**; unauthenticated evidence/attachment downloads **401**.
- 2026-08-17 synthetic live matrix **PASS** (disposable org `a48bc751f6b948cea3bf`, label `P0-2-DISPOSABLE-LIVE-VERIFY-2026-08-17T14-18-41-852Z`; synthetic PDF only; no customer assessments; **no fabricated `clean`**):
  - Attachment signed URL: **200**; bad path **400**.
  - Reviewer evidence download: controlled **403/400**, **no 500**.
  - Remediate → no-notes terminal (`rejected`): **200**.
  - Same assessment, second terminal: **409**.
  - Concurrent terminals: exactly **200 + 409**.
  - Client decision/trust writes: **403**.
  - Portal isolation: **PASS**.
  - P0-1 submit lock: **PASS**.
  - Live matrix used `rejected` as the no-notes terminal after remediate. Remediate → approved note-clearing **PASS** on PR #44 unit tests (`1e90a37` / merge `d233eaa`); a separate live remediate → approved assessment was not executed in this matrix.
- **No malware scanner exists.** Authoritative `clean` still requires real scanner state + matching path + generation.
- GitHub auto-closed #37 when PR #44 merged (before live verification). #37 was **reopened** for this ledger/governance close-out and **remains OPEN** until PR #43 merges. Do not start #41 or #42 yet. Do not change App Hosting traffic from this documentation task.

## 2026-08-17 — P0-2 ledger close-out completed

- Verifier: GitHub repository state.
- Issue #37: previous `OPEN pending ledger` → **CLOSED / COMPLETED**.
- PR #43: **MERGED** at `0f07657620d853cd9228ed58cf29b7d7e9960b73`.
- Repository/live reconciliation: PR #43 is documentation-only; it records the already-deployed PR #44 recovery and does not create a new deployment.
- Deployment: **NOT DEPLOYED by PR #43**. Last live-verified App Hosting revision remains `guardentra-build-2026-08-17-001` from PR #44 recovery.
- Limitation remains: **no malware scanner exists**; do not fabricate authoritative `clean`.
- Next authorized action: proceed to the next owner-authorized P0 workstream; historical entries above remain unchanged.

## 2026-08-18 — P0-F1 inventory merged; P0-F2 dependency satisfied

- Verifier: GitHub PR/issue/main state plus owner-provided Codex approval.
- Issue #25: previous `OPEN / inventory in review` → **CLOSED / COMPLETED**.
- PR #45: feature head `0455ac9e385e26b8087076823dbf2570d1de6880` → **MERGED** by squash at `f0f085d701340747963ef28e46ecd92eb9baf579` on `main` at 2026-08-18T22:11:01Z.
- Exact PR files: `docs/compliance/FRAMEWORK_INVENTORY.md`, `docs/compliance/FRAMEWORK_RIGHTS_REGISTER.md` only.
- Checks before merge: required GitHub `verify` PASS (workflow `32164889915`, job `95802062104`); optional Codex re-review reported **APPROVE** against exact feature head.
- Inventory result on `main`: 54 `controlKey`s, 8 framework packs, 3 mapping subsystems, 112 claim rows. Rights/provenance states remain conservative `unknown` absent stronger owner/publisher/counsel evidence.
- Deployment: **NOT DEPLOYED**. PR #45 is documentation-only; no Firebase rules, App Hosting, traffic, infrastructure, application behavior, or runtime transition is established by the merge.
- Issue #26 dependency on #25 is now satisfied; issue remains open and has been reconciled to `status:ready`.
- Repository/live reconciliation: `main` advanced to `f0f085d...`; last explicitly live-verified application state remains the PR #44 deployment recorded above.
- Next authorized action: review/merge the separate ledger close-out PR if desired, then start #26 on a fresh one-writer branch. No deployment without separate explicit owner authorization.

## 2026-08-19 — P0-F2 safe framework wording merged

- Verifier: GitHub PR/issue/main state.
- Issue #26: previous `OPEN / READY after #25` → **CLOSED / COMPLETED**.
- PR #47: **MERGED** by squash at `a213981ae6f9e252fa5880f4f2a19b3d31663ca4` on `main`.
- Scope: product wording corrections, `FRAMEWORK_CLAIM_DISPOSITION.md` (112 claim rows), safe pack wording helpers, and focused tests. Preserves conservative rights/provenance posture; does **not** claim official certification/partnership where unsupported.
- Checks: required GitHub `verify` PASS before merge (as reported on PR #47).
- Deployment: **NOT DEPLOYED to `guardentra-7f582` by this merge alone** for the purposes of this ledger refresh. Staging subsequently deployed `a213981` separately (see below). Production-equivalent `guardentra-7f582` traffic remained on prior build until/unless separately authorized.
- Next authorized action: staging infrastructure and verification; merge ledger PR #46 when owner authorizes.

## 2026-08-20 — Staging Firebase project established

- Verifier: owner-authorized GCP/Firebase provisioning (`admin@guardentra.com`).
- Transition: named staging project absent → **`guardentra-staging` established** (project number `965959469996`, org `280975227603`, billing linked).
- Enabled: Firestore `(default)`, Firebase Auth (email/password, anonymous, Google), Storage bucket `guardentra-staging.firebasestorage.app`, web app, Secret Manager placeholders, Developer Connect to GitHub `test` branch.
- Deployment: infrastructure provisioning only; **no change to `guardentra-7f582` runtime**.
- Next: pre-deploy wiring (secrets, IAM, App Hosting backend).

## 2026-08-20 — Git `test` branch aligned to release candidate

- Verifier: Git remote state.
- Branch `test`: established/verified at `a213981ae6f9e252fa5880f4f2a19b3d31663ca4` (matches `main` release candidate).
- Deployment: **NOT DEPLOYED** (branch pointer only).

## 2026-08-21 — Staging App Hosting deployment live

- Verifier: Firebase App Hosting API + live HTTP checks.
- Target: project `guardentra-staging`; backend `guardentra-staging`; region `us-central1`; Git branch `test`.
- Release commit: `a213981ae6f9e252fa5880f4f2a19b3d31663ca4`.
- Build: `build-2026-08-21-002` **READY**.
- Rollout: `rollout-2026-08-21-001` **SUCCEEDED** at **100%**.
- URL: `https://guardentra-staging--guardentra-staging.us-central1.hosted.app` — homepage **200**; `/api/health` **200**.
- Runtime: `AUDIT_SPINE_ENABLED=false`; `APP_ENV=production` from shared `apphosting.yaml`.
- Production reconciliation: **`guardentra-7f582` unchanged** — no staging operation deployed application code, rules, traffic, or data to production-equivalent project.
- Next: deploy staging Firestore/Storage rules; portal E2E gate.

## 2026-08-21 — Staging Firestore and Storage rules deployed

- Verifier: Firebase Rules API releases + emulator/live denial checks.
- Firestore release: `projects/guardentra-staging/releases/cloud.firestore` → ruleset `ca5b4258-18e2-4d79-880b-b1a4e9129585`.
- Storage release: `projects/guardentra-staging/releases/firebase.storage/guardentra-staging.firebasestorage.app` → ruleset `6a4560f0-deac-4dd7-be16-a274e4bb8b56`.
- Checks: Firestore emulator **42/42 PASS**; Storage emulator **19/19 PASS**; live unauthenticated/anonymous denial checks **PASS**.
- Production reconciliation: **`guardentra-7f582` rules unchanged** (Firestore `c12a5117-1675-4775-b25b-ca463b36e7dc`; Storage `7bf9df8c-474f-4100-b5cc-77d019d7b2a9`).
- Next: final staging portal E2E gate.

## 2026-08-21 — Staging portal E2E troubleshooting (historical; superseded)

- Verifier: Cursor staging gate attempt.
- Symptom: `POST /api/portal/session` returned HTTP **500** (`PERMISSION_DENIED` — Admin SDK targeted wrong project until `GCLOUD_PROJECT`/`FIREBASE_STORAGE_BUCKET` set; App Hosting compute SA lacked Firestore/Auth access initially).
- Secondary: `gcloud logging read` quote-parsing failure (**exit 2**) during mid-gate probe — tooling error only.
- Status: **SUPERSEDED** — not a current blocker. Do not treat as live staging state.
- Superseded by: runtime env on Cloud Run revision `guardentra-staging-00002-lrg`, IAM grants for App Hosting compute + Storage rules agents, and successful final E2E below.

## 2026-08-21 — Final staging portal E2E PASS

- Verifier: owner-authorized synthetic fixture gate (`STAGING_PORTAL_E2E` / `stagingTest` tagged data; no real PII).
- Target: `guardentra-staging`; `PORTAL_API_BASE=https://guardentra-staging--guardentra-staging.us-central1.hosted.app`; staging Firebase client config (not `guardentra-7f582`).
- Mode: **`[mode: scoped-token]`** — anonymous fallback would have been **FAIL**.
- Results (**all PASS** at final verification): authenticated staging org login; portal token mint; scoped `portalAssessmentId` claim; Assessment A access; Assessment B isolation; Firestore cross-assessment read/write denial; Storage cross-assessment denial; scoped Assessment A Storage upload/read; submit; post-submit lock; invalid/missing assessment fail-closed.
- Synthetic fixtures: created for gate, then **deleted** (`CLEANUP=DELETED_SYNTHETIC_FIXTURES`). No production IDs or customer data used.
- Production reconciliation: **`guardentra-7f582` unchanged** — App Hosting `build-2026-08-18-002` at **100%** on branch `main`; rulesets unchanged.
- Remaining follow-up (not part of this ledger merge): persist `GCLOUD_PROJECT` / `FIREBASE_STORAGE_BUCKET` in committed App Hosting config before next staging rollout.
- Next authorized action: merge ledger PR #46; no production deploy implied.

## 2026-08-23 — Ledger PR #46 refresh (documentation only)

- Verifier: Cursor (`tool:cursor`); owner authorization: documentation-only refresh of existing PR #46.
- Branch: `docs/p0-f1-merge-ledger-closeout` reconciled onto `origin/main` `a213981ae6f9e252fa5880f4f2a19b3d31663ca4`.
- Files: `docs/agent-ops/PROJECT_STATE.md`, `docs/agent-ops/PROJECT_TRANSITIONS.md` only in this commit.
- Deployment: **NOT DEPLOYED — DOCUMENTATION RECONCILIATION ONLY**.
- Reconciliation: records P0-F2 merge, staging establishment/deployment/rules/portal E2E PASS, and unchanged production-equivalent `guardentra-7f582`. Clarifies intended architecture (`test` → `guardentra-staging`; `main` → `guardentra-prod`) vs current live legacy.
- Next authorized action: owner merge of PR #46 when satisfied. No production deployment authorized by this PR.

## 2026-08-27 — Production release acceptance (guardentra-prod LIVE; domain unchanged)

- Verifier: Cursor (`tool:cursor`). Owner phrases: `deploy production`, `deploy production rules`, then release-acceptance closeout (docs only; **no domain cutover**).
- Transition: `guardentra-prod` absent/unverified → **provisioned + App Hosting LIVE + rules LIVE + scoped portal E2E PASS**; public domain **unchanged** on legacy.
- Repository candidate / deployed application SHA: `29171a64078e3943149dccf63d8caa7650ad0125`.
- App Hosting: project `guardentra-prod`; backend `guardentra-prod`; build `build-2026-08-27-001` **READY**; rollout **SUCCEEDED** at **100%**; revision `guardentra-prod-build-2026-08-27-001`; automatic rollouts **DISABLED**.
- Hosted URL: `https://guardentra-prod--guardentra-prod.us-central1.hosted.app` — homepage **200**; `/api/health` **200**.
- Firestore rules: release `projects/guardentra-prod/releases/cloud.firestore` → ruleset `2e9c308d-9889-4b16-8d55-63b4c77e5ce4`.
- Storage rules: release `projects/guardentra-prod/releases/firebase.storage/guardentra-prod.firebasestorage.app` → ruleset `76913163-f67e-44d6-b262-6362447d8726`.
- IAM: `roles/datastore.viewer` granted to `service-191663365586@gcp-sa-firebasestorage.iam.gserviceaccount.com` (Storage rules `firestore.get()`).
- Portal security gate: **PASS** — mode **`[mode: scoped-token]`**; A→B isolation **PASS**; submit/lock **PASS**; Storage isolation **PASS**; synthetic assessment/org fixtures **deleted**.
- Auth: Email/password ENABLED; Google ENABLED; Anonymous DISABLED.
- **No malware scanner exists** / **NOT IMPLEMENTED**.
- Legacy public domain: `https://guardentra.com` still on `guardentra-7f582` backend `guardentra`, traffic **100%** `build-2026-08-22-001`; custom domain `guardentra.com` **HOST_ACTIVE / OWNERSHIP_ACTIVE / CERT_ACTIVE**.
- DNS snapshot (read-only): `guardentra.com` A `35.219.200.15` TTL ~1799s; `www` CNAME → `guardentra.com` TTL ~1799s; NS `dns1/dns2.registrar-servers.com` TTL ~1800s; TLS CN=`guardentra.com`, issuer Google Trust Services WR3.
- Cutover: **NOT AUTHORIZED / NOT PERFORMED**.
- Residual: synthetic Auth user `gate-noclaim-1787847305230@guardentra-test.invalid` (uid `yut6NIvWCeZXBYAQE2v71yXIPP52`) — **SYNTHETIC AUTH CLEANUP — OWNER AUTHORIZATION REQUIRED**.
- This documentation PR: docs-only; **NOT DEPLOYED**; does not change DNS, App Hosting traffic, or rules.
- Next authorized action: owner merge of this docs PR when satisfied; separate explicit command required for Auth cleanup and for any `guardentra.com` cutover.

## 2026-09-01 — PR #48 finalize: production SHA ledger clarification (docs only; no cutover)

- Verifier: Cursor (`tool:cursor`). Owner authorization: finalize PR #48 ledger wording; merge when CI green; **no public traffic cutover**.
- **Production application release SHA:** `29171a64078e3943149dccf63d8caa7650ad0125`. This is the deployed application SHA. Documentation-only repository commits may advance `main` without changing the deployed production application while automatic production rollouts remain **DISABLED**.
- Synthetic Auth cleanup (uid `yut6NIvWCeZXBYAQE2v71yXIPP52`): owner authorized 2026-09-01; **BLOCKED** this session — GCP/Firebase OAuth reauth required (`invalid_rapt` / non-interactive refresh failure). Re-run after interactive `gcloud auth login --update-adc`.
- Domain migration preparation (`Migrate a domain` on `guardentra-prod`): **BLOCKED** same credential failure; no custom domain API create performed this session.
- Public traffic: `guardentra.com` remains on legacy `guardentra-7f582` / backend `guardentra` / build `build-2026-08-22-001`.
- Deployment: docs merge must **NOT** trigger application rollout (automatic rollouts **DISABLED** on `guardentra-prod`).

## 2026-09-07 — P0 Firebase client environment isolation (code PR; NOT DEPLOYED)

- Verifier: Cursor (`tool:cursor`). Owner authorization: audit, implement fix, commit, push, open PR; **DO NOT MERGE / DEPLOY**.
- Confirmed defect: `src/firebase.ts` resolved `VITE_FIREBASE_* || firebase-applet-config.json` per field; shared `apphosting.yaml` supplied only `VITE_FIREBASE_API_KEY` at BUILD → staging Vite bundles could mix staging API key with demo `guardentra-7f582` projectId/authDomain/bucket/appId (onboarding permission-denied / empty staging tenant).
- Staging before fix: **MIXED** (live build `build-2026-09-07-001` / SHA `9f5e67b…` BUILD vite vars = `VITE_FIREBASE_API_KEY` only). App Hosting Environment name: **unset**.
- Production before fix: **SAFE** (BUILD overrideEnv includes full `VITE_FIREBASE_*` name set on backend `guardentra-prod`; Environment name = `prod`). Values not printed.
- Fix strategy: fail-closed coherent resolver (`src/lib/firebaseClientConfig.ts`); `apphosting.staging.yaml` + `apphosting.prod.yaml` (+ preferred `apphosting.production.yaml`); docs update.
- Deployment: **NOT DEPLOYED**. Rules/DNS/IAM/data: **unchanged**.
- Remaining operator actions: set staging Environment name → `staging`; merge PR when authorized; separate **deploy staging** command; optional rename prod Environment `prod` → `production`.


## 2026-09-15 — PR #52 merge + staging durable Cloud Tasks scanner LIVE VERIFIED (P0 scanner workstream CLOSED)

- Verifier: Cursor (`tool:cursor`). Owner authorized merge of PR #52; production deploy **not** authorized.
- Transition: P0 authoritative evidence malware scanner repository work → **MERGED**; staging durable delivery → **LIVE VERIFIED**; production scanner → remains **NOT DEPLOYED**.
- Feature tip: `39fde456312586b1fff36a9cd68c13656ca6fa39`.
- Merge commit / `main` tip: `a322f96146976a98a2b2ee800fdac7cce1af0380`.
- Post-merge CI: run **#170** / `34902620059` **SUCCESS**.
- Staging App Hosting: revision `guardentra-staging-build-2026-09-14-001`; build `build-2026-09-14-001`; rollout `rollout-2026-09-14-001`; traffic **100%**; source SHA matches feature tip; delivery `cloud_tasks`; queue `evidence-malware-scan` **RUNNING**.
- Durability (#8H-E): queue pause → portal validate → `scan_pending` + Cloud Task exists outside process → resume → terminal. Clean **PASS** (clamav/clean). EICAR **PASS** (quarantined/infected/Eicar-Test-Signature). Generation binding **PASS**. Idempotent deterministic task identity **PASS**.
- Informational limitation retained: live G1 stale-generation Cloud Task was not directly observed via `describe` during first pass; final G2 binding **PASS**; exact-tip automated `stale_generation` ACK **PASS**.
- Production (`guardentra-prod`): **UNCHANGED** — still `build-2026-08-27-001` at **100%**; scanner **NOT DEPLOYED**; no production secrets/DNS/IAM/Eventarc changes from this workstream.
- P0 authoritative evidence scanner workstream: **CLOSED**.
- This documentation update (Issue #53 / Action #9A): docs/governance only when committed; **NOT DEPLOYED**; does not authorize production scanner rollout.

## 2026-10-08 — Issue #74 migration correction and named-staging preparation evidence

- Writer/verifier: Codex, single preparation writer; Owner authorized continuation of
  existing preparation. No new automation or parallel branch writer created.
- PR #183 remains draft/unmerged on `infra/named-staging-audit-74`.
- Verified code checkpoint: `9cd2584ce2d6966e77ff499e3a49769ec8b2e21d`, parent
  `766f8bdd11fcfa1296e36a56e3496a04584193e3`.
- Confirmed defect: `002_roles.sql` used invalid `DO $ ... $;` delimiters; replaced with
  matching `$audit_roles$` delimiters. NOLOGIN role and existing privileges retained.
- PostgreSQL 16.15 job: first and repeated migration execution PASS; authenticated
  application login's allowed appends/outbox/metadata operations and forbidden
  mutation/DDL/elevation contract PASS. Synthetic disposable CI database only.
- All three Terraform roots validated without cloud auth or remote backends. Google
  provider 6.50.0 locks include Linux/Windows amd64 checksums.
- Exact-code runs: infra-ci 37712224946 SUCCESS, CI 37712224826 SUCCESS.
- Added preparation-only local-state backend bootstrap; proposed staging bucket and
  bucket-scoped operator binding are NOT PLANNED/APPLIED against live Google Cloud.
- Owner's Windows email changes and isolated local SQL correction were not touched.
- No cloud mutation occurred in this turn. Owner's earlier Service Networking API
  enablement is retained as baseline evidence, not hidden by a zero-change assertion.
- NOT DEPLOYED; production unchanged by this preparation. Final plans, identity/TLS,
  cost/retention/residency decisions, approvals and live #74 acceptance remain pending.

## 2026-10-09 — #74 state-isolation prerequisite identified (preparation only)

- Current verified prior head: `193343d95ce2002d6e167db81ed01bcdf9ea5ad8`, draft PR #183.
  Both exact-head workflows SUCCESS: CI 37712508453, infra-ci 37712508458.
- Authenticated Owner evidence: candidate state bucket lookup 404; operator
  `user:admin@guardentra.com` has project Owner; runtime has project-wide Storage
  Object Viewer and overlapping broad Firebase roles.
- Public Google role reference confirms Firebase Admin also has Storage object access.
  Bucket-scoped operator grants do not remove inherited access.
- Transition: original same-project bootstrap candidate -> BLOCKED pending isolation
  design. Added read-only role inventory collector and default-false approval gate.
- No live role removal, grant, bucket creation, state write, API enablement or deployment.
- Next prerequisite: run the collector, reconcile all overlapping permissions and
  review isolated-backend versus same-project IAM correction scope with the Owner.

### 2026-10-09 — Isolation gate ordering clarification

- The initial preparation used an Owner-design-approval flag before plan. Corrected
  to `state_isolation_review_complete`: record the technical isolation review, prepare
  the concrete plan, then request Owner approval before cloud apply. The gate is not
  proof of live access denial and cannot grant deployment/IAM authority.


## 2026-10-09 — #74 predefined-role collector command correction

- Owner's collector at `0f3a28e9c35e2d3ca63e8b090fb4844ba5ee35c7` failed on
  `roles/datastore.user`: predefined roles cannot receive a project/organization parent.
- Corrected global predefined-role requests to use `--billing-project=guardentra-staging`;
  other fixed metadata calls retain `--project=guardentra-staging`.
- Added Windows PowerShell 5.1 mocked-command regression tests: scope arguments,
  overlapping Storage permissions, deduplication, failed request/no report and
  existing-report preservation. No live credentials or cloud writes in these tests.
- Prior AST-only CI did not catch this semantic error. Corrected-head CI pending.
- Report collection and state-isolation review remain pending. No apply, deployment,
  live IAM change, merge or change to the Owner's Windows worktrees.


## 2026-10-09 — #74 full IAM inventory narrows state proposal

- Verified collector code head `d899176e8eb7b4b377fbfec8f509b82927d3c697`:
  CI 37870790611 SUCCESS (including Windows mocked-command regressions), infra-ci
  37870790765 SUCCESS. Owner's live collection succeeded; capture time
  `2026-10-09T01:45:34.8278659Z`.
- Full metadata confirms project `965959469996`, direct organization `280975227603`,
  and four unconditional overlapping Storage roles on staging runtime.
- Subsequent returned organization IAM grants only admin@guardentra.com; runtime
  account Token Creator is a self-grant. SDK account has no account-level bindings;
  project-level SDK Token Creator/Storage Admin grants still exist.
- No dedicated state project found in returned active direct-child project metadata;
  no exhaustive folder/indirect-access or live denial assertion is made.
- Recommended preparation route: separate state-only project proposal. Same-project
  bootstrap remains blocked; new root/plan waits for billing/policy/name metadata.
- Added proposal and narrow release/task/ledger reconciliation. No cloud mutation,
  API enablement, token generation, plan/apply, merge or deployment in this review.


## 2026-10-09 — #74 guarded isolated state root prepared, not applied

- Starting preparation head `7b83f357eaff7995a3c4cb16b18b3d3dbe623212`; exact-head
  CI 37872539201 and infra-ci 37872539214 verified SUCCESS before new edits.
- Owner reauthenticated. Billing metadata confirms staging account
  `019203-E57CB3-666105`; Resource Manager fallback returned seven org policies after
  orgpolicy API SERVICE_DISABLED. Candidate bucket 404, candidate project 403:
  global availability is not proven. No API enablement performed.
- Added a separate fixed-project/organization/billing/human-operator root, protected
  project/bucket, required billing input and default-false technical review precondition.
  Added six mocked plan guardrails to CI; no live Google calls in routine CI.
- Corrected earlier network-free intent: provider false auto-network flag cleans up a
  transient new-project default network and enables Compute API there. These side
  effects require explicit future bootstrap scope, with no staging network modification.
- New head validation pending. No real plan, state/backend writes, apply, IAM mutation,
  project creation, rollout, merge or production action. Costs, residency, policy/name
  review, credentials/custody and empty-bucket denial tests remain gates.


### Isolated-root correction cycle 1

- New code head `4c47baed82746c777bfe8f80a6fd80dc0e230191` infra-ci
  37980315215 caught an overlength project display name before mock tests ran.
- Shortened display name to `GuardEntra Staging State` (23 characters). Project ID,
  organization, billing, IAM and privacy/recovery guards are unchanged.
- Existing three roots and PostgreSQL migration job passed on that head; corrected
  head schema/mock verification pending. No live cloud operation occurred.


## 2026-10-09 — #74 technical proposal review permits real plan preparation

- Corrected root code `1f56352a81e91c48950fea45ea572cd2140ea9b6`:
  infra-ci 37980490973 and CI 37980491095 SUCCESS; six mocked tests PASS.
- Owner Windows output on that SHA: format/init/validate PASS, six tests PASS, clean.
- Org owner customer `C02fbgmro` matches policy; billing account open USD under the
  inventoried org. ADC file present, reported credential overrides false; actual ADC
  identity remains unproven. No credential values retrieved or recorded.
- Recorded design review/cost scenario and local-plan custody assumptions; real
  local-backend plan preparation permitted. No apply approval or live-test proof.
- Real plan/hash/actions, authenticated execution identity, encrypted recovery custody,
  residency/cost acceptance and live empty-bucket tests remain gates. No cloud writes,
  API enablement, token display, project creation, merge or deployment in this review.


## 2026-10-09 — #74 exact real bootstrap plan received, not applied

- Owner real plan at code `1f56352a81e91c48950fea45ea572cd2140ea9b6`:
  4 additions, zero changes/deletions, fixed state-only scope.
- Saved artifact SHA-256
  `CB250BF233AF001005BAE761A534A94B3DDE98B5B2715625935B896D1D3B778C`.
- Confirmed operator-command defect: PowerShell passed literal `$gePlanPath` as output
  filename. Preserved and renamed the successful plan, then hashed it; no plan rerun
  or cloud mutation. Future native argument must be quoted as `"-out=$gePlanPath"`.
- Added concrete state-only approval packet and narrow ledger/source reconciliation.
  Actual ADC identity and encrypted durable local-state custody remain prerequisites
  to exact apply approval. No live access test, resource creation, merge or deployment.


## 2026-10-09 — #74 cloud custody selected; Windows changes excluded

- Owner ADC identity output: admin@guardentra.com, verified email true. No credential
  value is recorded. Existing C: encryption status was a read-only observation.
- Owner explicitly requests cloud custody and no enabling/changing Windows BitLocker.
- Updated exact-plan packet with default cloud encryption, temporary local bootstrap
  interval, isolation gate, separate bootstrap/audit prefixes and reviewed migration
  plus version-specific recovery verification. This is a proposal, not live proof.
- Prior documentation head ec4b03d1ceeafc09ae574f2601f2e214e0f39b03 passed both
  workflows. Saved plan/code/hash unchanged. No apply, cloud write, merge or deployment.


## 2026-10-09 — #74 state bootstrap applied; metadata reviewed

- Owner continued with exact-hash execution after the concrete scope review; guarded
  Windows apply reports 4 added / 0 changed / 0 destroyed. Saved plan must not be rerun.
- Uploaded readback confirms state project 748382914138, correct org/billing and bucket
  privacy/versioning/soft delete. Project convenience grants on bucket are explicitly
  recorded, not treated as public access or an exact-human-only policy.
- Expected new-project Compute/OS Login/Storage APIs and empty network list returned.
- Prior head 6a78c6be839a1880bee1ab4a4a497efba89f3fdd: CI 37983970422 and
  infra-ci 37983970717 PASS. Remote state/access denial/recovery checks still pending.
- State-only bootstrap is applied; no audit DB, secret operation, app deployment,
  merge or production change. No Windows encryption setting was changed.


## 2026-10-09 — #74 policy evaluation and operator storage test

- Diagnostic API activated only in new state project; initial propagation errors
  resolved. Seven runtime permissions have no allow grant across returned policies.
  ERROR_IAM_DENY remains explicit; no real runtime denial/PAB/impersonation proof.
- Owner synthetic 75-byte upload/exact-generation read/hash/cleanup PASS, generation
  1791577394388974. No state or secret payload inspected or committed.
- Prepare interactive bootstrap state migration with unique local backup, lineage,
  serial and exact-resource checks; separate prefix from audit DB. Migration pending.
- No application deployment, merge, SQL operation or production change.


## 2026-10-09 — #74 bootstrap state migrated to GCS

- Owner interactive migration found empty destination and copied local bootstrap
  state to separate GCS bootstrap prefix. Provider stayed Google 6.50.0.
- Owner verification PASS: lineage, four addresses; remote serial 6. Unique local
  pre-migration backup retained; backend.tf generated only in Owner worktree.
- Actual state-version recovery remains pending; synthetic file download is not
  sufficient evidence for that claim. Audit/database state prefix remains separate.
- No SQL creation, DB migration, app deployment, merge or production mutation.


## 2026-10-09 — #74 database network planning checkpoint

- Owner fresh staging inventory: 42 subnets / 43 routes; no listed global addresses,
  default-VPC peerings or SQL instances. 10.20.0.0/16 primary-subnet/specific-route
  overlap check PASS against returned snapshot; default Internet route excluded.
- Prepare only separate audit-prefix database plan in a new pinned worktree, after
  empty-prefix metadata check. Never overwrite Owner dirty audit/bootstrap worktrees.
- No DB creation approval, secure credentials/TLS/runtime attachment proof, migration,
  deployment, merge or production operation granted by this planning checkpoint.


## 2026-10-09 — #74 database plan security correction prepared, not published

- Real plan received: 8 additions, zero changes/deletions, hash recorded in packet.
- Missing explicit SSL mode/API deletion flag found. Prepared ENCRYPTED_ONLY and
  deletion_protection_enabled true; retained existing protections. Added negative
  scope tests and security assertions, plus cloud-neutral CI root execution.
- Original saved plan superseded, not applied. New-code schema/CI/mocks and a fresh
  real plan are pending. Local fmt/diff PASS; provider startup validation BLOCKED.
- GitHub auto-review rejected publishing sensitive inventory metadata; Owner disclosure
  approval requested. No workaround/publish attempt, merge, SQL apply or rollout.


## 2026-10-09 — #74 publication authorization reconciled

- Owner directed continuation after the explicit request to publish the prepared
  security corrections and reviewed infrastructure notes to existing draft PR #183.
- Narrow publication scope recorded; no database apply, merge, secret payload or
  application deployment authorization added. Superseded saved plan stays blocked.


## 2026-10-09 — #74 replacement database plan reviewed for exact approval

- Executable 89637c01768808ecd203f89102c2dabe4707ee3a passed CI/infra-ci; five new
  named-staging mock tests and existing PostgreSQL privilege contract PASS.
- Owner real plan confirms 8 additions and both explicit protections; exact hash
  AA15806393F1872EFE907F5A295CFDC94C91914CB37EA977A81C2A9AEC9D08E9.
- Prepared infrastructure-only packet with exact resources, HA cost scenario, residency,
  managed-service side effects, limits, post-apply checks and preserve-on-failure handling.
- No database apply, DB credentials/schema migration, rollout, merge or production action.


## 2026-10-09 — #74 database infrastructure applied; integration pending

Owner explicitly approved the replacement plan and supplied successful Terraform
apply output: 8 added / 0 changed / 0 destroyed, lock released. Executable SHA
89637c01768808ecd203f89102c2dabe4707ee3a; exact approved plan hash
AA15806393F1872EFE907F5A295CFDC94C91914CB37EA977A81C2A9AEC9D08E9.
Reported PostgreSQL instance guardentra-staging-audit has private IP 10.20.0.2,
connection guardentra-staging:us-central1:guardentra-staging-audit and database
guardentra_audit. State lists eight managed resources and one network data source.
See docs/release/AUDIT_STAGING_DATABASE_APPLY_PACKET_74.md for scope and limitations.
This is an Owner-terminal infrastructure checkpoint; independent metadata readback,
scanner health, state recovery, credentials, migrations and runtime integration
remain pending. No application rollout, audit activation, merge or production action.
Never rerun the applied plan; preserve infrastructure and unrelated Owner work.


## 2026-10-09 — #74 post-apply Owner API metadata checkpoint

Owner attachment Pasted text(5).txt reports SQL RUNNABLE, POSTGRES_16, REGIONAL,
db-custom-2-8192; only PRIVATE address 10.20.0.2; ipv4Enabled false;
sslMode ENCRYPTED_ONLY; API deletionProtectionEnabled true. Legacy requireSsl false
is not evidence of plaintext admission with this SSL mode. Server CA mode is
GOOGLE_MANAGED_INTERNAL_CA; client certificate/server-identity verification remains
unproven. Backups and PITR enabled, seven retained backups and seven log days.
Automated backup 1791581139351 is SUCCESSFUL, location us (not a pinned single-region
backup or successful restore proof). PSA servicenetworking-googleapis-com is ACTIVE.

Cloud Run reports Direct VPC network interfaces on staging default network and
us-central1 default subnet, private-ranges-only egress. This establishes configured
network access, not successful database TCP/TLS/authentication. No cloudsql-instances
annotation appears in the returned template; the documented /cloudsql socket path
is not established by these settings. Existing revision
guardentra-staging-build-2026-09-14-001 still receives 100 percent traffic.
Scanner VM guardentra-staging-clamav-01 is RUNNING in us-central1-a, but nested IP
projection returned no network address; no scanner health or scan request proof.
NAT still reports auto-allocated 34.46.14.242, two mapped endpoints and zero extra
IPs needed. These are metadata observations, not application connectivity tests.

Next: inspect active revision audit flag and secret-version reference without values,
SQL user metadata and database existence; prepare a separate encrypted private
migration execution path and least-privilege identities. Preserve current secret
versions and disabled audit state. No migration, credential rotation, runtime change,
merge or production action executed. Actual state recovery and live SQL privilege
tests remain pending; #74 is not complete.


## 2026-10-09 — #74 migration preparation boundary

Owner SQL metadata returns postgres only and confirms guardentra_audit exists.
Active revision audit flag is false, AUDIT_DATABASE_URL secret alias 3 / version 1,
no inline value; no payload inspected. Prepared cloud-job migration design in
docs/release/AUDIT_STAGING_MIGRATION_DESIGN_74.md with separate administrative,
migrator and runtime privileges, private authenticated transport and real-test gates.
Runner/image/bootstrap implementation and exact additional-cloud approval remain
pending. No credentials, SQL, job deployment, app config, merge or production changes.
Existing Node migration URL fallback and lack of app connector are integration gaps.


## 2026-10-09 — runner candidate and credential-isolation correction

Owner inventory returns no jobs, no matching audit service accounts and only staging
AUDIT_DATABASE_URL secret. Prepared isolated scripts/audit-managed-staging package,
locked connector/pg dependencies, exact-target/no-fallback guardrails, migration
checksums/advisory lock and restricted PostgreSQL 16 CI execution/privilege contract.
Local Node syntax and three unit tests PASS; real PostgreSQL/CI pending at publication.
No cloud build, role/password creation, secret write or job execution performed.

The candidate secret-placement design above is BLOCKED: earlier staging IAM grants
application runtime and build/hosting principals project-wide Secret Accessor.
Resource-level access assigned to a job cannot cancel inherited runtime access.
Do not create admin/migrator secrets in staging and claim separation. Fresh policy
and role metadata is needed before selecting isolated credential custody or scoped
IAM correction. No state-project repurpose, IAM removal, token/key creation or
password operation is authorized. Runner bootstrap, build context/base-image pin,
exact cloud execution packet and application connector integration remain pending.


## 2026-10-09 — restricted runner real-database CI proof

Runner source SHA 057707e3b424e7ea2b12cdfc5ed8c13c3f1b0fd3 on
infra/named-staging-audit-74, draft PR #183. infra-ci run 37995757369 SUCCESS;
managed-audit-runner job 114041281705 SUCCESS. Logs confirm three scope/manifest
unit tests PASS and one real PostgreSQL 16 integration test PASS, zero failures.
The integration test applies both migrations as audit_migrator, repeats with zero
new applications, tests rollback-only app operations/denials, checksum tampering,
unexpected role inheritance and concurrent execution. Existing audit-migrations
fixture and all four Terraform root jobs also SUCCESS. Routine CI remains cloud-neutral.

Local npm ci --ignore-scripts, Node syntax, connector import/cleanup, three unit tests,
workflow YAML parse, dependency lock validation and git diff --check PASS. npm audit
--omit=dev reported zero vulnerabilities. No local PostgreSQL server was available;
real database test evidence comes from the CI service, not Cloud SQL. General CI
run 37995757403 also completed SUCCESS on the exact runner source SHA.

No cloud build/job/credential/bootstrap execution, app rollout, merge or production
change. Bootstrap SQL/secure credential custody and immutable image/execution packet
remain pending. Earlier runtime role definitions include secretmanager.versions.access
through project-level roles/secretmanager.secretAccessor; fresh IAM readback is next.

Exact runner-source changed files (Git diff from prior design head):
- .github/workflows/infra-ci.yml
- docs/agent-ops/PROJECT_STATE.md
- docs/agent-ops/PROJECT_TRANSITIONS.md
- docs/release/AUDIT_STAGING_MIGRATION_DESIGN_74.md
- docs/release/AUDIT_STAGING_PREPARATION_TASK_74.md
- scripts/audit-managed-staging/Dockerfile
- scripts/audit-managed-staging/README.md
- scripts/audit-managed-staging/core.mjs
- scripts/audit-managed-staging/manifest.json
- scripts/audit-managed-staging/package-lock.json
- scripts/audit-managed-staging/package.json
- scripts/audit-managed-staging/postgres.test.mjs
- scripts/audit-managed-staging/run.mjs
- scripts/audit-managed-staging/unit.test.mjs

Source checkout git status --short was empty after fetched GitHub commit reconciliation.
This is a preparation checkpoint, not #74 acceptance or a readiness score advance.


## 2026-10-09 UTC / 2026-10-10 Vienna — fresh secret-access policy checkpoint

Owner fresh project IAM output confirms runtime Cloud SQL Client and unchanged
project-wide Secret Accessor for runtime, Cloud Build and App Hosting; runtime/hosting
also have Secret Version Manager. Developer Connect retains an unconditional Secret
Manager Admin binding as well as an expired setup binding. No grant removed. This
confirms allow-policy exposure; deny/PAB and actual secret access were not evaluated.

Prepared local UNAPPLIED infra/bootstrap/staging-audit-ops candidate: separate project,
Secret Manager API and two region-pinned empty secret shells, no payloads/versions, IAM
bindings, jobs, SQL, state-project repurpose or application changes. Backend prefix must
be independently reviewed/unused; default-false review gate; separate exact-plan approval
required. New root/schema/mocks need CI publication/validation; no live plan performed.
Publication of the prior three-file checkpoint was auto-review rejected; Owner explicit
payload/destination authorization remains pending. No indirect retry or workaround.


## 2026-10-09 UTC / 2026-10-10 Vienna — proposal publication authorization

After the explicit request to publish the nine-file credential-isolation proposal and
CI/documentation updates to GuardEntra draft PR #183, Owner directed “go ahead”.
Scope is repository publication and cloud-neutral CI validation only. No project/API/
secret creation, payload disclosure, IAM mutation, cloud plan/apply, merge or deployment
authorization is added. The earlier auto-review rejection remains recorded as history.


## 2026-10-10 Vienna — isolated credential project applied and metadata verified

Owner approved the displayed four-resource plan by directing “continue” after the
exact scope/hash approval request. Owner executed the hash-checked saved plan from
infra/bootstrap/staging-audit-ops at source 0fe5e62e620ee7e95c449e8b1f2d826fb13af01e.
Plan audit-ops-45829fb90aec4605a8293bc04c017c8c.tfplan SHA256
4B384D224CC92F2917425B8D8547C5D773DE8DC06C51EDEAA196D6C008FD6E88.
Apply output: four added, zero changed, zero destroyed; state lock released.

Owner metadata readback: guardentra-staging-audit-ops ACTIVE, project number
794923710344, parent organization 280975227603. Project allow policy contains only
admin@guardentra.com Owner and the project's Cloud Services/Compute service agents.
AUDIT_BOOTSTRAP_ADMIN_PASSWORD_74 and AUDIT_MIGRATOR_PASSWORD_74 both use user-managed
us-central1 replicas; each resource IAM policy returns only an etag and each version
inventory is []. No credential payload created or read. No runtime binding appears
in the returned project/secret policies; these metadata checks do not constitute
runtime-authenticated denial, inherited/deny/PAB analysis or full isolation proof.
Secret API deletion protection is false; review protection before adding versions.

The initial PowerShell project-name guard falsely counted an empty JSON array as
one item. Raw lookup returned []; corrected foreach enumerates actual projectId
matches. It stopped before worktree creation/plan; the corrected plan/apply above
then succeeded. Existing staging runtime grants and state-only project unchanged.

This advances infrastructure preparation only, not issue #74 acceptance. Bootstrap
SQL/roles and secure password provisioning, job identities and per-secret grants,
allowlisted image build/digest, live private migration execution, application
connector/rollout and durable event/chain/failure/rollback proof remain NOT RUN.
Application audit enablement and production deployment remain unauthorized here.
Do not rerun the applied plan. Preserve GCS state; do not destroy/recreate the new
project or secrets as rollback. For now keep the empty secrets unused. Any future
credential/job execution needs its own concrete reviewed scope and Owner approval.

Evidence checkpoint: branch infra/named-staging-audit-74; infrastructure source
0fe5e62e620ee7e95c449e8b1f2d826fb13af01e; ledger update NOT COMMITTED at preparation;
draft PR #183 https://github.com/akurteshi-guardentra/guardentra/pull/183.
Exact checkpoint files: docs/agent-ops/PROJECT_STATE.md and
 docs/agent-ops/PROJECT_TRANSITIONS.md. Owner apply and project/secret metadata checks
PASS as pasted; live migrations/app tests NOT RUN. No readiness score generated.
Deployment: credential infrastructure applied in guardentra-staging-audit-ops via
Owner Terraform; no app revision deployment, merge, credential creation or production
change. Source CI 37999314696 / infra-ci 37999314803 previously SUCCESS on 0fe5e62;
this documentation-only checkpoint does not rerun infrastructure or database tests.


## 2026-10-10 — allowlisted migration build context checkpoint

Issue #74 preparation on infra/named-staging-audit-74 / draft PR #183, starting
bcb608e717bb4cf917785a07e3a2b5c827883662. Owner directed continuation toward dev,
test/staging and production rollout. This authorizes further preparation, not an
application release or production mutation. Added a Git-object-only eight-file
runner context generator requiring exact source SHA and Node base-image digest.
It rejects extra/modified SQL, mutable source refs and unpinned base inputs; a
receipt outside the context records hashes. No build submission/cloud mutation.

Local npm test PASS: five tests, zero failures, including two real disposable-Git
context/exclusion/negative tests and the existing three scope/manifest tests. The
new generator does not verify registry provenance or image availability. No local
PostgreSQL server: existing real PostgreSQL CI proof is unchanged; fresh CI pending
publication. Exact update files: scripts/audit-managed-staging/stage-context.mjs,
scripts/audit-managed-staging/stage-context.test.mjs,
scripts/audit-managed-staging/package.json, scripts/audit-managed-staging/README.md,
docs/release/AUDIT_STAGING_MIGRATION_DESIGN_74.md,
docs/release/AUDIT_STAGING_PREPARATION_TASK_74.md,
docs/agent-ops/PROJECT_STATE.md, docs/agent-ops/PROJECT_TRANSITIONS.md.
Source checkpoint NOT COMMITTED at preparation; working changes limited to this
list (verified by git status). No application deployment, merge, new secret version,
SQL/bootstrap execution, IAM mutation or production change. Rollback of this source
preparation is a feature-branch revert; it has no live resource side effects.

Deployment mapping is documented as dev -> guardentra-dev sandbox,
test -> guardentra-staging, main -> guardentra-prod. ENVIRONMENTS.md still says dev
"create when ready" and also contains stale "only demo exists" text, contradicted
by current staging/prod evidence; documentation is not live backend inventory.
Do not claim a live dev backend or deploy to legacy demo from those instructions.
The next actual app rollout remains blocked by bootstrap/credential/job setup,
live migrations and separate app connector/rollout approval. Production follows
staging durable events/chain/failure/rollback acceptance, never just Terraform apply.
No numeric readiness score or calendar deployment promise is minted here.


### 2026-10-10 Vienna — eight-file publication approved

Following the explicit request to approve publishing the eight files listed in the
build-context checkpoint to draft PR #183 in akurteshi-guardentra/guardentra and
running CI, Owner directed “go ahead”. This resolves the prior automatic approval
review rejection of the additional payload/destination. Authorization is source
publication and CI only; no app deployment, cloud build/job execution, credential
mutation, merge or production change. Earlier rejection remains recorded in chat.


## 2026-10-10 — password-free bootstrap prerequisite preparation

Owner instructed continuation while away. Prepared source only, no new live cloud
or credential action. Starting head 141161bfb0dc6de96808a460796392519637c98f on
infra/named-staging-audit-74 / draft PR #183. One-time transaction candidate creates
restricted NOLOGIN audit_app/audit_migrator/audit_runtime and pgcrypto in an exact,
fresh PostgreSQL 16 database; existing roles/objects/owners fail for reconciliation.
Temporary database CREATE/actor SET grants for schema ownership are removed and
verified. No password payload or verifier is created, read or logged by live code;
roles remain unable to log in. This is outside the migration image allowlist and
has no cloud entry point/job. Credential setup and live bootstrap remain unapproved.

Added isolated real PostgreSQL 16 CI fixture with postgres stripped of superuser,
checking target/actor/lock/collisions, rollback, NOLOGIN/privilege/password absence.
Local npm test: five PASS; Node syntax, workflow YAML and diff check PASS. New real
bootstrap integration NOT RUN at local checkpoint (no native PostgreSQL; local apt
setup failed with UID/group restrictions, no escalation/workaround). CI publication
will be reported separately if permitted. Cloud-specific privileges remain unproved.

Exact source/checkpoint files: .github/workflows/infra-ci.yml;
scripts/audit-managed-staging/bootstrap-prerequisites.sql;
scripts/audit-managed-staging/bootstrap.test.mjs;
scripts/audit-managed-staging/package.json; scripts/audit-managed-staging/README.md;
docs/agent-ops/PROJECT_STATE.md; docs/agent-ops/PROJECT_TRANSITIONS.md;
docs/release/AUDIT_STAGING_MIGRATION_DESIGN_74.md;
docs/release/AUDIT_STAGING_PREPARATION_TASK_74.md. Checkpoint NOT COMMITTED at
preparation, working tree limited to these nine paths. No merge/app rollout/cloud
build/job/credential/SQL execution or production change. Rollback: source revert;
no live effect to reverse. No readiness score or deployment-date promise. Next
bounded gate is real fixture proof, then exact credential/job/bootstrap packet.


### Bootstrap fixture correction (first CI cycle)

Source d4719629eb2e7e23846af52d80a322b01e5939ed: new bootstrap job 114070426857
FAIL because PostgreSQL forbids removing SUPERUSER from the initial cluster
bootstrap account (fixture setup, before candidate SQL). Other infrastructure jobs
PASS. Corrected the disposable fixture: another superuser renames the original
account; a newly created limited postgres role owns only the test database and is
the actor. This changes fixture setup only, not the live SQL scope or permissions.
No Cloud SQL execution occurred. Fresh real fixture CI required after publication.

## 2026-10-13 — PR #183 reconciles RC ef758f9 and migrator-safe 003 (source only)

- Writer: Cursor in clean worktree `guardentra-183-rc` on `infra/named-staging-audit-74`.
- Merged authorized RC tip `ef758f9ca6f62b4c7f830c7fefb8099b51cbaba0` into feature head
  `2cdab9a8814434da4d2aa7890dfc6d16cecbae69` without force-push.
- Conflict resolution: `docs/agent-ops/PROJECT_TRANSITIONS.md` kept #183 chronology and
  retained RC founder-enrollment entry; CI/workflow auto-merge preserved RC protections.
- Architecture: role attribute harden (`ALTER/CREATE NOLOGIN`, `PASSWORD NULL`) moved to
  admin-only `scripts/audit-managed-staging/admin-harden-audit-app.sql`. Restricted
  migrator `003_harden_audit_app_nologin.sql` verifies NOLOGIN + grants only.
- Runner allowlist/manifest updated for `001`–`003`. Unit/stage-context tests updated.
- Disposable PostgreSQL 16 integration tests updated for fresh + LOGIN-repair paths;
  local Docker/psql unavailable in this environment — infra-ci fixture required.
- NOT DEPLOYED; no SQL/Terraform/IAM/Firebase/secret apply; draft PR only.

## 2026-10-10 — Atomic founder enrollment merged into release candidate

- Verifier: Codex using GitHub PR, exact diff, workflow jobs, and merge readback; owner instruction: `merge` for PR #184.
- Issue/source: #61 continuation, required outcomes 1–6 and negative enrollment criteria.
- Transition: missing atomic founder enrollment checks in the release candidate → **MERGED INTO RELEASE CANDIDATE**, not merged into `main`.
- Branch: `security/atomic-founder-enrollment-61-20261010`; tested head: `e02c0102d1632dbdb9701bf34250c7cffd5698b2`.
- PR: https://github.com/akurteshi-guardentra/guardentra/pull/184; squash merge: `52008f86f40378c8d70f003a400e0921a05091b1`; merged at `2026-10-10T12:24:50Z`.
- Target: `release/rc-2026-10-08`; PR #182 remains open against `main`.
- Exact files: `firestore.rules`, `src/tests/firestore.rules.test.mjs`.
- Checks on tested head: CI https://github.com/akurteshi-guardentra/guardentra/actions/runs/38051666433 **SUCCESS**; `npm run lint`, `npm test`, `npm run test:vitest`, `npm run test:firestore-rules`, and dispatcher PowerShell suite **PASS**.
- Behavior: founder organization and admin profile must be created together with reciprocal binding. Four added denial tests cover orphan profile, orphan organization, multiple organizations, and mismatched organization/profile. Existing valid founder and invited enrollment coverage remains passing.
- Server-only vendor, assessment, and triage creation and existing strict parent binding are preserved.
- Working-tree evidence: remote GitHub operations only; owner's local Windows worktrees untouched, current status not rechecked.
- Deployment: **NOT DEPLOYED**. This records repository state only; no rules release, application rollout, IAM, secrets, DNS or data mutation.
- Remaining gate: required CI and exact scope review on the updated release candidate, plus explicit owner authorization for PR #182 merge and separate deployment.
- Rollback: revert PR #184 on the release candidate before any rules deployment.

## 2026-10-15 — #201 material event id / UUID compatibility (source only)

- Issue: #201, parent #74. Owner comment 6194332694 authorized the code-only correction, tests, and a draft PR. No merge, deployment, live SQL, replay, or audit activation.
- Transition: confirmed `mat_` versus PostgreSQL UUID mismatch → application mapping `mat-uuid-v1` at `emitAuditIntent()` only. Firestore journal ids remain `mat_` plus the full SHA-256 digest. SQL `event_id` stays UUID. Migrations 001–003 are unchanged.
- Branch: `fix/audit-material-event-id-201`, based on `release/rc-2026-10-08` at `bddba6628c2649588a1af96ecefb5cda1144262b`.
- Commit/PR: draft PR head. Not merged.
- Deployment: **NOT DEPLOYED**. No cloud, IAM, secret, rules, or database mutation.
- Reconciliation: repository source only. Staging and production audit spines remain disabled. Historical private SQL and ops-secret checkpoints are unchanged.
- Remaining: exact-head CI, including disposable PostgreSQL 16 material-id acceptance. #74 live inventory, connection, and enablement stay closed.
- Rollback: revert this source PR. No live rows or schema changes to undo.

## 2026-10-15 — #201 correction: legacy UUID retry and fail-closed provenance

- Issue: #201 review 5535158630 on draft PR #202, head `58cc2ccbcaabc2c3933be4f39364953c7cddb4a5`.
- Transition: mapping kept. Pre-PR native UUID outbox envelopes retry without a rewrite. The worker and persistence path reject mismatched tenant, source, or origin before ack or a new chain link.
- Branch: `fix/audit-material-event-id-201`. Migrations 001–003 unchanged.
- Deployment: **NOT DEPLOYED**. No replay, backfill, or audit activation.
- Rollback: revert the correction commit on the draft PR.

## 2026-10-31 — Docs reconciled with the as-built architecture (docs only)

- Source: ChatGPT architecture review item "P1 docs reconciliation"; owner asked for work to continue without a redesign.
- Transition: stale documentation claims → `docs/CURRENT_ARCHITECTURE.md` records the as-built vendor portal auth (server-minted `portalAssessmentId` custom tokens; no anonymous Auth in builds from `29171a6` on; legacy `guardentra-7f582` still has Anonymous enabled), the localStorage fallback (off on staging/prod since #62; still on in prod build `29171a6` and on legacy/local), the branch mapping (staging ← `release/rc-2026-10-08` with auto rollout; prod and legacy ← `main` with auto rollout off), and the email path (staging Trigger Email extension on Gmail SMTP; SendGrid deferred; mail worker merged, not deployed). `ENVIRONMENTS.md`, `ARCHITECTURE_FOUNDATION.md`, `STAGING_EMAIL_DELIVERY.md`, `SECRETS.md` and `VENDOR_TEST_CHARTER.md` now point to it.
- Base: `release/rc-2026-10-08` at `caf27094`.
- Deployment: **NOT DEPLOYED**. No code, rules, configuration, IAM, secret, or cloud change.
- Rollback: revert the docs PR.


## 2026-11-17 — #144 delayed checkout current-state correction (source only)

- Source: owner instruction to fix blockers; #144 comment 6898820689.
- Base: published candidate fdc7e449b521babbcc05be2919dfe1e76f9d53e2.
- Writer: ChatGPT/Codex on fix/144-checkout-current-status, scoped takeover
  announced in the existing execution thread; other agents' branches untouched.
- Transition: reproduced inactive-subscription activation -> bounded source
  correction and executable route regressions. The original 15-case diagnostic
  had five expected failures; corrected focused suite has 43/43 PASS including
  16 actual-handler cases. npm run lint and git diff --check PASS.
- Behavior: inactive subscriptions reconcile to canceled/Starter; other current
  statuses preserve existing subscription.updated policy. Unknown prices still
  fail; atomic event ledger, duplicate/stale guards and mapping checks retained.
- Exact implementation SHA/PR and remote CI: recorded in task PR, not inferred here.
- Deployment: NOT DEPLOYED; no provider/database/payment/configuration mutation.
- Limits: mocked external boundaries, not hosted Stripe/Firestore acceptance;
  independent review and exact-head CI remain required. Production NO-GO.
- Rollback: revert the correction commit before any release. No live rollback.
- Packet: docs/agent-ops/TASK_144_CHECKOUT_CURRENT_STATUS.md.

## 2026-11-18 — #74 browser audit material-boundary correction (source only)

- Requirement: #74 follow-up 6944970308; Cursor source report thread
  1794903633.948199; owner instruction to fix/continue blockers November 18.
- Base: published #287 018ced4c8c602fb815897a5fa3b99d1061d96c98.
- Writer/branch: ChatGPT/Codex, fix/74-client-audit-boundary; scoped takeover
  announced before edits; no published audit correction or active writer receipt
  found. Existing agent branches unchanged.
- Transition: synthetic actual-handler reproduction (32 negative failures, four
  positive passes) -> shared public emit parser refuses caller-supplied eventId
  and journal-backed lifecycle types for BOTH single and batch requests.
- Tests: 36 new boundary cases; focused seven-file audit suite 79/79 PASS;
  TypeScript and diff check PASS. Actual parser/auth/emitIntent/identity code,
  synthetic principals and mocked Firestore/SQL transports; not real PostgreSQL
  concurrency, hosted audit integrity or live exploit evidence.
- Server journal direct emit and deterministic mapping unchanged; later trusted
  material emit queues normally and duplicate retry remains covered.
- Exact SHA/PR/remote CI: task PR evidence. Not merged or deployed; no schema,
  rules, IAM/secret, configuration, audit enablement or paid-resource changes.
- Rollback: revert source commit. Independent review and hosted #74/#124 gates
  remain open; production NO-GO, no readiness points inferred.
- Packet: docs/agent-ops/TASK_74_CLIENT_AUDIT_BOUNDARY.md.

## 2026-11-18 — #124 terminal assessment immutability (source only)

- Source: owner fix/continue instruction; #124 comment 6973876255.
- Base: published candidate 018ced4c8c602fb815897a5fa3b99d1061d96c98.
- Writer: Cursor on cursor/terminal-assessment-immutable-c439. Audit parser
  branch fix/74-client-audit-boundary was not edited. evidenceAccess.ts had no
  newer open Claude writer.
- Transition: terminal portal resubmit and client answer/comment/evidence
  rewrite or correction reopen were possible after approved, conditional, or
  rejected. Source rules and the submit transaction now refuse those outcomes
  using the existing terminal-decision helper. remediate and decidedAt-only
  records stay editable. No decision-clear policy.
- Deployment: NOT DEPLOYED. No rules release, migration, or data rewrite.
- Rollback: revert this commit before release. No live rollback.
- Packet: docs/agent-ops/TASK_124_TERMINAL_ASSESSMENT.md.

## 2026-11-19 — combine #288 into the #289 task branch (source only)

- Operation: normal merge of published `f01d446f372add5deb9422a05ec8efd6eff141b6`
  into `cursor/terminal-assessment-immutable-c439`. No force-push or history rewrite.
- Conflicts: `PROJECT_STATE.md` and `PROJECT_TRANSITIONS.md` only. Both 2026-11-18
  entries above are preserved. No application-code content was rewritten.
- Deployment: NOT DEPLOYED. Not an RC or main merge. No rules, config, IAM, or secret change.
- Rollback: revert the merge commit before release. The published #288 commit stays on its own branch.


## 2026-11-25 — #210 portal AI authority source correction

ChatGPT/Codex took the bounded AI scope in existing #210 after the owner moved
coordination to this chat. Branch fix/210-portal-ai-authority starts at published
candidate 93a89482aa35b03c14233ebdb6e07d283efdd662; Cursor's branch is untouched.
The AI gate now refuses portal identities outside POST /propose-answers, whose
existing claim/evidence checks remain. A synthetic actual-router test reproduced
/analyze returning 200 before correction; 99 focused cases passed afterward.
Exact task PR SHA/checks and working-tree evidence are recorded on publication.
No real model request, tenant mutation, rules/configuration change, merge or
deployment. Hosted #210 and other release gates remain open; no readiness score
change claimed. Source revert is the rollback; source publication/independent
review is the next permitted action.


## 2026-11-25 — #144 checkout authority/mapping source correction

Owner requested fixing remaining deployment blockers; Codex recorded bounded
source ownership in #144/7163114561. Existing draft #290 is extended from
d7b6532dd38c495c9239ed884443d90b13459dad; Cursor's integration branch is not
edited. Checkout is admin/owner-only and refuses existing billing links. The
completion transaction rechecks authority, tenant agreement and provider mappings
before writes; the retrieved subscription customer must match the signed event.
Synthetic actual handlers reproduced 17 failing negative cases before correction.
Exact checks, final SHA and seven-field evidence are recorded on #290. No live
Stripe call, payment/config change, tenant write, rules rollout, merge or deploy.
Status: source checkpoint, independent review/current CI required. Existing
subscription-management/relink operations and full hosted acceptance stay open.


## 2026-11-26 — #210 scoped portal identity cannot become an org principal

Codex continues the owner-requested source corrections in existing #290, from
c957ad1758f9484ff1a9c264e61c69c4fe4e5db9; Cursor's branch is untouched.
Firestore/Storage org membership and bootstrap now exclude portal claims even
with a historical admin profile. Vendor create/archive and notification intents
reject before profile/product/queue work. No live records are deleted/migrated.
Before: five synthetic API, four Firestore and three Storage negative probes
failed. After: 121 focused API/evidence cases,182 Firestore,23 Storage,TypeScript
and client/server build PASS. Full exact-head CI/publication evidence is in #290.
Source rules hashes/rollback limits are recorded in the task packet. No live rules
release, payment/provider/email/tenant action, merge or deployment. Historical
reviewer-field privacy and all hosted acceptance/recovery gates remain open.


## 2026-11-26 — #124 historical reviewer privacy source boundary

Codex continues the owner-requested source fixes in existing #290 from
07717b4df895dc4fe73b04272cb1e73865fb0a04; Cursor's branch is untouched.
Existing portal sessions now return finite vendor projections. Candidate rules
deny direct portal reads of records with known reviewer keys. Authenticated,
bounded refresh handles historical scan status; ordinary scoped listeners stay.
No historical data is copied/deleted. Before: five Firestore privacy probes
failed. After:104 focused API/UI/evidence,189 Firestore,23 Storage,TypeScript and
client/server build PASS. Exact publication/current CI evidence is on #290.
Implementation decision and app-first/rules-second/rollback limits recorded in
the task packet. No live rules/configuration/provider/tenant operation, merge
or deployment. Source checkpoint only; security review and hosted acceptance
remain open, and migration is not implicitly authorized.


## 2026-11-28 — #124 refresh request isolation source checkpoint

From published #290 head2bc2213, Codex reused the isolated-patch approach in the
existing Slack handoff. Added a distinct refresh limiter and three mounted-router
regressions. Before: two isolation failures / one session-policy pass. After:
103 focused tests PASS; current type/build/CI evidence belongs to #290. Submit,
validate, download and session policies remain unchanged. Synthetic persistence
is not hosted audit or journey acceptance. No merge/deployment/rules/config or
spend. Cursor retains #289, Claude retains #72/#73/#74; owner #126 gate retained.


## 2026-12-20 — Uploads rule: scanner only (owner decision), activity history, data region ADR

Owner decision 20 Dec 2026 00:21Z (project thread, decision card): production
uploads may be switched on with the virus scanner alone; the dedicated audit
database is no longer a precondition (replaces the 13 Dec rule that required
both). `docs/release/NO_UPLOAD_LAUNCH.md` updated. Rule change only: no
production change was made, uploads are still off, the scan queue is still
paused, and the rollout ("scanner A4", see #73: release with the scanner
configuration of the open, unmerged draft #325, queue limits, connectivity test, resume, switch, test uploads) needs
the owner's approval per step. Rollout scripts for the owner's PC are prepared
and not run.

19 to 20 Dec, source and CI only (no hosted evidence yet; staging journey pending):
#340 phone sign-in start-up, #342 upload screens (uploads stay off), #344
readable activity history on Settings (`GET /api/audit/activity`; shows "not
switched on" where the audit trail is off, as in production), #346 proposed ADR
`docs/adr/one-deployment-per-region.md` with a read-only Data region card that
makes no residency statement. Remaining owner decisions: the A4 rollout, the
audit database option, acceptance of the ADR.


## 2026-12-20 — Release 2 (19 Dec) and Release 3 (20 Dec) deployed to production

- 19 Dec 2026 21:49Z to 21:54Z: `main` fast-forwarded `a6035a9` to `b19dc0e`
  (no force); production app `build-2026-12-19-002` and rules (Firestore
  `edcbb999-f227-4e7e-9bda-931fbde47adf`, Storage
  `21e5f158-0729-48b5-aecb-6266a8436a80`) published; smoke run 50544625740 12/12.
  Owner approval by card and typed message. #124 comment 7875410853.
- 20 Dec 2026 13:51Z: staging Firestore rules moved to the f65d189 rules
  (`710441e2-84ae-4a6c-9208-a16e30e429af` to
  `4216a7e9-3af5-44a5-915e-4222513cf46c`); staging QA and journey passed.
- 20 Dec 2026 about 14:00Z to 14:10Z: keep policy `keep-rollback-b19dc0e` added;
  `main` fast-forwarded `b19dc0e` to `f65d189` (no force); production app
  `build-2026-12-20-001`; rules Firestore `d52701b2-792e-4db9-b9a6-945695b67348`,
  Storage `dbea0827-c14f-4c23-92ae-70cedc9b5e91`; smoke run 50635280910 12/12.
  Owner approval by card 13:50Z and typed message 13:51Z. #124 comment 7888187679.
- Impact: #358 closes two same-organization rule gaps in production. Limitation:
  production evidence is smoke only. Rollback (unused): rules `edcbb999` /
  `21e5f158`, then `build-2026-12-19-002`. Remaining owner decisions: own look at
  production, #340 phone sign-in tap on staging, optional required check.

## 2026-12-23 — Release 4 deployed to production

- 22 Dec 2026 08:42Z: staging Firestore rules moved to the d2ba729 rules (#415)
  (`251aa072-0ec1-46c4-b2bc-ea229242435b` to
  `8a02b2a9-dad1-4c51-b7f0-75aa513dd99a`) on the owner's typed approval; journey
  run 51013581043 passed. Earlier staging rules steps of 20 and 21 Dec (3d306ba,
  then 3768639 as `251aa072`) preceded it.
- 22 Dec 2026 10:13Z to 10:22Z: staging smoke, regression (run 51031226405) and
  journey (run 51032688219) passed on `01e2955`.
- 23 Dec 2026 00:07Z to 00:16Z: keep policy `keep-rollback-f65d189` added; `main`
  fast-forwarded `f65d189` to `01e2955` (no force); production app
  `build-2026-12-23-001` serving from 00:15:51Z; rules Firestore
  `775ea652-0b6f-4d70-b3dc-e80bf453bd30`, Storage
  `66a2d06e-c230-4a3c-bd1d-c6eb18b0350b`; smoke run 51206495401 12/12. Owner
  approval typed 22 Dec 15:08Z, time chosen by card. #124 comment 7973234381.
- Impact: the #360 security items, vendor-only answers through a private link and
  automatic vendor emails are in production; emails switched on. Limitation:
  production evidence is smoke only; no automatic email has been sent yet.
  Rollback (unused): rules `d52701b2` / `dbea0827`, then `build-2026-12-20-001`.
  Remaining owner decisions: A4 upload rollout, two-step sign-in switch-on,
  partner workspaces switch-on, data region ADR.

## 2026-12-23 — Data region ADR accepted

- `docs/adr/one-deployment-per-region.md` moved from proposed to accepted (#347).
  Accepted by Claude under the owner's general delegation of routine choices
  (project chat, 19 Dec 2026 20:10Z); the owner was told on 22 Dec 2026 and can
  still object.
- Impact: documentation only. No code, rules, data, configuration or spend
  change, and no residency statement. Limitation: nothing of a regional
  deployment exists; the ADR lists what it still needs. Rollback: revert the
  commit. Remaining owner decisions: any regional deployment (spend, IAM, DNS)
  and any customer-facing residency wording. Follow-up, separate change: remove
  the unused `server/lib/regionRouter.ts`, `src/lib/orgRegion.ts` and their tests
  (`src/tests/fastTrackPhase2Gate.test.ts` also imports from the router).

## 2026-12-23 — Written-answer approval rule (#425) merged and proven on staging

- 23 Dec 2026 00:23Z: #425 merged into the release candidate as `c817bbf` (#73,
  owner decision #73 comment 7967050762); staging smoke and regression run
  51208280896 and journey run 51210278300 passed.
- 23 Dec 2026 09:50Z to 09:59Z: staging scanner rehearsal on the owner's approval
  of 09:49Z; journey run 51302745967 passed on `1823718` with uploads on; scanner
  VM stopped and staging uploads off again by 09:58:41Z. #73 comment 7988158940.
- Impact: none in production today (`01e2955` does not hold this change; with
  uploads off the approval rule is the same, only a note is reworded). Limitation: staging evidence only. Rollback: revert #425 on the
  release candidate. Remaining owner decisions: the A4 upload rollout; #425 must
  ship to production before uploads are switched on.

## 2026-12-23 — Unused per-request region router removed

- Follow-up to the data region ADR (#347): removed `server/lib/regionRouter.ts`,
  `src/lib/orgRegion.ts` and `src/tests/orgRegion.test.ts`. No server or screen
  code imported them. `src/tests/fastTrackPhase2Gate.test.ts` and
  `scripts/e2e-fasttrack-gate.mjs` no longer reference them, and the unused
  per-region project variables left `.env.example`.
- Impact: no behaviour change in the app; fewer tests (the removed ones tested
  only the removed code). `organizations.dataRegion`, its rules and
  `server/lib/deploymentRegion.ts` are unchanged. Limitation: nothing of a
  regional deployment exists. Rollback: revert the commit. Remaining owner
  decisions: any regional deployment (spend, IAM, DNS) and any customer-facing
  residency wording.

## 2026-12-24 — Release 5 deployed to production (3fe8175)

- 24 Dec 2026 12:56Z: owner approval typed in the release thread, naming
  `3fe8175`. 12:59Z: keep policy `keep-rollback-01e2955` added; preflight P1 to
  P5 PASS. 13:01Z: `main` fast-forwarded `01e2955` to `3fe8175` (no force).
  13:01:40Z rollout created; 13:07:29Z production serves
  `3fe8175095efc5f061ab08d4db87c07cb238ae21`, revision
  `guardentra-prod-build-2026-12-24-001`.
- No rules step: the live rulesets stay Firestore
  `775ea652-0b6f-4d70-b3dc-e80bf453bd30` and Storage
  `66a2d06e-c230-4a3c-bd1d-c6eb18b0350b`. Production smoke run 51591555420
  passed 12 of 12. #124 comment 8034185443.
- Impact: #425, #430, #429, #432, #433, #434 are in production; uploads and the
  vendor review reminder email stay off. Limitation: journey and signed-in
  regression evidence is from staging (runs 51346905771, 51347677013);
  production has the read-only smoke. Rollback: kept build
  `build-2026-12-23-001` at `01e2955`. Remaining owner decisions: the scanner
  connection (#325) and the uploads switch; switching the vendor review
  reminder email on in production.

## 2026-12-24 — Release 5.1 deployed to production (9e20b48)

- 24 Dec 2026 13:26Z: owner approval typed for the staging rules publish;
  13:32:45Z the #441 rules are live on staging (ruleset
  `508e3ac0-a06e-4e78-aa1c-f4cec9bf94b4`, previous `8a02b2a9`); QA run
  51595851774 and journey run 51596993480 passed on `9e20b48`.
- 14:53Z: owner approval typed in the release thread, naming `9e20b48`.
  Keep policy `keep-rollback-3fe8175` added; `main` fast-forwarded `3fe8175` to
  `9e20b48` (no force). 14:57:50Z rollout created; 15:02:59Z production serves
  `9e20b48204143bf9fa75e1bc8b78831a8769ee07`, revision
  `guardentra-prod-build-2026-12-24-002`. 15:05:24Z to 15:05:25Z rules published: Firestore
  `82ff4675-f2d1-4d7d-9bbe-fb4d55f6a58d`, Storage
  `58d616ac-b79f-42bd-b917-0538685ef4d3`, read back matching. Production smoke
  runs 51610883238 and 51611098347 passed. #124 comment 8037462494.
- Impact: the rules gaps fixed by #441 (server-held vendor review fields and
  the reminder and status-email controls; tracking issue #360) are closed in
  production; the production app has the scanner settings and Direct VPC
  egress (#325, #73). Uploads stay off and the scan queue stays paused.
  Limitation: the scanner connection is not exercised until the uploads step.
  Rollback: rulesets `775ea652-0b6f-4d70-b3dc-e80bf453bd30` and
  `66a2d06e-c230-4a3c-bd1d-c6eb18b0350b`, then kept build `build-2026-12-24-001`
  at `3fe8175`. Remaining owner decisions: switching uploads on in production;
  switching the vendor review reminder email on in production.

## 2026-12-24 — Uploads switched on in production (#73)

- 24 Dec 2026 18:38Z: owner approval typed in the release thread for the
  uploads step. Queue limits set to 1 scan at a time; 18:48Z connectivity
  REACHABLE and queue resumed; 18:50:44Z `system/uploads` enabled = true.
  The infected-case test file was recorded clean, so uploads were switched
  off at 18:55:00Z and the queue paused. Cause found read-only: wrong test
  fixture, no scanner fault; two files in the window, both test files.
- 21:18Z: fresh owner approval typed for the repeat. 21:22:38Z connectivity
  REACHABLE; queue resumed; 21:25:30Z `system/uploads` enabled = true. Clean
  test file recorded clean at 21:26:19Z; the standard antivirus test file
  recorded quarantined and infected at 21:26:34Z. Production smoke run 51669923438 passed.
  #73 comment 8046997621, #124 comment 8046997962.
- Impact: vendors can upload evidence files in production and uploaded files
  go through the virus scan before a reviewer can open them (#73; proven with
  two synthetic files). Limitation: small scanner
  VM, engine one patch version behind, only small files scanned in production
  so far. Rollback: operator step sets the switch off and pauses the queue.
  Remaining owner decisions: scanner VM size and engine update; removal of the
  synthetic test files; the vendor review reminder email in production.

## 2026-12-24 — Release 6 deployed to production (84ef497)

- 24 Dec 2026 22:59Z: #451 merged; release candidate frozen at `84ef497`. Staging smoke and
  regression run 51683063991 and journey run 51684237124 passed on it.
- 23:32Z: owner approval typed in the release thread, naming `84ef497`. Keep
  policy `keep-rollback-9e20b48` added; `main` fast-forwarded `9e20b48` to
  `84ef497` (no force). 23:41:56Z rollout created; 23:45:21Z production serves
  `84ef497e3ba68c4fe84018159411cce5b170e60a`, revision
  `guardentra-prod-build-2026-12-24-003`. No rules step. Production smoke run
  51688641308 passed.
- 23:49Z: owner approval typed for two synthetic test uploads on the new
  revision: clean file recorded clean at 23:50:05Z, the standard antivirus
  test file recorded quarantined at 23:50:19Z. #124 comment 8050110728.
- Impact: due date change and bulk send, duplicate warning on import, add-on
  topic packs and more actions recorded in the server-side audit journal are
  in production (the separate audit database stays off); uploads stay on. Limitation: AI file reading, the vendor review reminder email and
  the legal pages are off in production; browser audit batch calls answer 503
  there. Rollback: kept build `build-2026-12-24-002` at `9e20b48`. Remaining
  owner decisions: AI file reading in production (after a fix and the privacy
  wording), the vendor review reminder email, legal page wording.

## 2026-12-26 — Release 7 deployed to production (cacc9bf); AI provider key replaced

- 26 Dec 2026 08:47Z to 09:01Z: staging rehearsal with uploads on, on `4f4cdc5`
  (before #471), passed (run 51924018510): no file read with the workspace
  switch off, 2 of 34 files read with it on. The notices and the upload-time
  condition were not checked by this run. Staging uploads and scanner off
  again. #437 comment 8089253620.
- 11:35Z: owner approval typed, naming `cacc9bf`, the #466 rules publish and AI
  file reading (off per workspace). `main` fast-forwarded `84ef497` to
  `cacc9bf` (no force). 13:58:19Z rollout created; 14:01:26Z finished, revision
  `guardentra-prod-build-2026-12-26-001`. Production smoke run 51958293640
  passed.
- 14:06:38Z: security rules published (Firestore ruleset
  `96ddcfc6-da7b-4c26-9e8e-4681df006ae1`). Production smoke run 51958774604
  passed. #124 comment 8094983003.
- 16:20Z: owner approval typed to replace the production AI provider key. New
  key stored as secret version 3; same commit serving on revision
  `guardentra-prod-build-2026-12-26-002`, seen live at 16:35:27Z; production smoke run
  51976467820 passed; old key deleted 17:06:56Z. #124 comment 8098585083.
- Impact: more actions recorded in the server-side audit journal (the
  separate audit database stays off), tighter security rules, AI file reading available for each workspace to turn on.
  Limitation: AI file reading not proven in production (no file is read
  unless the memory-limit proof passes; it failed at start-up and is tried
  again at the first file review, #437); no AI answer with the new key seen yet;
  #481 open. Rollback: the previous rulesets, then kept build
  `build-2026-12-24-003` at `84ef497` (its AI features need the deleted key).
  Remaining owner decisions: the vendor review reminder email, legal page
  wording, scanner VM size and engine update, removal of the synthetic test
  files. The production audit database was decided "not now" on 26 Dec (#436
  comment 8089877459).

## 2026-12-26 — Release 7.1 deployed to production (109fae5)

- 26 Dec 2026 18:11Z: #485 merged, release candidate at `109fae5` (#478, #484,
  #485). Staging runs 51988476033, 51989959729, 51989703493 and 51989821571
  passed by 18:31Z.
- 18:52Z: owner approval typed, naming `109fae5`. 18:55Z: a new keep policy for
  the rollback image was refused (limit of 10 cleanup policies per
  repository); 18:58Z: the image was added to the existing policy
  `keep-rollback-84ef497`, the other nine unchanged. `main` fast-forwarded
  `cacc9bf` to `109fae5` (no force). 19:05:50Z production seen on the commit,
  revision `guardentra-prod-build-2026-12-26-003`. No rules step. Production
  smoke run 51994453963 passed. #124 comment 8101191992.
- Impact: a vendor's corrections after "Remediate" are saved and recorded
  (#481); vendors can keep a copy of their answers and ask a colleague (#436
  B8). Limitation: the correction round was not repeated on production.
  Rollback: kept build `build-2026-12-26-002` at `cacc9bf`. Remaining owner
  decision: removing old keep policies; the others are as listed for Release 7.

## 2026-12-27 — Staging: #493 security rules and partner access switched on

- Issues: #354, #370, #409. Target: `guardentra-staging` only; production
  `NOT DEPLOYED`, unchanged on `109fae5`.
- 10:44Z: owner approval typed for the `19435b8` rules, the partner access
  setting and one made-up partner company; 10:46Z: raised to up to three
  companies.
- 10:49:12Z: Firestore rules of `19435b8` published on staging while it served
  `82eb8c3` (same rules file); read-back equal. Ruleset
  `f9e07e08-c6f2-4025-a2c2-4b2f8967643a` to
  `d163b09d-d8e6-45be-a51a-3b6b679cdc4c`. Partner check with the setting off
  passed (run 52097325730).
- 10:57:45Z: `system/partner_access` switched on; it did not exist before.
  Partner check with the setting on passed (run 52098258902), then smoke and
  regression (52099198052) and the journey (52099227350). Two made-up companies
  were created and stay on staging; the later partner check on `59d3ab5` (run
  52107773949) created the third, so the approved number is used up.
- Impact: on staging, partner staff assigned by their admin can read and edit a
  client's vendors and assessments in the browser once both companies agreed.
  Rollback of these two steps: delete `system/partner_access`, then point the
  release back to the earlier ruleset. That closes the browser access only; to
  close partner access fully, also switch off `PARTNER_WORKSPACES_ENABLED` on
  staging and roll out again (`docs/adr/partner-workspaces.md`).
- Next: Release 8. Remaining owner decisions: that release with its rules
  publish, the Identity Platform upgrade of `guardentra-prod`, and switching the
  three features on in production.

## 2026-12-28 — Staging: Release 8 security rules, sign-in service of production upgraded

- 13:24Z to 14:11Z: #506, #510 and #511 merged; final Release 8 commit `c35197f`.
- 17:22:03Z: Firestore rules of `c35197f` published on staging (owner approval
  typed 17:15Z); ruleset `d163b09d-d8e6-45be-a51a-3b6b679cdc4c` to
  `fc5b8a08-3a44-405c-a91d-db4542ad4fa9`, read-back equal. Smoke and regression
  run 52346845285 and journey run 52346863899 passed afterwards.
- 23:28Z: read-only check on `guardentra-prod`: the sign-in service is on
  Identity Platform (upgrade done by the owner in the console).
- Impact: none for customers. Production stayed on `109fae5`.

## 2026-12-29 — Release 8 deployed to production (c35197f)

- 09:23Z: owner approval typed, naming `c35197f`, partner workspaces, answer reuse,
  the weekly email, the vendor standard, the optional authenticator app, the
  security rules, partner access and the 12-character minimum.
- 09:25Z: authenticator app allowed in the production sign-in service. 09:26:18Z:
  12-character minimum for new passwords. 09:27Z: rollback image added to the
  existing policy `keep-rollback-84ef497`, the other nine unchanged. 09:28Z: `main`
  fast-forwarded `109fae5` to `c35197f` (no force; the direct push used the owner's
  bypass of the pull-request rule, as in earlier releases).
- 09:32:41Z: production seen on the commit, revision
  `guardentra-prod-build-2026-12-29-001`. 09:33:12Z: security rules published and
  read back. Production smoke run 52492134834 passed.
- 09:38:37Z: `system/partner_access` switched on; it did not exist before.
  Production smoke run 52492983853 passed. #124 comment 8181298996.
- Impact: five features are available to customers for the first time, listed in
  Project State. Limitation: no signed-in check on production. Rollback: partner
  access off, the previous rulesets, then kept build `build-2026-12-26-003` at
  `109fae5`. Remaining owner decisions: removing old keep policies, outside checks
  in production, the vendor review reminder email, legal page wording, scanner VM
  size and engine update, removal of the synthetic test files, and the production audit database once a customer needs it.

## 2026-12-29 — Email sender program updated on staging and in production (0b22221)

- Issue: #507 (#508). Owner approval typed for staging and for production.
- 15:44Z staging, 15:53Z production: redeployed from `0b22221` with the same
  settings; one test email delivered in each; no scheduled recovery run missed. #507
  comment 8191369510. Staging journey run 52555777812 passed after the
  staging update.
- Impact: at the mailbox's daily limit, waiting emails are kept instead of lost.
  Limitation: the limit itself was not reached on a hosted environment. Rollback:
  redeploy from `3fad7be` with the saved settings.

## 2026-12-30 — Production: test data removed

- Owner approval typed 09:23Z, naming what goes and what stays. 09:26Z: the test
  companies, their sign-in accounts, records and files were deleted from
  `guardentra-prod` after a rehearsal with restore on staging; the check afterwards
  passed. Only the owner's own workspace and the two switches `system/uploads` and
  `system/partner_access` stay. No application or rules change.
- Rollback: a private copy is kept outside the repository; records and files can be
  put back, sign-in accounts only without their passwords.

## 2026-12-30 — Staging: paid test companies and the #553 security rules

- 11:06Z to 11:11Z: two made-up companies created on staging; one on the Enterprise
  plan, one with the Elite partner plan (owner approval typed 09:23Z, staging only;
  #546, run 52737076439).
- 14:42:59Z: Firestore rules of `8ae06ae` (#553, #552) published on staging while it
  served `11d9c33` (same rules file); owner approval typed 14:42Z; read-back equal.
  Ruleset `fc5b8a08-3a44-405c-a91d-db4542ad4fa9` to
  `e863e69d-62ce-4f73-a47a-27178da7b6f1`. Afterwards passed: journey 52772786248,
  paid companies 52775117101, smoke and regression 52775405090.
- Impact: production unchanged on `c35197f`. Rollback on staging: point the release
  back to the earlier ruleset; first switch `CUSTOM_QUESTIONNAIRES_ENABLED` off there.
- Next: the final full test and the release planned for 4 Jan 2027. Remaining owner
  decisions: that release with its rules publish, the legal pages, and the ones
  listed for Release 8 except the synthetic test files, which are now removed.
