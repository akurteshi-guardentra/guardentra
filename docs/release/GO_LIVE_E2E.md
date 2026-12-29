# GuardEntra current-source staging → production go-live E2E

Issue: #124

This runbook is the final runtime release gate. It does not grant deployment or cloud mutation authority by itself.

## Current state: uploads are on in production (since 24 Dec 2026)

The owner switched uploads on in production on 24 Dec 2026 at 21:25Z, after the production scanner was connected (#73 comment 8046997621). For a production release today:

- the pre-check and step 5a below read back that `system/uploads` has `enabled: true` and that the deployed rules contain the `uploadsEnabled()` guard;
- a test-file upload in production still needs the owner's separate approval;
- staging keeps uploads off outside an approved rehearsal, so step 9 of the staging journey stays required there. Steps 10 and 11 are proven only by a rehearsal with uploads on, never by the normal journey;
- the audit database is still off in production, so step 15 stays DEFERRED there.

The next section records the launch decision of 13 Dec. Where it or the preconditions say that uploads are off in production, or that the production scanner is missing or deferred, this section applies instead.

## Launch mode: no uploads (Dec 13 launch checklist)

Atdhe chose a no-upload launch. There is no production scanner and no dedicated audit database at launch, and no spend on either before the first paying client signs. See `docs/release/NO_UPLOAD_LAUNCH.md`.

- File uploads are off. The switch is Firestore `system/uploads` (`enabled: true` turns uploads on). If the document is missing, uploads are off. Storage rules, Firestore rules, the server and the UI all read it.
- Steps 10, 11 and 15 below (clean scan, EICAR quarantine, audit chain) are **DEFERRED, not passed**. They stay open for the first-paying-client gate. A DEFERRED step never counts as PASS and never supports GO for uploads or durable audit.
- Step 9 (uploads blocked) is new and required.
- Do not market this release as supporting evidence uploads or durable audit trails.
- Demos use synthetic data and test files only, in staging or a separate demo environment, never by reopening production uploads.

## Preconditions

- protected `main` SHA is recorded exactly;
- required CI is green on that SHA;
- #72 invitation email delivery is live accepted in staging;
- #73 production scanner parity/proof: **DEFERRED** (no-upload launch; first-paying-client gate);
- #74 staging audit spine: **DEFERRED** (no-upload launch; first-paying-client gate);
- uploads are in the state expected for the target environment: off on staging (`system/uploads` is missing or `enabled` is not `true`), on in production since 24 Dec 2026 (`enabled` is `true`); in both, the deployed Storage/Firestore rules contain the `uploadsEnabled()` guard;
- current staging build/revision/source SHA is recorded;
- current production rollback baseline is recorded;
- controlled test identities/data are used;
- no secret values, tokens, raw auth output, provider prompts, or real customer data are captured.

## Staging journey (hosted, no file)

Every required step must be recorded in `GO_LIVE_E2E_EVIDENCE_TEMPLATE.json`. The run needs its own clearance. Do not rerun the old held suite (#299) just to get a green result.

Record for the run: the served app SHA, the harness SHA, the required CI for both, a scoped cleanup plan (dry run first; any deletion needs its own approval), and which steps actually passed.

1. Authenticate as a controlled pilot organization admin. (`tenant_bootstrap`)
2. Verify server-authoritative tenant/profile bootstrap. (`tenant_bootstrap`)
3. Add a controlled test vendor (vendor intake). (`vendor_create`)
4. Create an assessment and record stamped framework pack IDs/question-bank version. (`assessment_create`)
5. Send the invitation. (`invitation_queue`)
6. Prove `QUEUED -> PROVIDER_ACCEPTED -> INBOX_RECEIVED` for this run. (`provider_acceptance`, `inbox_receipt`)
7. Open the vendor portal through the link in the received email. (`portal_open`)
8. Answer questions; refresh/reload and prove durable persistence. (`answers_persist_reload`)
9. **Uploads blocked.** (`uploads_blocked`) The portal shows the "File uploads are not available yet" notice and no file picker. Staff attachment upload and the AI review file picker are hidden. With the switch off, a direct Storage write is denied for a vendor portal session and for a signed-in org admin and member outside the UI, and `POST /api/portal/evidence-validate` returns 403 `UPLOADS_DISABLED`. Use a generated one-line test file for the denied write in staging only.
10. Clean evidence `scan_pending -> clean`: **DEFERRED, not passed.** (`clean_evidence_scan`)
11. EICAR quarantine/fail closed: **DEFERRED, not passed.** (`eicar_quarantine`)
12. Submit the assessment without an attachment. (`assessment_submit`)
13. Review exceptions and finalize a bounded decision with residual-risk/remediation evidence. (`decision_residual_risk_remediation`) **Approve may rely on written answers for required questions that have no files** (with uploads off since Dec 14; with uploads on as well since the owner's decision of 22 Dec 2026, #73): the review screen says so, and the stored decision, audit event and PDF carry `approvalBasis: answers_only` / "Written answers accepted for questions without evidence files". A question whose file list holds a quarantined, failed, pending, unscanned or unreadable entry still blocks Approve. Record which basis the run produced.
14. Generate the decision packet/PDF. (`decision_packet_export`)
15. Audit event/outbox/worker/hash chain: **DEFERRED, not passed.** (`audit_chain_verify`)
16. Re-login/refresh and verify no false-success or lost state. (`relogin_persistence`)
17. Capture health/readback and cleanup evidence. (`health_cleanup`)

## Production promotion

Production may be promoted only after all required staging steps PASS on the exact release SHA.

1. Re-read protected `main` and compare to accepted staging source SHA.
2. Re-check environment/config drift.
3. Record exact production rollback baseline.
4. Deploy only through the existing approved production path.
5. Verify health/readback.
5a. Read back the uploads switch: `system/uploads` has `enabled: true` (on in production since 24 Dec 2026; before that, this step required it to be off), and the deployed Storage and Firestore rules contain `uploadsEnabled()`. Read-only; no test-file upload in production unless Atdhe authorizes it separately. (`uploads_blocked_readback`)
6. Run a bounded production smoke/E2E using controlled test data.
7. Verify tenant/environment isolation and no staging/prod leakage.
8. Record production build/revision/source SHA.
9. Clean up controlled fixtures.
10. Recalculate the #69 production-readiness score from live evidence.

## Result vocabulary

- `PASS`: direct evidence supports the required result.
- `FAIL`: observed behavior contradicts the requirement.
- `BLOCKED`: evidence cannot be collected with the available authority/tool.
- `SKIPPED`: allowed only for explicitly optional steps. Required steps may not be skipped.
- `DEFERRED`: not run and not passed, by owner decision. Allowed only for the steps listed in `deferred_until_first_paying_client` in the JSON template. Never counts as PASS.

## Hard release rule

`MERGED != STAGING_LIVE_VERIFIED != PRODUCTION_LIVE_VERIFIED`.

Only a complete, exact-SHA-bound evidence record with all required staging and production steps passing may support `PRODUCTION_LIVE_VERIFIED` / GO LIVE.
