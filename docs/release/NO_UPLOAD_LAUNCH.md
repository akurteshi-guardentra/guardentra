# No-upload launch

Source: Dec 13 launch checklist in #all-guardentra (Atdhe's decision, Dot verifies).

GuardEntra launches without file uploads. There is no production malware scanner and no dedicated audit database at launch, and no spend on either before the first paying client signs. Do not market this release as supporting evidence uploads or durable audit trails.

Update 20 Dec 2026: the production scanner infrastructure was built dark on 19 Dec (owner-run, spend approved 17 Dec, see #73; it is not connected to the app and its queue is paused) and the owner decided that uploads may go on with the scanner alone; see "Turning uploads on". Until that rollout happens, everything below is still the live state: uploads are off.

## The switch

One Firestore document controls uploads in each environment:

| `system/uploads` | Uploads |
|---|---|
| missing | **off** (default) |
| `{ enabled: true }` | on |
| anything else (`false`, `"true"`, no field) | off |

Only the Admin SDK or the Firebase console can write `system/*`. Clients, including vendor portal sessions, can read it.

Every layer reads the same document and fails closed:

| Layer | Where | With uploads off |
|---|---|---|
| Storage rules | `storage.rules` `uploadsEnabled()` | every client write is denied: `portal/{assessmentId}/…`, `orgs/{org}/vendors/{v}/attachments/…`. Reads are unchanged. The retired path `orgs/{org}/vendors/{v}/evidence/…` is closed to clients whatever the switch says. |
| Firestore rules | `firestore.rules` `evidenceReferencesAllowed()`, `vendorAttachmentsAllowed()` | assessments: stored `evidenceByQuestion` entries cannot be added, changed, dropped or cleared (org members, admins and portal sessions), so an untrusted file keeps blocking Approve. Vendors: `attachments` may only shrink. |
| Server | `server/lib/uploadsSwitch.ts`, `server/lib/evidenceAccess.ts` | `POST /api/portal/evidence-validate` returns 403 `UPLOADS_DISABLED` before touching Storage, the trust map or the scanner queue. `POST /api/portal/submit` ignores client evidence and keeps the stored list. |
| Approve | `checkApproval()` in `src/lib/vendor/assessmentExceptions.ts`, used by `handleOrgDecision` and the review page | a required question with no file does not block Approve (Atdhe, Dec 14), but every required question must be answered. An absent evidence map counts as no files. The approval is stamped `approvalBasis: 'answers_only'` (decision, audit event, review screen, decision PDF). Every stored file must be verified clean: a quarantined, failed, pending or unscanned file blocks on a required or optional question, also when a rebuilt questionnaire no longer has its question, and even if a clean file sits next to it. An assessment with no questions cannot be approved. Since the owner's decision of 22 Dec 2026 ("Allow written answers", #73) this rule is the same with uploads on, so the decision no longer reads the switch. |
| UI | portal: `uploadsEnabled` in the `POST /api/portal/session` response (no extra Firestore listener, #124 projected portal); staff pages: `useUploadsEnabled()` in `src/lib/uploadsSwitch.ts` | the vendor portal shows a notice instead of the file picker and explains how to describe evidence in comments. Staff attachment upload and the AI review file picker are hidden. The evidence-gap email no longer asks vendors to upload. The review screen explains why Approve is unavailable. |

Unchanged: existing files stay readable through the scan-gated download routes; the scanner routes and trust records are as before. With uploads on, the approval rule is as before, except that an absent evidence map now counts as no files and blocks Approve, like an empty one, and that an assessment with no questions cannot be approved. Update 21 Dec 2026: with uploads on, Approve is now also refused while a required question has no answer or while any stored file is not verified clean, even when a clean file sits next to it on the same question (the same two checks that already applied with uploads off; found by the staging scanner test, #73). Update 22 Dec 2026: the owner decided "Allow written answers" (#73 comment 7967050762). With uploads on, a required question answered in writing with no file no longer blocks Approve; the approval is stamped `approvalBasis: 'answers_only'` and shown as "Written answers accepted for questions without evidence files". Until then uploads on required a verified clean file on every required, answered question. Everything else stays: a blank required answer blocks, and so does any stored file that is not verified clean.

Portal draft saves leave `evidenceByQuestion` out while uploads are off. The portal loads evidence from the projected view, which keeps six fields per row, so echoing it back would rewrite a stored row with any other field and be denied by the no-upload rules (Dot's Dec 13 legacy-row check).

Storage rules can read at most two Firestore documents per request. Each upload path reads exactly two (`users/{uid}` or `assessments/{id}`, plus `system/uploads`). Do not add a third document read to an upload rule.

## Known gaps and decisions for the owner

- **Approve on written answers (decided Dec 14).** While uploads are off, Approve may rely on the vendor's written answers for required questions that truly have no files (the file list is absent or empty), and is recorded as such. Other questions may still carry trusted files. A quarantined, failed, pending, unscanned or unreadable (missing or malformed) file entry still blocks Approve. Until 22 Dec 2026 turning uploads on restored the strict evidence rule for new decisions. By the owner's decision of that day ("Allow written answers", #73) the same rule now applies with uploads on: an approval that rests on a written answer without a file is allowed and stamped. Before a decision, the reviewer still sees such questions listed as "Missing evidence" while uploads are on, so the gap is visible when they approve.
- **Simulated upload panels** (`AICopilotPanel` evidence locker, `GovIntelSuite` behind a feature flag) send no files, but their copy talks about uploading. Copy cleanup is separate.
- **AI evidence review** (`POST /api/ai/evidence-review`) takes text, not files. The file picker that filled the text box is hidden; pasting text still works and nothing is stored as a file.
- **Bulk vendor CSV import** reads the CSV in the browser to create vendor records. No file is stored, so it stays on.

## Verifying (Dot)

1. Rules: `npm run test:storage-rules` and `npm run test:firestore-rules` (see the "No-upload launch" sections).
2. Server: `npx vitest run src/tests/uploadsSwitch.test.ts`.
3. Hosted (after deploy clearance): `system/uploads` is missing or not `enabled: true`, and the deployed Storage and Firestore rulesets contain `uploadsEnabled()`. In staging, a denied write as a portal session and as an org admin and member outside the UI. No test-file upload in production unless Atdhe authorizes it.

## Turning uploads on

**Owner decision, 20 Dec 2026 (project thread, decision card "Allow production uploads with the virus scanner only, without the audit database?", answer "Yes, scanner only"):** production uploads may be switched on once the virus scanner is active and verified. The dedicated audit database is no longer a precondition for uploads; it is a separate decision. This replaces the 13 Dec rule that required both.

This decision changes the rule only. It is not the go for the rollout: each step that changes production (the release that carries the scanner configuration, resuming the scan queue, setting the switch, test uploads) still needs the owner's approval in its own packet (scanner "A4", the rollout step named in #73 and in the open, unmerged configuration PR #325).

Other release documents (`docs/release/GO_LIVE_E2E.md`, its evidence templates and `ops/prod-release-acceptance/RUNBOOK.md`) still describe the launch state and call the deferred steps the "first-paying-client gate". For the scanner steps (clean scan, EICAR quarantine) that gate now means this section. The audit steps stay deferred until the audit database is decided. `docs/EVIDENCE_SCANNER.md` and `docs/agent-ops/PROJECT_STATE.md` still show the production scanner as not deployed; their production rows are updated with PR #325 and the A4 rollout.

Not before all of these hold in that environment:

1. The scanner is provisioned and passed its checks (production: infrastructure built dark and passed `04-VERIFY` on 19 Dec 2026, owner-run, see #73; not connected to the app).
2. The live application revision carries the scanner configuration and can reach the scanner (connectivity test REACHABLE).
3. The scan queue is running, limited to what the scanner can handle (production e2-micro: one or two scans at a time; the queue is currently paused, and lowering the limit and resuming it are owner-approved A4 steps).
4. A clean test file ends as clean and the EICAR test file ends as quarantined, and a scanner failure leaves the file unverified (never clean).

Then, with the owner's approval for that step, an operator with console access sets `system/uploads` to `{ enabled: true }` in that environment. No redeploy is needed, and setting it back to `false` (or deleting it) turns uploads off again. A running scanner is a hard precondition: without it every uploaded file waits for a virus check that never comes.

What uploads without the audit database means, so nobody is surprised: uploads, scan results and decisions work, and the trust state of each file is recorded on the assessment. The tamper-evident audit trail and the activity history stay off until the audit database is chosen and switched on, so do not describe uploads as covered by a durable audit trail until then.

For staging demos with synthetic test files, the same switch can be set in staging only. Never reopen production uploads for a demo.
