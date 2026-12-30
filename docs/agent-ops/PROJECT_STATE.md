# GuardEntra Project State

## 2026-12-30 — After Release 8: release candidate ahead of production

Release candidate at `3d67fb861c06a61fa6d372a3202d66f9cde2f8da`. Production and
`main` stay on `c35197f` (Release 8). A release is planned for Monday 4 Jan 2027;
it still needs the final full test and the owner's typed approval naming the commit.

Merged since Release 8. Not in production, except the email sender program (#508,
below):

- Plans and prices: #527 (price page and plans from the December price sheet;
  #526), #541 (features follow the plan, partner pools and client numbers are
  counted; #540), #555 (the partner client limit also holds when two clients
  confirm at the same moment; #554).
- New features, each decided by the plan: #536, #551 (Reports page, vendor risk
  report as PDF; #535), #542, #553, #557, #558 (a company's own questionnaires;
  #528, #552, #556), #538, #559 (a partner's brand on client reports; #537).
- Screens and emails: #514, #516 (vendor questionnaire pages; #513, #515), #518
  (lists on office laptops, look check; #517), #520 (email layout; #519), #524
  (faults from the careless-user test; #523), #534 (slogan; #533), #550 (footer
  year; #549).
- Robustness: #508 (mail limit, reminder scan, limits per person, vendor writes;
  #507).
- Checks only: #522 (look check in Safari's engine; #521), #546 (sign-in to two
  made-up paid companies on staging).

Production settings that take effect with the next rollout:
`VITE_FEATURE_EXECUTIVE_REPORTS` (build flag), `CUSTOM_QUESTIONNAIRES_ENABLED` and
`PARTNER_REPORT_BRANDING_ENABLED`, in both production files.

**Order for the next production release: the security rules first, then the app.**
`CUSTOM_QUESTIONNAIRES_ENABLED` works as soon as the new revision serves, and #553
needs its rules live before that (`docs/CUSTOM_QUESTIONNAIRES.md`). Release 8 did it
the other way round. The local browser suite of `c35197f` passed with the new rules
(51 of 51, a local run on emulators without a public record), so we expect the app
in production to run on them until the rollout. Way back: the app first, the new
rules stay.

Rules: only `firestore.rules` changed (#553), live on staging since 30 Dec 14:42:59Z
as ruleset `e863e69d-62ce-4f73-a47a-27178da7b6f1` (before:
`fc5b8a08-3a44-405c-a91d-db4542ad4fa9`). `storage.rules` and
`firestore.indexes.json` are the same as in Release 8.

Email sender program: `0b22221` (#508) on staging since 29 Dec 15:44Z and in
production since 15:53Z, settings unchanged, one test email delivered in each (#507
comment 8191369510).

Hosted checks on staging, all passed. Runs on `3d67fb8` itself are not listed here;
they belong on #559:

| Check | Run | Commit |
|---|---|---|
| Smoke, regression (page speed is report only) | 52800965076 | `3640354` |
| Reports in the paid and the free company | 52795803691 | `2cf1dd3` |
| Journey | 52797240382 | `2cf1dd3` |
| Partner brand on a client's report | 52784766019 | `5d8cf1f` |
| Paid companies with the whole questionnaire round, new rules live | 52775117101 | `11d9c33` |
| Journey, new rules live | 52772786248 | `11d9c33` |

Limitations: no signed-in check on production. The two paid companies on staging
are made up and their plans were set by hand; no payment provider is connected.
Not yet done: the final full test on the release commit.

## 2026-12-29 — Release 8 deployed to production (c35197f)

**Production and `main` are at `c35197fee165c8e14b700b9cbc37f8a30d98479f`.** What
is on staging since then is in the section above.
Revision `guardentra-prod-build-2026-12-29-001`, seen live at 09:32:41Z on 29 Dec
2026. Owner approval typed in the release thread at 09:23Z, naming the commit, the
features, the security rules, the sign-in changes and partner access. Evidence:
#124 comment 8181298996.

- Contents since Release 7.1 (`109fae5`): everything in the 27 Dec section below,
  and
  - #474 (weekly summary email; #436 B9) and #479 (the customer's own vendor
    standard; #436 B11), both switched on in production by #506;
  - #480 (outside checks on vendors; #472, #436 B3), switched off in production;
  - #506 (production switches; removing a team member also ends that person's
    assignments to client workspaces; #409);
  - #510 (rules and app: a vendor's rating follows the recorded review result,
    score and due date fields are kept by the server; #436) and #511 (each change
    of a sent-back decision gets its own history entry; #436);
  - staging settings and tests #500 to #505.
- First use in production: partner workspaces, answer reuse, the weekly summary
  email, the vendor standard without its AI part (`PARTNER_WORKSPACES_ENABLED`,
  `VENDOR_ANSWER_REUSE_ENABLED`, `WEEKLY_SUMMARY_ENABLED`,
  `VENDOR_STANDARD_ENABLED`; the first two also have a build flag) and an
  authenticator app as an optional second sign-in step (build flag
  `VITE_TWO_STEP_SIGN_IN`). Still off: outside checks, the AI part of the
  vendor standard, the vendor review reminder, the legal pages, the shared
  request limiter and the audit database.
- Sign-in service of `guardentra-prod`: upgraded to Identity Platform by the owner
  (read back 28 Dec), authenticator codes allowed 09:25Z, 12-character minimum
  for new passwords 09:26:18Z. Existing shorter passwords still sign in.
- Security rules published 09:33:12Z: Firestore ruleset
  `74e96c02-da25-4859-bf82-3daf0af82f7d`, Storage ruleset
  `0c17fca0-fc64-4fbf-9804-5a86065e49b5` (content unchanged); both read back equal
  to the files at the commit. `system/partner_access` on since 09:38:37Z.
- Not published: the index `audit_material_intents (state, createdAt)` (#475),
  needed only before the production audit database is switched on.
- Checks on the commit: staging smoke and regression run 52346845285, journey
  52346863899, two-step sign-in 52351969788, answer reuse 52353648742, correction
  round 52353851845, partner check 52407670647, all with the released rules live on
  staging; read-only production pre-checks PASS (known stale pins excepted);
  production smoke 52492134834 (before partner access) and 52492983853 (after it);
  production log 09:32:41Z to 09:39:22Z with 0 ERROR entries and 0 responses with a
  5xx status; exactly the four expected new variable names. AI file reader proof at
  start: `address`, before the server accepted requests.
- Limitations: no signed-in check was made on production. Not tested: a real
  phone scan of the QR code, a Google account with a second step. The 12-character
  rule was read back in production and tried only on staging. Activity history is
  off in production, so a client cannot look up there what partner staff did
  (`docs/adr/partner-workspaces.md`, "Settled for Release 8").
- Rollback (not used): delete `system/partner_access`; then the previous rulesets
  (Firestore `96ddcfc6-da7b-4c26-9e8e-4681df006ae1`, Storage
  `e85f6746-520b-4455-a396-1a18a011e053`); then the kept build
  `build-2026-12-26-003` at `109fae5`, whose image is kept by the policy
  `keep-rollback-84ef497`. The server part of partner workspaces closes only with
  the build. The authenticator setting stays on, so nobody loses a second step they
  added. After such a rollback, removing a team member no longer ends that
  person's assignments to client workspaces: look for leftovers before switching
  partner access on again.

## 2026-12-27 — After Release 7.1: release candidate ahead of production

**In production since Release 8 on 29 Dec 2026, see the section above. The text
below describes 27 Dec, when this was on staging only.** Release candidate at
`59d3ab541d8ae43acaddb7296f4afde1f445dc12`, verified on staging on 27 Dec 2026.
Merged since Release 7.1:

- Vendor and customer screens: #486, #487, #497 (phone layout, home-screen app),
  #490, #492 (plain wording, home page; #489), #498 (dashboard).
- Sign-in: #488 (optional second step with an authenticator app; #360).
- Partner workspaces (#354): #473 (the partner confirms or declines a request),
  #491 (organization check on the impact page; #409), #493 (rules: partner staff
  cannot change a vendor's owner name; #409).
- Answer reuse (#370): #493 (rules: the choice is fixed after creation).
- Audit record: #475, #496 (waiting entries are relayed oldest first; a paused
  server no longer holds the queue; #436), #491 (entry when a rating returns to
  an earlier value; #406).
- AI file reading: #483 (the check of the reader's memory limit now runs before
  the server accepts requests, waiting at most 10 seconds; #437).
- Hardening: #477 (shared validation on nine AI routes, `cross-spawn` update,
  shared request limiter, production infrastructure as code; #476, #402).
- Staging switches and checks #494, #499; docs #482.

Staging only settings, all three features off in production:

- Answer reuse, partner workspaces and the second sign-in step are switched on
  in `apphosting.staging.yaml` (#488, #494).
- Authenticator codes are allowed on `guardentra-staging` since 26 Dec 18:20Z.
- Firestore rules of `19435b8` (#493) are live on staging since 27 Dec
  10:49:12Z: ruleset `d163b09d-d8e6-45be-a51a-3b6b679cdc4c`, before that
  `f9e07e08-c6f2-4025-a2c2-4b2f8967643a`. The setting `system/partner_access` is
  on since 10:57:45Z. Owner approval typed 10:44Z, staging only.
- The index `audit_material_intents (state, createdAt)` (#475) is live on
  staging since 26 Dec 18:26Z.

Hosted checks on staging, all passed:

| Check | Run | Commit |
|---|---|---|
| Second sign-in step | 52030639372 | `0b17c54` |
| Answer reuse | 52052853527 | `94cfb1a` |
| Partner access, setting off | 52097325730 | `82eb8c3` |
| Partner access, setting on | 52098258902 | `82eb8c3` |
| Partner access, setting on, with rating and approval | 52107773949 | `59d3ab5` |
| Smoke and regression | 52106336003 | `59d3ab5` |
| Journey (only test code and notes changed after it) | 52104965140 | `c8a0cf7` |

Audit queue after #496 (27 Dec 04:33Z to 10:49Z): no timeout or lost connection
in the staging log, 0 entries waiting or given up. From 26 Dec 20:43Z to 27 Dec
03:41Z the log held 42 such lines, most likely caused by #475; no entry was lost.

What production still needs before these features can be used there, each with
the owner's specific approval: the release itself, the #493 rules publish after
the app is live, the Identity Platform upgrade of `guardentra-prod` with
authenticator codes allowed, the production switches, and `system/partner_access`.
The #475 index is needed only before the production audit database is switched on
(decided "not now", #436 comment 8089877459).

Limitations: not run on staging: downloading an evidence file as partner staff
(uploads are off there), declining or asking for changes as partner staff, and
the browser writes refused by the #493 rules (#354 comment 8120301558). The
answer reuse check ran before the #493 rules were live. No real phone, no real
authenticator app scan and no Google account with a second step was tested.
Answer reuse looks at up to 50 questionnaires per vendor. The shared request
limiter stays off everywhere. `infra/envs/prod` has never been planned or
applied; `infra-ci` checks its format, validity and mocked guardrail tests only.

## 2026-12-26 — Release 7.1 deployed to production (109fae5)

**Production and `main` were at `109fae505610f6b36bc30d069d0ff514ca6c8adc` until
Release 8 on 29 Dec 2026.**
Revision `guardentra-prod-build-2026-12-26-003`, seen live at 19:05:50Z on 26 Dec
2026. Owner approval typed in the release thread at 18:52Z, naming the commit.
Evidence: #124 comment 8101191992.

- Contents since Release 7 (`cacc9bf`): #478 (vendor portal: copy of the
  answers, ask a colleague, safe saving for two people on one link; #436 B8),
  #485 (corrections after a "Remediate" decision are saved and recorded, the
  earlier submission is kept; #481), and test-only #484.
- App only: `firestore.rules`, `storage.rules`, the index file,
  `firebase.json`, the hosting files and the package files are unchanged. The
  switches and rulesets are the ones listed for Release 7 below. The two vendor
  portal buttons are on by default (`VITE_FEATURE_PORTAL_KEEP_AND_SHARE`).
- Checks: staging smoke and regression run 51988476033, journey run
  51989959729 and correction rounds 51989703493 (returned before the fix) and
  51989821571 (new) on the commit; read-only production pre-checks PASS (known
  stale pins excepted); production smoke run 51994453963; production log
  19:04Z to 19:17Z with 0 ERROR entries and 0 responses with a 5xx status.
- Limitations: the correction round was proven on staging, not repeated on
  production, and no signed-in check was made there. The audit entry of the
  second submission is covered by unit tests only. Corrections that were not
  stored before this release have to be entered again. The AI file reader's
  memory-limit proof passed at start on this revision (`address`) after failing
  on the two before; no file has been read in production yet (#437).
- Rollback (not used): the kept build `build-2026-12-26-002` at `cacc9bf`; no
  rules step. It would bring #481 back (see the rollback note in #485). The
  image repository has reached its limit of 10 cleanup policies, so this image
  is kept by the existing policy `keep-rollback-84ef497`; the next release
  needs one freed first or the same approach.

## 2026-12-26 — Release 7 deployed to production (cacc9bf); AI provider key replaced

**Production and `main` were at `cacc9bfc3bfddb2ae3b624e522c5602bc3d9b245` until
Release 7.1 the same day.**
Release rollout created 26 Dec 2026 13:58:19Z, finished 14:01:26Z (revision
`guardentra-prod-build-2026-12-26-001`). The same commit was rolled out again
for the key replacement below; production served revision
`guardentra-prod-build-2026-12-26-002`, seen live at 16:35:27Z. Owner approval
for the release typed on 26 Dec 11:35Z, naming the commit, the security rules
publish and AI file reading. Evidence: #124 comments 8094983003 and
8098585083.

- Contents since Release 6 (`84ef497`): #457, #460, #461, #462 (audit record:
  uploaded files, workspace settings, scheduled tamper check, AI provenance),
  #466 (rules: browser write paths replaced by server routes are closed),
  #455, #463, #467, #468, #469, #470, #471 (AI evidence review: file reader
  limit, 60 s deadline, choice per workspace, quote check limits, notices,
  start time, production setting; #437), #459 (due date shown at once), and
  docs or test-only #458, #465.
- Security rules published after a green smoke, 14:06:38Z: Firestore ruleset
  `96ddcfc6-da7b-4c26-9e8e-4681df006ae1` (#466), Storage ruleset
  `e85f6746-520b-4455-a396-1a18a011e053` (content unchanged); both read back
  equal to the files at the commit. No index change.
- Switches in production: uploads on; assessment emails on; AI file reading
  available (`AI_REVIEW_FILES_ENABLED`), off for each workspace until its
  admin turns it on, only for files uploaded from 26 Dec 18:00Z
  (`AI_REVIEW_FILES_NOTICE_FROM`). Not set, so off: the vendor review reminder
  and the legal pages build switch. The audit database stays off, so the
  scheduled tamper check (#461) does not run in production and recorded
  actions stay in the Firestore journal.
- AI provider key: new key created, accepted by the provider in two test
  calls, stored as secret version 3, the same commit rolled out again, old key
  deleted 17:06:56Z. Owner approval typed 16:20Z.
- Checks: staging push QA run 51927815650 and journey run 51929055964 on the
  commit, journey run 51861398790 on the same rules file; read-only production
  pre-checks PASS (known stale pins excepted); production smoke runs
  51958293640 (old rules), 51958774604 (new rules) and 51976467820 (new key);
  production log 14:01Z to 14:09Z and 16:35Z to 17:04Z with 0 ERROR entries
  and 0 responses with a 5xx status.
- Limitations: AI file reading is not proven in production. Both revisions
  logged `[ai] evidence file reader limit: none` at start. No file is read
  unless that proof passes; the first file review tries it again, and until
  then a review uses the written answers (#437). No AI answer with the new
  key, no test upload and no signed-in check was made on production after the
  release. #481 (a vendor's corrections after a "remediate" decision are not
  saved) was present in this release and is fixed in Release 7.1.
- Rollback (not used): rulesets first (Firestore
  `82ff4675-f2d1-4d7d-9bbe-fb4d55f6a58d`, Storage
  `58d616ac-b79f-42bd-b917-0538685ef4d3`), then the kept build
  `build-2026-12-24-003` at `84ef497` (keep policy `keep-rollback-84ef497`).
  Builds from before 16:35Z use an older secret version, so their AI features
  do not work unless the deleted key is restored (possible for 30 days).

## 2026-12-24 — Release 6 deployed to production (84ef497)

**Production and `main` were at `84ef497e3ba68c4fe84018159411cce5b170e60a` until
Release 7 on 26 Dec 2026.**
Revision `guardentra-prod-build-2026-12-24-003`, rollout created 24 Dec 2026
23:41:56Z, serving by 23:45:21Z. Owner approval typed in the release thread on
24 Dec 23:32Z, naming the commit. Evidence: #124 comment 8050110728.

- Contents since Release 5.1 (`9e20b48`): #438, #445, #449, #451 (audit
  record: automatic reminders, vendor link copies, archived assessments, team
  invitations, the vendor impact rating and the decision record are made or
  recorded on the server; #436), #440 (change a due date; send one
  questionnaire to many vendors), #443 (add-on topic packs; #442), #446
  (duplicate warning on import), #439 and #448 (AI evidence review can read
  clean uploaded files, behind its own switch; #437), #450 (legal page
  framework, unpublished and without wording), and docs or test-only #444,
  #447, #453, #454.
- App only. No change to `firestore.rules`, `storage.rules`, the index file,
  `firebase.json` or the production hosting files; no rules step. Rulesets
  read back unchanged: Firestore `82ff4675-f2d1-4d7d-9bbe-fb4d55f6a58d`,
  Storage `58d616ac-b79f-42bd-b917-0538685ef4d3`.
- Switches in production after this release: uploads on (since 21:25:30Z, see
  the section below); assessment reminder and status emails on. Not set, so
  off: AI file reading (`AI_REVIEW_FILES_ENABLED`), the vendor review reminder
  (`VENDOR_REVIEW_REMINDER_ENABLED`), the legal pages build switch. The new
  revision has the same 24 environment variable names as the previous one.
- Checks: staging smoke and regression run 51683063991 and journey run
  51684237124 on the commit; preflight P1 to P5 PASS; the acceptance pre-check
  with `-ScannerRollout -AutomaticEmailRollout` passed E1, E2, E3, E7, E8, P4,
  P6a, P7, P8, P10, P11; production smoke run 51688641308 pinned to the
  commit. Uploads proven on the new revision with synthetic files (owner
  approval typed 23:49Z): clean PDF recorded clean at 23:50:05Z, the standard
  antivirus test file recorded quarantined at 23:50:19Z. 0 mail documents
  since the rollout.
- Limitations: AI file reading is not proven on hosting (the staging
  rehearsal of 24 Dec, run 51679174172, read no files) and stays off. The
  new revision logged 4 ERROR entries, all HTTP 503 on the browser audit batch
  call during the two test uploads; the audit database is not enabled in
  production and the same was seen on the previous revision, so it is a
  follow-up, not a regression. The release scripts' uploads check now expects
  uploads on. Two more synthetic test files from this release remain on the
  synthetic assessment.
- Rollback (not used): the kept build `build-2026-12-24-002` at `9e20b48`
  (keep policy `keep-rollback-9e20b48`); rules need no change. Uploads can be
  switched off independently.

## 2026-12-24 — Uploads switched on in production (#73)

**Evidence uploads with virus scanning are on in production since 24 Dec 2026
21:25:30Z** (`system/uploads` enabled = true). Production still serves
`9e20b48204143bf9fa75e1bc8b78831a8769ee07`, revision
`guardentra-prod-build-2026-12-24-002`; no app, rules or `main` change in this
step. The release candidate is ahead of production again. Owner approval typed
in the release thread on 24 Dec 21:18Z. Evidence: #73 comment 8046997621 and
#124 comment 8046997962.

- Steps: scan queue `evidence-malware-scan` already limited to 1 scan at a
  time and 1 per second (set in the first attempt, between 18:38Z and
  18:48Z); connectivity test from the live revision to the scanner
  REACHABLE at 21:22:38Z; queue resumed; scanner probes (clean and the
  standard test file) and six pre-switch checks PASS; switch set at 21:25:30Z.
- Proof with synthetic files on a synthetic assessment: clean PDF recorded
  clean (engine clamav) at 21:26:19Z; the standard 68-byte antivirus test file
  recorded quarantined and infected (signature `Eicar-Test-Signature`) at
  21:26:34Z and shown as blocked on the vendor page. Exactly these two objects
  were created after the switch. Read-back at 21:32Z to 21:34Z as expected;
  production smoke run 51669923438 passed on the commit.
- First attempt the same evening: uploads were on from 18:50:44Z to 18:55:00Z
  and were switched off because the infected-case test file was recorded
  clean. Cause: a wrong test fixture (the test string inside a 189-byte PDF,
  which the scanner did not flag, as expected for the test string inside
  another file), not a scanner fault. Exactly two
  files, both test files, were uploaded in that window. Before that, the
  connectivity step failed once on a command argument the installed gcloud
  refused (nothing was created); the operator script was corrected.
- Switches in production now: uploads on; scan queue running; the vendor
  review reminder is off; assessment reminder and status emails stay on.
- Limitations: the scanner VM is an e2-micro with little free memory and its
  ClamAV engine is 1.4.6 where 1.4.7 is recommended; both are later changes
  with their own approval. Four synthetic test files from this step remain on
  the synthetic assessment. Only small test files have been scanned in
  production; the 25 MB case was measured on the VM itself (13.6 s).
- Rollback (not used after the second switch): the operator rollback step
  sets `system/uploads` enabled = false and pauses the queue within seconds.

## 2026-12-24 — Release 5.1 deployed to production (9e20b48)

**Production, `main` and the release candidate are all at
`9e20b48204143bf9fa75e1bc8b78831a8769ee07`.** Revision
`guardentra-prod-build-2026-12-24-002`, rollout created 24 Dec 2026 14:57:50Z,
serving by 15:02:59Z. Owner approval typed in the release thread on 24 Dec
14:53Z, naming the commit. Evidence: #124 comment 8037462494.

- Contents since Release 5 (`3fe8175`): #441 (rules: the server-held vendor
  review fields and the assessment reminder and status-email controls can no
  longer be changed from a browser; tracking issue #360) and #325 (production
  scanner connection: Direct VPC egress and the scanner settings in the two
  production hosting files, plus the release pre-check flags; #73).
- Rules published 15:05:24Z to 15:05:25Z: Firestore
  `82ff4675-f2d1-4d7d-9bbe-fb4d55f6a58d` (`firestore.rules` LF sha256
  `21ad7493a26c86eefe73be55e88dcfbf21aaa9006e35519b5c3a158f9ec60ba6`), Storage
  `58d616ac-b79f-42bd-b917-0538685ef4d3` (content unchanged). Both read back
  matching the commit. The same Firestore rules file has been live on staging
  since 13:32:45Z (ruleset `508e3ac0-a06e-4e78-aa1c-f4cec9bf94b4`).
- Switches in production after this release: uploads off (`system/uploads`
  absent); the scan queue `evidence-malware-scan` is paused; the vendor review
  reminder is off; assessment reminder and status emails stay on.
- Checks: preflight P1 to P5 PASS; the acceptance pre-check with
  `-ScannerRollout -AutomaticEmailRollout` passed E1, E2, E3, E7, E8, P4, P6a,
  P7, P8, P10, P11; production smoke runs 51610883238 (before the rules step)
  and 51611098347 (after it), both pinned to the commit; no ERROR in the new
  revision's logs (4 WARNING entries, all 404 request lines from the smoke
  probe) and 0 new mail documents at 15:12Z. Staging evidence for the
  same commit: QA run 51595851774 and journey run 51596993480.
- Limitation: the app prints no scanner line at start-up, so this release does
  not prove the scanner connection. It will only be tested in the uploads step
  (connectivity test, then synthetic test uploads), which stays a separate owner
  decision.
- Rollback (not used): rules back to Firestore
  `775ea652-0b6f-4d70-b3dc-e80bf453bd30` and Storage
  `66a2d06e-c230-4a3c-bd1d-c6eb18b0350b`, then the kept build
  `build-2026-12-24-001` at `3fe8175` (keep policy `keep-rollback-3fe8175`).

## 2026-12-24 — Release 5 deployed to production (3fe8175)

**Superseded later the same day by Release 5.1 (section above).** At the time
of this release production, `main` and the release candidate were all at
`3fe8175095efc5f061ab08d4db87c07cb238ae21`. Revision
`guardentra-prod-build-2026-12-24-001`, rollout created 24 Dec 2026 13:01:40Z,
serving by 13:07:29Z. Owner approval typed in the release thread on 24 Dec
12:56Z, naming the commit. Evidence: #124 comment 8034185443.

- Contents since Release 4 (`01e2955`): #425 (Approve may rest on written
  answers with uploads on), #430 (score ring), #429 (unused region router
  removed), #432 (vendor questionnaire improvements), #433 and #434 (vendor
  review reminder email), #435 (staging-only switch for that email), and the
  docs #426, #427, #428.
- App only. No rules, index or production hosting file changed; nothing was
  republished. Live rulesets read back unchanged: Firestore
  `775ea652-0b6f-4d70-b3dc-e80bf453bd30`, Storage
  `66a2d06e-c230-4a3c-bd1d-c6eb18b0350b`.
- Switches in production: uploads off (`system/uploads` absent); the vendor
  review reminder is off (`VENDOR_REVIEW_REMINDER_ENABLED` is set only in the
  staging file; the worker logs "disabled"); assessment reminder and status
  emails stay on as since Release 4.
- Checks: preflight P1 to P5 PASS at 12:59:48Z; first email pass count 0;
  production smoke run 51591555420 pinned to the commit, 12 of 12, perf success;
  mail look at 13:16Z showed 0 new mail documents and no error in the new
  revision's logs. Staging evidence for the same commit: QA run 51346905771 and
  journey run 51347677013; the review email was proven on staging (#431).
- Rollback (not used): the kept build `build-2026-12-23-001` at `01e2955`
  (keep policy `keep-rollback-01e2955`); rules need no rollback.
- The Release 5 prerequisite of the next section is met: #425 is in production.
  The scanner connection (#325) and the uploads switch remain separate owner
  decisions.

## 2026-12-23 — After Release 4: release candidate ahead of production (#425, #427)

**Source and staging only, not in production (production stays on `01e2955`, see
the next section).** Verified 23 Dec 2026 on staging at
`1823718d6e77dcc6894b4f3cfa825a644a464515`:

- #425 (`c817bbf`, #73): with uploads on, Approve may rest on a written answer
  for a question that has no evidence file; every stored file must still be
  clean. Owner decision of 22 Dec (#73 comment 7967050762). Staging evidence:
  smoke and regression run 51208280896 and normal journey run 51210278300 on
  `c817bbf`; scanner rehearsal journey run 51302745967 on `1823718` with uploads
  on (34 clean files passed, the test virus file blocked, one written answer
  without a file, Approve recorded with the basis shown). #73 comment 7988158940.
  The staging scanner VM ran 09:51Z to 09:58Z and is stopped again; staging
  uploads are off.
- #427 (`1823718`): the one-deployment-per-region ADR (#347) is accepted (docs).

Release 5 prerequisite: #425 must be in production before uploads are ever
switched on there (#325 stays held; the A4 rollout remains an owner decision).
With uploads off, the approval rule is the same with and without #425; #425 also
rewords the note shown where an answer has no file.

## 2026-12-23 — Release 4 deployed to production (01e2955)

**Production (`guardentra-prod`), Verified 23 Dec 2026 00:16Z:** guardentra.com
serves `01e29554db929a120560f41bb2f7ebd5096ec776` (build `build-2026-12-23-001`,
100% traffic since 00:15:51Z). At release time `main` = the same commit (fast-forward
from `f65d189`, no force) and it was the RC head; the RC has since moved on (#425
onward), which is not in production. Rules from the same commit are live and read
back as matching: Firestore ruleset `775ea652-0b6f-4d70-b3dc-e80bf453bd30`
(`firestore.rules` LF sha256 `d30d2b1f62a9e1479f58e67c131fa0398f31e1c3f034e75348422e37bcbe4954`),
Storage ruleset `66a2d06e-c230-4a3c-bd1d-c6eb18b0350b` (file unchanged since
Release 3). Read-only production smoke run 51206495401 pinned to the commit: 12/12
passed, page-speed job passed. Owner approval: typed in the project thread on
22 Dec 15:08Z naming the commit, release time chosen by the owner on a decision
card ("tonight at 01:00 Vienna"); not released before 23 Dec 00:00Z, the start of
the Free plan. Evidence: #124 comment 7973234381.

Release 4 contents (53 commits over Release 3): vendor answers only through the
vendor's private link, with the permission matrix in CI (#361, #378); in-house
security items of #360 (verified senders and a daily email allowance #382, member
removal, role change, seat limit and single-use invitations #392, no browser
delete of a sent assessment #395, 12-character passwords with optional two-step
sign-in behind a switch that is off #396, vendor contact and assessment labels
server-only #415, recorded "Change contact" for administrators #418); automatic
vendor reminders and assessment status emails (#366, #373, #377, #381), switched
ON in production with this release (#412, owner direction of 21 Dec); company
logo (#362); Release 4 screens, review dialog and phone fixes (#369, #379, #383,
#388, #404, #408, #417, #421, #424); homepage additions (#386, #419); Audit Lab
and readiness fixes (#389, #391, #405); browser error reports to the server log
(#368); status page link and trust register row (#397, #398); page reload
recovery for cancelled downloads (#423); stricter Approve check with uploads on
(#413) and the scanner rehearsal journey (#414), uploads still off in production.
Built but switched OFF everywhere: partner workspaces (#355, #380, #387, #390,
#400, #401, #403, #407, #410, #411, #416; switch document `system/partner_access`
absent in production) and vendor answer reuse (#371).

Staging got the rules first: the #415 file as ruleset
`8a02b2a9-dad1-4c51-b7f0-75aa513dd99a` on 22 Dec 08:42Z (previous
`251aa072-0ec1-46c4-b2bc-ea229242435b`), journey run 51013581043 passed on it;
smoke and regression run 51031226405 and journey run 51032688219 passed on the
release commit.

Read-only checks before the release (owner's PC): preflight P1 to P5 PASS after
the keep policy, production `org_invites` 0 documents, first-pass email count
0 reminders / 0 answers-in / 0 decision emails, mail consumer `deliverMail` and
`recoverMail` ACTIVE. Nothing was queued by the first pass right after the rollout.

Limitations: production evidence is smoke only; the automatic emails have not yet
sent a real message in production, and the mail consumer had delivered one
message before this release. `ops/prod-release-acceptance/01-readonly-prechecks.ps1`
still carries pins from the August release and prints stale FAIL lines (script
fault, to be corrected). Recorded, cause not proven: 2 of about 66 staging
sign-ins took about 31 s in repeated test runs; the same code was already in
production.

Rollback for Release 4 (not used): rules back to Firestore
`d52701b2-792e-4db9-b9a6-945695b67348` and Storage
`dbea0827-c14f-4c23-92ae-70cedc9b5e91` first, then the kept build
`build-2026-12-20-001` at `f65d189` (keep policy `keep-rollback-f65d189`).
Emails only: set `ASSESSMENT_REMINDER_WORKER_ENABLED` and
`ASSESSMENT_STATUS_MAIL_ENABLED` to "false" and roll out.

Remaining owner decisions: the A4 upload and scanner rollout (#325), the two-step
sign-in switch-on (needs the Identity Platform upgrade), partner workspaces
switch-on. The data region ADR was accepted on 23 Dec 2026 under the owner's
delegation of routine choices; the owner can still object.

## 2026-12-20 — Release 3 deployed to production (f65d189); Release 2 on 19 Dec (b19dc0e)

**Production (`guardentra-prod`), Verified 20 Dec 2026 about 14:06Z:** guardentra.com
serves `f65d189e66e772502b9034e48f9b20ce6a1b7dee` (build `build-2026-12-20-001`,
rollout SUCCEEDED, 100% traffic). At release time `main` = RC = `deploy/staging` =
the same commit (main fast-forwarded, no force); RC and `deploy/staging` have since
moved on (#362 onward), which is not in production. Rules from the same commit are live and read back
as matching: Firestore ruleset `d52701b2-792e-4db9-b9a6-945695b67348`, Storage
ruleset `dbea0827-c14f-4c23-92ae-70cedc9b5e91`. Read-only production smoke run
50635280910 pinned to the commit: 12/12 passed (finished 14:10Z). Owner approval: decision card
13:50Z and typed approval 13:51Z in the project chat. Evidence: #124 comment
7888187679.

Release 3 contents (21 commits over Release 2): UI slices (#327, #357), pricing page and homepage copy (#339),
page speed (#330), dependency audit fix (#332), AI evidence review (#338, #343),
Free plan limit with start `2026-12-23T00:00:00Z` (#337), phone sign-in start-up
(#340), upload screens with uploads still off (#342), activity history (#344),
data region card (#346), flaky-test gate (#326), journey test changes, and the
rules fix #358: an org browser can no longer change a vendor's submitted answers
or stamp `completedAt` (two same-organization findings from a 20 Dec scan).

Staging got the #358 rules first (ruleset `4216a7e9-3af5-44a5-915e-4222513cf46c`,
previous `710441e2-84ae-4a6c-9208-a16e30e429af`); QA run 50633687446 and journey
run 50633697320 passed on them.

Rollback for Release 3 (not used): rules back to Firestore
`edcbb999-f227-4e7e-9bda-931fbde47adf` and Storage
`21e5f158-0729-48b5-aecb-6266a8436a80` first, then the kept build
`build-2026-12-19-002` at `b19dc0e` (keep policy `keep-rollback-b19dc0e`).

**Release 2, Verified 19 Dec 2026 21:54Z:** production served
`b19dc0e1269f1d6a57d81c1b83ec76dec7f52443` (build `build-2026-12-19-002`) with the
two rulesets named above as its rules; smoke run 50544625740 12/12. Evidence:
#124 comment 7875410853. Release 1 (`a6035a9`) launched 19 Dec 16:47Z.

Not changed by these releases: uploads stay off, the scan queue stays paused, the
audit trail is not switched on in production, no payment provider is configured.
Limits: hosted journey acceptance is on staging only; production has smoke
evidence, not a full journey. Remaining owner items: a look at guardentra.com, one
iPhone Google sign-in on staging for #340, optional `flaky-check` as a required check.

## 2026-11-28 — #124 refresh allowance source correction

The existing #290 writer separated assessment-view refresh from the unchanged
shared submit/validate/download30/minute allowance. Session remains20/minute.
Mounted-router tests on localhost reproduced two isolation failures before the
correction and pass after it, including successful real-handler submission with
synthetic persistence after exhausting refresh. Focused portal/evidence tests:
103 PASS. Exact head/build/CI evidence is recorded on #290. No hosted acceptance,
merge, deployment, rules or configuration change. Slack coordination resumed in
existing thread1795731196.443939; no new controller/agent. Remaining release
gates remain open; no numeric readiness change claimed.

## 2026-11-26 — #124 historical privacy source boundary checkpoint

Existing source correction PR #290 prepares a vendor projection instead of a
full assessment fetch. Candidate rules deny direct portal reads whenever the
five historical private reviewer keys exist. Org historical reads and vendor
answer saves remain allowed; no records are rewritten. Safe scan listeners stay;
legacy scans use bounded scoped refresh. Before: five privacy negatives failed.
After: 104 focused API/UI/evidence cases,189 Firestore,23 Storage,TypeScript and
client/server build PASS. Published head/current CI belongs to #290; source-only,
not deployed protection. Decision/rollout/rollback limits are in
TASK_124_LEGACY_PORTAL_READ.md. Full hosted acceptance and release gates remain.

## 2026-11-26 — #210 portal organization isolation source checkpoint

Existing correction PR #290 extends published c957ad1 with explicit portal-token
exclusion from organization authority in Firestore, Storage, vendor mutations
and notification intents. Historical admin-shaped portal profiles do not grant
organization access. Scoped portal reads/uploads remain supported. Regression
tests reproduced five API, four Firestore and three Storage failures before the
respective corrections. After correction: 121 focused API/evidence cases,
182 Firestore and 23 Storage checks PASS; TypeScript and client/server build PASS.
Exact published head/current CI is recorded on #290. No live rules, data, IAM,
secrets, provider call, merge or deployment. Existing reviewer-field copies are
not migrated; hosted acceptance remains open. See TASK_210_PORTAL_ORG_ISOLATION.md.

## 2026-11-25 — #144 billing authority source checkpoint

The existing source correction PR #290 also contains a bounded #144 follow-up
from published `d7b6532dd38c495c9239ed884443d90b13459dad`. Checkout requires
explicit admin/owner authority and unbound billing; completion rechecks current
tenant/role and refuses conflicting customer/subscription mappings atomically.
Provider customer identity must match the signed checkout. Stale/duplicate and
current-subscription status semantics remain. Synthetic actual-handler tests
reproduced 17 failures before correction. Exact updated head/CI evidence is on
#290; no payment, provider configuration, tenant data or deployment was changed.
See TASK_144_CHECKOUT_AUTHORITY.md. Hosted billing acceptance remains open.

## 2026-11-25 — #210 portal AI authority source checkpoint

On `fix/210-portal-ai-authority` from published candidate
`93a89482aa35b03c14233ebdb6e07d283efdd662`, the existing AI middleware refuses
portal claims on all routes except POST /propose-answers. That handler keeps
its independent assessment-claim and trusted-evidence authorization. An
organization profile attached to a portal uid does not grant general AI access.
The actual-router synthetic regression failed on /analyze before the guard;
99 focused middleware/router/evidence cases passed after correction. Exact
publication/typecheck/build/CI evidence belongs to the task PR. No real model
call, merge, deployment, data/rules/configuration change or new spend. Cursor's
integration branch is untouched. This is not full #210 or production acceptance.
See TASK_210_PORTAL_AI_AUTHORITY.md. Coordination is in ChatGPT/GitHub while
Slack is unavailable; no replacement controller or agent was created.

## 2026-11-19 — combined source tree, not a release

The #124 terminal-assessment commits and published #288 audit-boundary commit
`f01d446f372add5deb9422a05ec8efd6eff141b6` are together on
`cursor/terminal-assessment-immutable-c439`. The two 2026-11-18 checkpoints
below stay as written. This is not an RC merge, rules deployment, or hosted
acceptance. Production NO-GO.

## 2026-11-18 — #124 terminal assessment source checkpoint

Portal resubmit now refuses a stored approved, conditional, or rejected
decision, including when the lifecycle looks reopened. Rules pin the same
terminal outcomes against answer, comment, and evidence rewrites and against
a client correction reopen. remediate and a bare decidedAt stay nonterminal.
No rules deployment or hosted acceptance is claimed. See
TASK_124_TERMINAL_ASSESSMENT.md. Production NO-GO.

## 2026-11-18 — #74 client audit trust-boundary checkpoint (source only)

On published base 018ced4c8c602fb815897a5fa3b99d1061d96c98, synthetic actual-handler
regressions reproduced browser control of canonical material event identities.
Task branch `fix/74-client-audit-boundary` rejects client event IDs and server-journal
lifecycle types in the shared single/batch HTTP parser. Trusted journal relay and
SQL identity mapping are unchanged. The 36 new boundary cases pass; focused audit
suites pass 79/79 and TypeScript passes. Exact commit/PR/CI are in the task handoff.
No merge, deploy, live exploit, migration, rules/IAM/secret/config change or current
hosted audit acceptance is claimed. Independent review and #74/#124 hosted proof
remain required. See TASK_74_CLIENT_AUDIT_BOUNDARY.md and appended transition.

## 2026-11-17 — #144 bounded checkout reconciliation checkpoint

The independent finding in #144 comment 6898820689 was reproduced on published
candidate fdc7e449b521babbcc05be2919dfe1e76f9d53e2: checkout completion granted
active paid limits even when the retrieved subscription was inactive. Task branch
`fix/144-checkout-current-status` now reuses the existing subscription.updated
status/limit policy, retaining the catalog gate and atomic ledger/cursor guards.
Actual-handler synthetic regressions plus existing focused billing suites pass
43/43; TypeScript passes. Exact implementation SHA and remote CI belong to the
task PR; no merge, deployment, provider or runtime acceptance is claimed here.
See TASK_144_CHECKOUT_CURRENT_STATUS.md and the appended transition. This narrow
checkpoint does not refresh the historical inventory below. Production NO-GO.

> ## ⚠ STALE DISPATCH QUARANTINE — Issue #140
>
> This file is a **historical snapshot**, not current scheduling or release authority.
> It was last comprehensively reconciled on 2026-09-15 and contains repository/live rows
> that have not all been reverified against the current control plane.
>
> Before any dispatch, merge, deploy, cloud, or P0 decision:
> 1. read protected `main` from the live GitHub branch API;
> 2. read the current bound issue/PR checkpoints and exact-head CI;
> 3. use #116 for live cloud inventory instead of inferring runtime resources from this file;
> 4. preserve `MERGED != STAGING_LIVE_VERIFIED != PRODUCTION_LIVE_VERIFIED`;
> 5. treat P0 #126 legacy App Hosting automatic-rollout integrity as unresolved until live readback proves otherwise.
>
> When #140 was reworked onto the release candidate (2026-10-30), `main` was
> `7a3ab1f` and `release/rc-2026-10-08` was `93e2f01`; the two had diverged.
> **Do not reuse either SHA without rereading GitHub.** Dated checkpoint sections below
> record evidence at their own date only.
>
> `PROJECT_TRANSITIONS.md` remains append-only historical evidence and is not quarantined.

## 2026-10-08 — Issue #74 preparation checkpoint (not deployed)

2026-10-09 addendum: both workflows on the documentation head
`193343d95ce2002d6e167db81ed01bcdf9ea5ad8` are verified SUCCESS (CI 37712508453;
infra-ci 37712508458). Authenticated Owner output returned 404 for the proposed state
bucket and confirmed the operator's project Owner binding. The same IAM snapshot
exposes inherited runtime Storage access, including overlapping Firebase Admin
permissions. State isolation is BLOCKED; the bootstrap must not proceed until a
reviewed correction is approved. Preparation adds a read-only collector and default-
false isolation gate; no live IAM/cloud changes are authorized or performed.

Collector correction: the Owner's first inventory attempt failed before report
creation because predefined-role describes incorrectly received `--project`.
The collector now uses the explicit staging billing project for global predefined
roles, retaining resource project scope on other calls. Windows regression coverage
checks arguments, overlapping roles, failure-before-report and no-overwrite behavior.
No complete live inventory or cloud changes are claimed; corrected-head CI is pending.

2026-10-09 subsequent metadata: full collector validates project number and direct
organization parent `280975227603`; four runtime Storage roles are unconditional.
Returned organization IAM binds only the human operator; runtime Token Creator is
account-level self access. No dedicated state project appeared among returned active
direct organization children. Preparation now recommends a separate state-only
project, documented in `docs/release/AUDIT_STAGING_STATE_ISOLATION_DESIGN_74.md`.
Subsequent preparation adds an isolated root, required verified billing input,
fixed identifiers/operator, default-false live-plan review gate and mocked guardrails.
No live plan, live denial test or approved project creation exists yet. CI caught and preparation corrected an overlength project display name; corrected
head validation remains pending. New-project
transient default-network cleanup and implicit Compute API enablement are disclosed
in the proposed scope; staging networking is unchanged. Billing/policy metadata has
advanced, while global names, operator policy admission, costs and custody remain open.

2026-10-09 planning prerequisite checkpoint: tested isolated root SHA
`1f56352a81e91c48950fea45ea572cd2140ea9b6` passed CI/infra-ci and Owner Windows
validation. Organization directory customer matches allowed-member policy; billing
account is open USD under that organization. Recorded proposal review permits a real
local-backend plan. Plan/apply, actual ADC identity, encrypted state custody,
residency/cost acceptance and live access tests are still pending; no cloud mutation.

Real state-bootstrap plan received for code `1f56352a81e91c48950fea45ea572cd2140ea9b6`:
4 add / 0 change / 0 destroy; Owner-supplied saved-plan SHA-256 recorded in
`docs/release/AUDIT_STAGING_STATE_BOOTSTRAP_APPROVAL_PACKET_74.md`. This advances
planning evidence only. Actual ADC identity, encrypted local-state/recovery custody,
exact apply approval and live access proof remain pending. NOT APPLIED/DEPLOYED.

2026-10-09 custody steering: Owner-supplied ADC identity is admin@guardentra.com,
verified email true. Owner selected cloud custody with no Windows encryption changes.
Existing C: encryption was observed read-only; no setting changed. The exact-plan
packet now proposes a temporary local bootstrap interval followed by isolation tests
and a separately reviewed GCS migration/recovery check. No remote state or live access
proof exists yet. Prior documentation head ec4b03d1ceeafc09ae574f2601f2e214e0f39b03
passed CI 37982899583 and infra-ci 37982899577. Apply approval remains pending.

2026-10-09 bootstrap execution checkpoint: Owner terminal reports 4 added, zero
changed/deleted for the exact saved plan. Uploaded metadata confirms new state project
748382914138 ACTIVE under org 280975227603, intended billing, protected/versioned
US-CENTRAL1 bucket and human Object Admin. Project IAM also contains expected new-
project service agents; bucket has generated STATE-project basic-role convenience
bindings. No staging runtime grant is listed. Enabled Compute/OS Login/Storage APIs,
empty networks list. Effective access, remote migration and recovery remain unproven.
Both workflows on preparation head 6a78c6be839a1880bee1ab4a4a497efba89f3fdd PASS.
No SQL creation, application rollout, merge or production mutation is evidenced.

2026-10-09 access checkpoint: Owner enabled diagnostic API only in state project.
Seven runtime Storage permissions evaluated NOT_GRANTED across bucket/project/org
allow policies, with deny-explanation errors; no real runtime request denial claimed.
Human synthetic upload, exact-generation download, hash match and current cleanup PASS
(75 bytes, generation 1791577394388974). Bootstrap migration is prepared separately;
not performed yet. Retained test version is not a Terraform state backup.

2026-10-09 remote bootstrap custody: Owner init -migrate-state confirmed empty GCS
destination, migrated state, matched lineage/four resource addresses; remote serial 6.
Bootstrap prefix guardentra/bootstrap/isolated-staging-state, distinct from audit.
Unique local pre-migration backup preserved; generated backend.tf stays Owner-local.
Actual state recovery and database network/identity/transport gates remain pending.
No Cloud SQL creation, application deployment, merge or production change.

2026-10-09 database planning inventory: fresh transcript lists 42 default subnets,
43 routes, zero global addresses/peerings/SQL instances. Candidate 10.20.0.0/16 has
zero overlap with returned primary subnet/specific route ranges (Python ipaddress).
Separate new-worktree database plan preparation permitted after audit state-prefix
absence check. No SQL apply approval, credentials, TLS/runtime attachment or rollout
is implied. Preserve existing Owner worktrees and bootstrap backend.

2026-10-09 real database plan: 8 add / 0 change / 0 destroy; exact hash in approval
packet. Review found no explicit encrypted-only SSL mode or API deletion protection.
Local code correction/tests/CI prepared; ORIGINAL PLAN SUPERSEDED, DO NOT APPLY.
Format/diff checks PASS; local provider startup prevents validation. New-code CI,
replacement plan and DB identity/private transport/cost review pending. Publication
blocked by automatic disclosure review; three earlier notes plus source changes local.

2026-10-09 replacement DB plan review: executable 89637c01768808ecd203f89102c2dabe4707ee3a
passed CI 37988873225 / infra-ci 37988873231; named-staging five security tests PASS.
Owner saved replacement plan 8 add / 0 change / 0 destroy explicitly includes encrypted-
only SSL and API deletion protection. Exact hash/action/cost packet prepared for
infrastructure-only approval; no SQL apply authorized yet. DB credentials, actual
private client path, migrations, runtime integration and rollout remain separate gates.

This narrow addendum does not refresh the historical snapshot below.

- Draft PR #183, branch `infra/named-staging-audit-74`, verified preparation commit
  `9cd2584ce2d6966e77ff499e3a49769ec8b2e21d`; exact application RC remains
  `8db71492f5c1eac4d74b47ec239e4e94acac20ff`.
- Malformed SQL dollar quoting corrected; PostgreSQL 16.15 CI executed both migrations
  twice and passed a distinct application-login append-only privilege contract.
- Terraform CI now validates historical eu-staging, named-staging and the separate
  local-state staging-backend bootstrap. All roots passed; provider locks are tracked
  for named-staging/bootstrap on Linux and Windows amd64.
- `infra-ci` run 37712224946 and `CI` run 37712224826 both succeeded on that exact code
  commit. These are repository/preparation checks, not live #74 acceptance.
- Owner-supplied authenticated CLI output establishes staging revision/image digest,
  scanner/default-VPC/NAT topology, no listed SQL/PSA/state bucket and preserved audit
  secret metadata. The earlier Service Networking API enablement is recorded in the
  approval packet; this preparation turn performed no cloud mutation.
- BLOCKED: verified state-bucket absence/ownership and operator principal; exact local
  bootstrap plan/cost/custody; bootstrap approval if needed; final audit plan and DB
  identity/private connection method; final staging authorization and live acceptance.
- NOT DEPLOYED. No merge, staging/prod rollout, secret operation or production change.


Historical verified snapshot captured: 2026-09-15
Repository: `akurteshi-guardentra/guardentra`
Owner and merge/deployment authority: `@akurteshi-guardentra`

This is a navigation ledger, not independent proof. Verify claims using the issue, PR, commit, CI, or live platform evidence defined in `docs/agent-ops/SOURCE_OF_TRUTH.md`. Update it through a PR after a material verified transition.

Management hierarchy: `docs/agent-ops/AGENTIC_MANAGEMENT_MODEL.md` (L0 Owner → L1 Chief Dispatcher → L2 Managers → L3 Leads → L4 Execution → L5 Assurance). Hierarchy does not grant AI merge/deploy authority.

## Bounded release checkpoint — 2026-10-10

This checkpoint supplements the historical snapshot above; it does not refresh all live environments.

- PR #184 merged into `release/rc-2026-10-08` at `52008f86f40378c8d70f003a400e0921a05091b1`, closing the missing atomic founder organization/profile checks identified during #61 local-work reconciliation.
- Tested head `e02c0102d1632dbdb9701bf34250c7cffd5698b2`: CI run `38051666433` **SUCCESS**, including Firestore emulator, lint, Jest, Vitest, and dispatcher checks.
- Release PR #182 remains **OPEN / NOT MERGED INTO MAIN**. Updated candidate CI must be checked separately.
- Application and rules: **NOT DEPLOYED by this merge**. No production readiness score or live verification is inferred.
- Evidence and limitations: appended 2026-10-10 entry in `PROJECT_TRANSITIONS.md`.

## State vocabulary

| State | Meaning |
|---|---|
| `CLAIMED` | Reported but not reconciled |
| `VERIFIED` | Supported by the authoritative source |
| `COMMITTED` | Present in a named branch commit |
| `PR READY` | Pushed and represented by an open PR |
| `MERGED` | Present in protected `main` history |
| `DEPLOYED` | Released to a named environment with an identifier |
| `LIVE VERIFIED` | Deployed behavior checked in the target runtime |
| `BLOCKED` | Waiting on a named dependency/decision |

## Repository state

| Item | Verified state |
|---|---|
| Historical snapshot branch/commit | `main` was `a322f96146976a98a2b2ee800fdac7cce1af0380` at this snapshot (merge of PR #52); **not current authority** |
| Latest merged product/governance work | Prior: PR #24/#35/#38/#39/#40/#43/#44/#45/#46/#47. **PR #50 MERGED** (`de6ae269814b53250daf9a4ffb955d8788a02b17`) — coherent Firebase client / env-specific App Hosting config fix in repository history. **PR #52 MERGED** (authoritative evidence malware scanner + durable Cloud Tasks delivery) — feature tip `39fde456312586b1fff36a9cd68c13656ca6fa39`; merge commit `a322f96146976a98a2b2ee800fdac7cce1af0380`; post-merge CI run **#170** / `34902620059` **SUCCESS**. |
| Historical governance row | Issue #33 was the governance umbrella. Issue #53 / Action #9A was later **CLOSED / completed**; do not schedule it from this snapshot. Production application release SHA remains separate from repository history. |
| P0 Firebase client environment isolation | **PR #50 MERGED** at `de6ae269814b53250daf9a4ffb955d8788a02b17`. Repository fix present. Staging App Hosting yaml includes persisted Admin/project and coherent `VITE_FIREBASE_*` config; that baseline was subsequently included in the **#8H-D** staging release of tip `39fde45…`. Dedicated post-PR-50 onboarding regression E2E: **UNVERIFIED**. |
| P0 authoritative evidence scanner | **CLOSED** as a workstream. Code **MERGED** into `main`. **Staging: LIVE VERIFIED** (`cloud_tasks`). **Production: NOT DEPLOYED** (no scanner production deployment authorized). |
| P0-2 investigation | Issue #11 closed: Option B trust states. Scanner workstream completed via PR #52 (environment-specific deployment status below). |
| P0-2 implementation | Issue #37 is **CLOSED / COMPLETED**. PR #44 merged and previously live-verified on `guardentra-7f582`; PR #43 ledger close-out merged. |
| Framework inventory | Issue #25 is **CLOSED / COMPLETED**. PR #45 merged docs-only inventory: 54 controlKeys, 8 packs, 3 mapping subsystems, 112 claim rows; rights/provenance remain `unknown` or escalated unless stronger owner/publisher/counsel evidence is attached. |
| Framework claims / safe wording | Issue #26 is **CLOSED / COMPLETED**. PR #47 merged at `a213981ae6f9e252fa5880f4f2a19b3d31663ca4`. Product wording uses GuardEntra-authored assessment packs aligned to selected security domains; **no claim** of official certification, partnership, or publisher endorsement where unsupported. Disposition matrix: `docs/compliance/FRAMEWORK_CLAIM_DISPOSITION.md`. |
| P0-2 rejected PR | PR #36: **closed unmerged**; branch `fix/p0-2-evidence-before-scan` retained |
| Stale PR requiring disposition | PR #7; do not merge without rebase and scope review |

## Environment architecture (target vs live)

| Branch (Git) | Intended Firebase project | Live status |
|---|---|---|
| `dev` | `guardentra-dev` | **Not verified / not provisioned** |
| `test` | `guardentra-staging` | **LIVE VERIFIED** — see staging section |
| `main` | `guardentra-prod` | **LIVE VERIFIED** — public domain cutover **COMPLETE**; see production section |

Production public domain is **`guardentra-prod`**: apex `https://guardentra.com` cutover is **COMPLETE**; `www` canonical **301** redirect is **COMPLETE**; SSL/ownership are **ACTIVE**. DNS and custom-domain resources must **remain unchanged**. Legacy project `guardentra-7f582` is retained **only for rollback** — it is not the live production domain.

## Live runtime state — legacy rollback (`guardentra-7f582`)

| Layer | Live state | Reconciliation |
|---|---|---|
| Role | **Rollback / historical only** | Not the live production domain after cutover |
| Public domain | **Does not serve** `guardentra.com` | Apex + www traffic is on `guardentra-prod` |
| App Hosting | backend `guardentra`, `us-central1` | Retained for rollback; do not modify without separate owner authorization |
| Firestore rules | `(default)` release `cloud.firestore` → `projects/guardentra-7f582/rulesets/c12a5117-1675-4775-b25b-ca463b36e7dc` | Historical; unchanged by staging work |
| Storage rules | `firebase.storage/guardentra-7f582.firebasestorage.app` → `projects/guardentra-7f582/rulesets/7bf9df8c-474f-4100-b5cc-77d019d7b2a9` | Historical; unchanged by staging work |
| P0-1 outcome (historical) | Previously **DEPLOYED; BUNDLE VERIFIED** on this project | Production traffic now on `guardentra-prod` |
| Audit spine | Not enabled on this runtime | Staging also runs with `AUDIT_SPINE_ENABLED=false` |

## Live runtime state — staging (`guardentra-staging`)

| Layer | Live state | Reconciliation |
|---|---|---|
| Firebase project | `guardentra-staging` (project number `965959469996`) | Established and owner-accessible; billing linked |
| App Hosting | backend `guardentra-staging`, `us-central1` | Exact-SHA rollout of scanner tip: build `build-2026-09-14-001` **READY**; rollout `rollout-2026-09-14-001` **SUCCEEDED**; traffic **100%** on revision `guardentra-staging-build-2026-09-14-001` |
| Deployed source SHA | `39fde456312586b1fff36a9cd68c13656ca6fa39` | Matches PR #52 feature tip (pre-merge deploy; later merge commit `a322f96…` is repository tip) |
| Staging URL | `https://guardentra-staging--guardentra-staging.us-central1.hosted.app` | Homepage **200**; `/api/health` **200** |
| Runtime | `google-22` / Node.js (`nodejs_20260901_RC00`) | Compatible with `@google-cloud/tasks` Node ≥22 requirement |
| Authoritative evidence scanner | **LIVE VERIFIED** | `EVIDENCE_SCANNER_ENABLED=true`; delivery **`cloud_tasks`**; ClamAV `10.128.0.2:3310` **REACHABLE**; secret ref **PRESENT/REFERENCED** (value never logged) |
| Cloud Tasks | queue `evidence-malware-scan` / `us-central1` / **RUNNING** | Task OIDC SA `evidence-scan-task@guardentra-staging.iam.gserviceaccount.com`; **no user-managed service-account key created during #8H-C/#8H-D** (not a complete SA key inventory); durability **LIVE VERIFIED** (queue pause → `scan_pending` + task exists → resume → terminal) |
| Durable proof (#8H-E) | **PASS** | Clean → `clean` / clamav / clean; EICAR → `quarantined` / clamav / infected (`Eicar-Test-Signature`); generation binding **PASS**; idempotent deterministic task id **PASS**. Informational: live G1 stale task dispatch was not directly observed via `describe`; automated `stale_generation` ACK remains PASS |
| Firestore rules | `projects/guardentra-staging/releases/cloud.firestore` → `projects/guardentra-staging/rulesets/ca5b4258-18e2-4d79-880b-b1a4e9129585` | Emulator rules tests **PASS**; live unauthenticated/anonymous denial checks **PASS** (historical matrix) |
| Storage rules | `projects/guardentra-staging/releases/firebase.storage/guardentra-staging.firebasestorage.app` → `projects/guardentra-staging/rulesets/6a4560f0-deac-4dd7-be16-a274e4bb8b56` | Emulator **19/19 PASS**; live unauthenticated/anonymous denial checks **PASS** |
| Staging portal E2E (historical) | **LIVE VERIFIED — PASS** (2026-08-21) | Mode **`[mode: scoped-token]`**. Synthetic fixtures deleted. Superseded for scanner path by #8G/#8H-E proofs |

### Final staging portal E2E (verified behavior)

| Check | Result |
|---|---|
| Authenticated org login (staging Firebase Auth / client project) | **PASS** |
| Portal token mint | **PASS** |
| Scoped-token mode (`portalAssessmentId` claim) | **PASS** |
| Assessment A access | **PASS** |
| Assessment B isolation | **PASS** |
| Firestore cross-assessment denial (read/write) | **PASS** |
| Storage cross-assessment denial | **PASS** |
| Correctly scoped Assessment A Storage operation | **PASS** |
| Submission | **PASS** |
| Post-submit lock | **PASS** |
| Invalid/missing assessment fail-closed | **PASS** (HTTP 500 on missing assessment at time of final verification) |

Resolution note: later staging runtime env/traffic fixes (`GCLOUD_PROJECT`, Storage rules agent Firestore viewer IAM) resolved the earlier portal-session **500**. **Repository config:** `apphosting.staging.yaml` now persists `GCLOUD_PROJECT=guardentra-staging`, `GOOGLE_CLOUD_PROJECT=guardentra-staging`, `FIREBASE_STORAGE_BUCKET=guardentra-staging.firebasestorage.app`, and coherent staging `VITE_FIREBASE_*` settings. **#8H-D staging rollout** deployed exact PR #52 feature tip `39fde45…` (includes that staging config baseline). **Dedicated post-PR-50 onboarding regression E2E:** **UNVERIFIED** unless separately evidenced — do not claim it from config presence or scanner deploy alone.

## Live runtime state — production (`guardentra-prod`)

**Production application release SHA:** `29171a64078e3943149dccf63d8caa7650ad0125`. This is the deployed application SHA.

Documentation-only repository commits may advance `main` without changing the deployed production application while automatic production rollouts remain **DISABLED**.

| Layer | Live state | Reconciliation |
|---|---|---|
| Firebase project | `guardentra-prod` (project number `191663365586`) | **Provisioned** and owner-accessible; billing linked; org `280975227603` |
| App Hosting | backend `guardentra-prod`, `us-central1`, GitHub `main` | Deployed application SHA `29171a64078e3943149dccf63d8caa7650ad0125`; build `build-2026-08-27-001` **READY**; rollout **SUCCEEDED** at **100%**; Cloud Run revision `guardentra-prod-build-2026-08-27-001` |
| Automatic rollouts | **DISABLED** (`codebaseBranch=main`) | Manual first rollout only; auto-roll remains off |
| Production hosted URL | `https://guardentra-prod--guardentra-prod.us-central1.hosted.app` | Homepage **200**; `/api/health` **200** |
| Custom domain | `guardentra.com` (apex) + `www` → apex **301** | Cutover **COMPLETE**; SSL/ownership **ACTIVE**; DNS must remain unchanged |
| Runtime env | `APP_ENV=production`; `GCLOUD_PROJECT=guardentra-prod`; `GOOGLE_CLOUD_PROJECT=guardentra-prod`; `FIREBASE_STORAGE_BUCKET=guardentra-prod.firebasestorage.app`; `AUDIT_SPINE_ENABLED=false` | Set via App Hosting `overrideEnv` (no spine / no Cloud SQL) |
| Auth providers | Email/password **ENABLED**; Google **ENABLED**; Anonymous **DISABLED** | Portal uses scoped custom tokens (`portalAssessmentId`), not anonymous |
| Firestore rules | `projects/guardentra-prod/releases/cloud.firestore` → `projects/guardentra-prod/rulesets/2e9c308d-9889-4b16-8d55-63b4c77e5ce4` | Deployed 2026-08-27 from approved SHA rules |
| Storage rules | `projects/guardentra-prod/releases/firebase.storage/guardentra-prod.firebasestorage.app` → `projects/guardentra-prod/rulesets/76913163-f67e-44d6-b262-6362447d8726` | Deployed 2026-08-27; Storage SA granted `roles/datastore.viewer` for `firestore.get()` |
| Portal security gate | **LIVE VERIFIED — PASS** | Mode **`[mode: scoped-token]`**; A→A read/write **PASS**; A→B isolation **PASS**; submit/lock **PASS**; Storage A→A **PASS** / A→B **DENIED**; unauthenticated denials **PASS**; synthetic fixtures deleted |
| Malware scanner | **NOT DEPLOYED** on production | Scanner code is **MERGED** on `main` (PR #52) but **not** rolled out to `guardentra-prod`. Production remains MIME/size trust path until a separate owner-authorized production scanner deploy. Do not fabricate `clean` on production. Do not describe production as scanner-enabled. |

### Production portal E2E (verified 2026-08-27)

| Check | Result |
|---|---|
| Scoped-token mint (`portalAssessmentId`) | **PASS** |
| Mode | **`scoped-token`** (anonymous disabled / not used) |
| A→A Firestore read/write | **PASS** |
| A→B Firestore read/write | **PASS** (denied) |
| Submit + lock | **PASS** |
| Storage A→A / A→B / unauth / invalid path | **PASS** |
| Synthetic fixture cleanup | **PASS** (assessments/orgs + portal object deleted) |
| Synthetic Auth cleanup | **PENDING** (owner-authorized deletion in progress) |
| Synthetic gate users remaining | verify after cleanup |

**Domain cutover:** **COMPLETE.** Production domain is `guardentra-prod`. Apex cutover, `www` canonical 301, and SSL/ownership are active. **Do not modify production DNS, custom-domain resources, or legacy rollback resources without separate owner authorization.** No new domain cutover is pending.

Ledger updates in this PR remain documentation of verified state. They do **not** authorize DNS edits, domain remapping, or production deploys.

## Delivery position

| Track | Issues | Current position | Next gate |
|---|---|---|---|
| P0-1 vendor lock | #10, PRs #23/#24 | Code/rules/application deployed on `guardentra-7f582`; bundle markers live verified | Safely record production end-to-end submission evidence |
| P0-2 scan/review | #11 and #37 closed/completed; **PR #52 MERGED** | Code on `main`. **Staging scanner LIVE VERIFIED** (`cloud_tasks`, revision `guardentra-staging-build-2026-09-14-001`). **Production scanner NOT DEPLOYED**. | Separate owner authorization required for any production scanner infrastructure/config/deploy |
| Framework inventory | #25 | **COMPLETED / MERGED** via PR #45 | Preserve inventory as source evidence |
| Framework claims / safe wording | #26 | **COMPLETED / MERGED** via PR #47 | Hardening (#27–#28) not ready |
| Framework hardening | #27–#28 | Not ready | Requires approved design |
| Framework engine | #29–#31 | Not ready | Requires hardening and OSCAL-first authorization |
| Licensed adapters | #32 | Blocked | Requires executed permission and technical gates |
| Security spine | #12–#17 | Planned | Continue in dependency order after P0 gates |
| Staging verification | Infrastructure + portal E2E + scanner | **LIVE VERIFIED** on `guardentra-staging` (`cloud_tasks`; revision `guardentra-staging-build-2026-09-14-001`) | Keep production scanner **NOT DEPLOYED** until separately authorized; dedicated post-PR-50 onboarding regression remains **UNVERIFIED** |
| Production (`guardentra-prod`) | App + rules + scoped portal E2E + public domain | **LIVE VERIFIED**; domain cutover **COMPLETE** (deployed application SHA `29171a6…` / `build-2026-08-27-001`) | Synthetic Auth cleanup (owner-authorized); keep DNS/domain/rollback resources unchanged |

## Current blockers and risks

1. Production domain cutover is **complete**. Do not modify production DNS, custom-domain resources, or legacy rollback resources without separate owner authorization.
2. Dev project `guardentra-dev` may still be absent / not verified.
3. Production end-to-end customer submission evidence on the public domain is not fully recorded as a separate gate (prod portal security gate **PASS**; domain cutover **COMPLETE**).
4. PR #7 is stale.
5. Framework rights/provenance remain `unknown` or escalated for inventoried claim rows unless owner/publisher/counsel evidence is attached; product wording must stay conservative.
6. **Production malware scanner is NOT DEPLOYED.** Staging is LIVE VERIFIED. Authoritative `clean` on production still requires a separate owner-authorized scanner rollout; do not fabricate `clean` from MIME/size alone.
7. Staging Admin/project env is **persisted** in `apphosting.staging.yaml` and was part of the #8H-D staging release baseline. Dedicated post-PR-50 onboarding regression E2E remains **UNVERIFIED**.
8. Residual synthetic Auth user on `guardentra-prod`: `gate-noclaim-*@guardentra-test.invalid` — owner authorized deletion 2026-09-01; verify count **0** after cleanup completes.
9. **P0 Firebase client environment isolation:** repository fix **MERGED** via PR #50 (`de6ae269814b53250daf9a4ffb955d8788a02b17`). Do not equate merge or staging scanner deploy with a dedicated onboarding E2E proof.
10. **Local shell hygiene:** staging `GCLOUD_PROJECT` / `GOOGLE_CLOUD_PROJECT` leftover in a developer shell can contaminate Vitest region-router expectations. Clear overrides before local verification (see `docs/agent-ops/TOOLCHAIN.md`).

**Removed stale blockers:** permanent production project absent; public-domain cutover pending; global “no malware scanner exists” (replaced by environment-specific staging LIVE / production NOT DEPLOYED).

## Historical next actions at snapshot time — DO NOT DISPATCH

1. Issue #53 / Action #9A was later closed/completed; do not dispatch it from this list.
2. Separate owner command required for any **production** scanner infrastructure, App Hosting scanner enablement, or production deploy.
3. Production domain cutover is complete. Do not modify production DNS, custom-domain resources, or legacy rollback resources without separate owner authorization.
4. Do not merge PR #36. Do not delete `fix/p0-2-evidence-before-scan`. Do not reopen PR #39.
5. Do not install Agency Agents until separately authorized.

## Daily reporting

`GuardEntra Daily Brief` runs daily at 22:30 `Europe/Vienna`. It must separate repository and live state and must not mutate GitHub or deploy.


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

## 2026-10-15 — #201 material event id compatibility (source only)

Issue #201 records that `materialAuditEventId()` emits `mat_` plus 64 hex characters while migrations 001–003 keep `audit_outbox`, `audit_events`, and `audit_hash_chain` `event_id` columns as UUID. Owner comment 6194332694 authorizes a code-only correction, disposable PostgreSQL 16 tests, and one draft PR. It does not authorize merge, deployment, live SQL, replay, or audit enablement.

The correction maps those journal ids at `emitAuditIntent()` only, version `mat-uuid-v1`: RFC 4122 UUID v5 of the full source id. Firestore journal ids stay unchanged. Existing UUID inputs stay UUID inputs and are not remapped. A conflicting tenant or source id is rejected instead of treated as a duplicate. Migrations, checksums, infrastructure, and live data are unchanged.

This is a repository checkpoint on `fix/audit-material-event-id-201` from `release/rc-2026-10-08` at `bddba6628c2649588a1af96ecefb5cda1144262b`. It is not #74 acceptance, not a staging connection, and not deployed. The exact head SHA is the draft PR head.

Review 5535158630 on that first head required two corrections, still inside the same draft: a pre-PR UUID outbox envelope retries without being rewritten, and the worker rejects a mismatched tenant or source before it acknowledges the row or writes a chain link. Migrations remain unchanged. Not deployed.
