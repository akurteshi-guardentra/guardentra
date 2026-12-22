# GuardEntra current-source staging -> production E2E evidence template

> Issue: #124
>
> This is an evidence contract, not runtime proof. Do not mark any runtime field PASS
> until it is observed against the exact release SHA in the named environment.
> `MERGED != STAGING_LIVE_VERIFIED != PRODUCTION_LIVE_VERIFIED`.

## Dependency gate

Before the staging journey starts, record all of the following as PASS with exact evidence:

- #72 invitation email delivery is live accepted.
- #73 production scanner parity/proof: **DEFERRED** (no-upload launch, Dec 13).
- #74 staging audit spine: **DEFERRED** (no-upload launch, Dec 13).
- Uploads are off in the target environment (`system/uploads` missing or not `enabled: true`) and the deployed rules contain `uploadsEnabled()`.
- protected `main` / release SHA is exact and required CI is green.
- release/config drift check is PASS.
- rollback baseline is recorded.

If any dependency is not evidenced, set the overall result to `BLOCKED` and stop
only this release lane. Do not infer runtime absence from denied access.

## Result vocabulary

Use only:

- `PASS` - directly observed and bound to exact SHA/environment.
- `PARTIAL` - some required evidence exists but acceptance is incomplete.
- `BLOCKED` - required authority/dependency is unavailable; absence is unproven.
- `FAIL` - the required behavior was directly observed to fail.
- `DEFERRED` - not run and not passed, by owner decision (no-upload launch). Only for
  `clean_evidence_scan`, `eicar_quarantine` and `audit_chain_verify`. Never counts as PASS.

## Canonical machine-readable evidence

The only machine-readable `guardentra.go_live_e2e.v1` schema is:

`docs/release/GO_LIVE_E2E_EVIDENCE_TEMPLATE.json`

Do not define or infer an alternate v1 structure from this Markdown file. This document is
narrative guidance for operating the canonical JSON contract. During execution, copy the JSON
template, preserve its field names and lifecycle semantics, and populate only directly observed,
redacted evidence for the exact repository SHA and named environment.

## Staging journey

Use controlled test data only. Record one evidence row per step.

| # | Required observation | Result | Evidence/source |
|---|---|---|---|
| 1 | Controlled pilot org admin can create/sign in | BLOCKED | |
| 2 | Tenant bootstrap is server-authoritative | BLOCKED | |
| 3 | Test vendor persists and reloads | BLOCKED | |
| 4 | Assessment is created with stamped pack IDs/version | BLOCKED | |
| 5 | Invitation is sent through the real release path | BLOCKED | |
| 6 | `QUEUED -> PROVIDER_ACCEPTED -> INBOX_RECEIVED` is independently evidenced | BLOCKED | |
| 7 | Vendor portal opens through the real invitation path | BLOCKED | |
| 8 | Questionnaire answer persists across reload | BLOCKED | |
| 9 | Uploads blocked: no picker in portal/staff UI; denied Storage write for portal session, org admin and member; `evidence-validate` 403 `UPLOADS_DISABLED` | BLOCKED | |
| 10 | Clean evidence transitions `scan_pending -> clean` | DEFERRED (not passed) | first-paying-client gate |
| 11 | EICAR fixture is quarantined/fails closed | DEFERRED (not passed) | first-paying-client gate |
| 12 | Assessment submit without an attachment succeeds without false success | BLOCKED | |
| 13 | Review/decision persists residual-risk + remediation evidence (an Approve that rests on a written answer without a file is recorded as answers-only, with uploads off or on: `approvalBasis: answers_only`, shown in the PDF) | BLOCKED | |
| 14 | Decision packet/export is generated and readable | BLOCKED | |
| 15 | Audit event -> outbox -> worker -> hash chain -> verify/export is evidenced | DEFERRED (not passed) | first-paying-client gate |
| 16 | Refresh/re-login proves durable state | BLOCKED | |
| 17 | Health/log evidence is collected without customer data or secrets | BLOCKED | |

### Staging integrity checks

- Email acceptance keeps `QUEUED`, `PROVIDER_ACCEPTED`, and `INBOX_RECEIVED`
  as distinct states.
- Exact-one-consumer proof is required for invitation delivery.
- Malware acceptance uses controlled clean/EICAR fixtures, never customer files. It is DEFERRED for the no-upload launch.
- Tenant/org/assessment identifiers in evidence must be synthetic or redacted.
- Audit acceptance includes tamper detection and stale-lease/crash-retry
  exactly-once behavior required by #74.

## Production promotion gate

Production promotion is permitted only after every required staging step is PASS
on the exact release SHA.

Before deployment record:

- protected main/release SHA re-read;
- staging deployed source SHA matches the accepted release SHA;
- production config/source drift result;
- exact production rollback baseline;
- approved production deployment path;
- health/readback commands and expected safe outputs;
- cleanup plan for controlled test data.

No direct-main write, ad-hoc deploy path, destructive migration, secret-value
logging, authority widening, or test weakening is permitted.

## Production bounded smoke/E2E

| # | Required observation | Result | Evidence/source |
|---|---|---|---|
| P1 | Production build/revision reports exact accepted source SHA | BLOCKED | |
| P2 | Health/readback PASS after deployment | BLOCKED | |
| P3 | Controlled org/vendor/assessment flow reaches a durable decision | BLOCKED | |
| P4 | Invitation delivery proves provider acceptance and inbox receipt | BLOCKED | |
| P5 | Uploads are off: `system/uploads` absent/not `enabled: true`; deployed rules contain `uploadsEnabled()` (read-only; no production test upload) | BLOCKED | |
| P6 | Clean/EICAR scanner behaviour | DEFERRED (not passed) | first-paying-client gate |
| P7 | Durable production audit behaviour | DEFERRED (not passed) | first-paying-client gate |
| P8 | Refresh/re-login proves durable state | BLOCKED | |
| P9 | No staging/prod cross-environment data/config leakage is observed | BLOCKED | |
| P10 | Controlled test data cleanup PASS | BLOCKED | |

## Final evidence and readiness

Final staging, production, cleanup, blockers, and go-live classification must be recorded in the
canonical JSON evidence artifact above. The JSON contract's `final_classification`, per-environment
`overall_result`, step results, blockers, and invariant fields are authoritative. Readiness
scorecard references may be attached as evidence sources, but must not create a second schema.

Rules:

- Never raise readiness points from roadmap text, screenshots, repository merges,
  CI alone, or another environment's evidence.
- Every non-missing runtime point needs exact SHA + matching environment evidence.
- A deployment success without health/readback and required runtime acceptance is
  not `PRODUCTION_LIVE_VERIFIED`.
- Any failure or blocker must identify the exact step, source, observed UTC and
  whether rollback/cleanup changed state.
- Evidence must not contain tokens, secret values, raw auth output, customer data,
  or unredacted principal identifiers beyond what the governing evidence packet
  explicitly permits.
