# No-upload launch

Source: Dec 13 launch checklist in #all-guardentra (Atdhe's decision, Dot verifies).

GuardEntra launches without file uploads. There is no production malware scanner and no dedicated audit database at launch, and no spend on either before the first paying client signs. Do not market this release as supporting evidence uploads or durable audit trails.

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
| Storage rules | `storage.rules` `uploadsEnabled()` | every client write is denied: `portal/{assessmentId}/…`, `orgs/{org}/vendors/{v}/evidence/…`, `orgs/{org}/vendors/{v}/attachments/…`. Reads are unchanged. |
| Firestore rules | `firestore.rules` `evidenceReferencesAllowed()`, `vendorAttachmentsAllowed()` | assessments: stored `evidenceByQuestion` entries cannot be added, changed, dropped or cleared (org members, admins and portal sessions), so an untrusted file keeps blocking Approve. Vendors: `attachments` may only shrink. |
| Server | `server/lib/uploadsSwitch.ts`, `server/lib/evidenceAccess.ts` | `POST /api/portal/evidence-validate` returns 403 `UPLOADS_DISABLED` before touching Storage, the trust map or the scanner queue. `POST /api/portal/submit` ignores client evidence and keeps the stored list. |
| Approve | `checkApproval()` in `src/lib/vendor/assessmentExceptions.ts`, used by `handleOrgDecision` and the review page | a required question with no file does not block Approve (Atdhe, Dec 14), but every required question must be answered. An absent evidence map counts as no files. The approval is stamped `approvalBasis: 'answers_only'` (decision, audit event, review screen, decision PDF). Every stored file must be verified clean: a quarantined, failed, pending or unscanned file blocks on a required or optional question, also when a rebuilt questionnaire no longer has its question, and even if a clean file sits next to it. An assessment with no questions cannot be approved. A failed switch read keeps the strict rule and also requires every stored file to be clean. |
| UI | portal: `uploadsEnabled` in the `POST /api/portal/session` response (no extra Firestore listener, #124 projected portal); staff pages: `useUploadsEnabled()` in `src/lib/uploadsSwitch.ts` | the vendor portal shows a notice instead of the file picker and explains how to describe evidence in comments. Staff attachment upload and the AI review file picker are hidden. The evidence-gap email no longer asks vendors to upload. The review screen explains why Approve is unavailable. |

Unchanged: existing files stay readable through the scan-gated download routes; the scanner routes and trust records are as before. With uploads on, the approval rule is as before, except that an absent evidence map now counts as no files and blocks Approve, like an empty one, and that an assessment with no questions cannot be approved.

Portal draft saves leave `evidenceByQuestion` out while uploads are off. The portal loads evidence from the projected view, which keeps six fields per row, so echoing it back would rewrite a stored row with any other field and be denied by the no-upload rules (Dot's Dec 13 legacy-row check).

Storage rules can read at most two Firestore documents per request. Each upload path reads exactly two (`users/{uid}` or `assessments/{id}`, plus `system/uploads`). Do not add a third document read to an upload rule.

## Known gaps and decisions for the owner

- **Approve on written answers (decided Dec 14).** While uploads are off, Approve may rely on the vendor's written answers for required questions that truly have no files (the file list is absent or empty), and is recorded as such. Other questions may still carry trusted files. A quarantined, failed, pending, unscanned or unreadable (missing or malformed) file entry still blocks Approve. Turning uploads on restores the strict evidence rule for new decisions; earlier answers-only approvals keep their stamp.
- **Simulated upload panels** (`AICopilotPanel` evidence locker, `GovIntelSuite` behind a feature flag) send no files, but their copy talks about uploading. Copy cleanup is separate.
- **AI evidence review** (`POST /api/ai/evidence-review`) takes text, not files. The file picker that filled the text box is hidden; pasting text still works and nothing is stored as a file.
- **Bulk vendor CSV import** reads the CSV in the browser to create vendor records. No file is stored, so it stays on.

## Verifying (Dot)

1. Rules: `npm run test:storage-rules` and `npm run test:firestore-rules` (see the "No-upload launch" sections).
2. Server: `npx vitest run src/tests/uploadsSwitch.test.ts`.
3. Hosted (after deploy clearance): `system/uploads` is missing or not `enabled: true`, and the deployed Storage and Firestore rulesets contain `uploadsEnabled()`. In staging, a denied write as a portal session and as an org admin and member outside the UI. No test-file upload in production unless Atdhe authorizes it.

## Turning uploads on (first-paying-client gate)

Not before: Atdhe approves the scanner and private audit quote, both are provisioned and active, and Dot has verified clean/quarantine and scanner-failure behaviour, durable submission/decision audit with chain verification, monitoring and recovery. Then an operator with console access sets `system/uploads` to `{ enabled: true }` in that environment. No redeploy is needed, and setting it back to `false` (or deleting it) turns uploads off again.

For staging demos with synthetic test files, the same switch can be set in staging only. Never reopen production uploads for a demo.
