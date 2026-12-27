# Authoritative evidence malware scanner (P0)

## Flow

```text
portal upload (Storage portal/{assessmentId}/{file})
  → POST /api/portal/evidence-validate
      → metadata classify → scan_pending | quarantined | scan_failed
      → Admin write assessments/{id}.evidenceTrustByStoragePath
      → if scan_pending + enabled:
           await durable enqueue (Cloud Tasks) OR inline setImmediate
  → scanner worker (ClamAV)
      → clean | quarantined | scan_failed
      → Admin write trust record bound to Storage generation
  → reviewer download / approved decision require authoritative clean
```

Clients **cannot** write `evidenceTrustByStoragePath` (Firestore rules).  
Metadata validation **never** writes `clean`.

## Modules

| Path | Role |
|------|------|
| `src/lib/vendor/evidenceTrust.ts` | States, generation binding, `buildScannerTrustRecord` |
| `server/lib/malwareScanner/` | ClamAV engine + scan/write + Cloud Tasks adapter |
| `server/routes/scanner.ts` | `POST /api/internal/evidence-scan` (shared secret) + `POST /api/internal/evidence-scan-task` (OIDC) |
| `server/lib/evidenceAccess.ts` | Validate → await enqueue |

## Trigger / delivery mechanisms

1. **Post-validate enqueue** after `scan_pending` is persisted:
   - `EVIDENCE_SCANNER_DELIVERY=inline` (default): process-local `setImmediate` — **not durable** across process exit.
   - `EVIDENCE_SCANNER_DELIVERY=cloud_tasks`: **await** Cloud Tasks `createTask` **before** HTTP 200. Incomplete cloud_tasks config fails closed.
2. **HTTP** `POST /api/internal/evidence-scan` with `Authorization: Bearer $EVIDENCE_SCANNER_SECRET`
   (or `x-evidence-scanner-secret`) — manual/diagnostic / optional Eventarc proxy.
3. **HTTP** `POST /api/internal/evidence-scan-task` — Cloud Tasks worker. Google-signed **OIDC only**
   (audience + task service account). Does **not** accept the scanner shared secret.

### Cloud Tasks contract (staging LIVE VERIFIED; production NOT DEPLOYED)

| Variable | Purpose |
|----------|---------|
| `EVIDENCE_SCANNER_DELIVERY` | `inline` (default) \| `cloud_tasks` |
| `EVIDENCE_SCANNER_TASK_PROJECT` | GCP project for the queue |
| `EVIDENCE_SCANNER_TASK_LOCATION` | Queue region (e.g. `us-central1`) |
| `EVIDENCE_SCANNER_TASK_QUEUE` | Queue id |
| `EVIDENCE_SCANNER_TASK_TARGET_URL` | Absolute URL to `/api/internal/evidence-scan-task` |
| `EVIDENCE_SCANNER_TASK_AUDIENCE` | Exact OIDC audience |
| `EVIDENCE_SCANNER_TASK_SERVICE_ACCOUNT` | Exact task SA email for OIDC |

Task body fields **only**: `assessmentId`, `storagePath`, `generation`, optional `organizationId`.
**Never** includes `EVIDENCE_SCANNER_SECRET`, Firebase ID tokens, or other credentials.
Task id is a deterministic hash of `(assessmentId, storagePath, generation)`; `ALREADY_EXISTS` = success.

Eventarc remains optional and **not configured**. Cloud Tasks is the durability path for post-validate scans.

## Malware engine

- **Production:** ClamAV via `clamd` TCP INSTREAM (`CLAMAV_HOST`, `CLAMAV_PORT` default 3310).
- **Tests/local only:** `EVIDENCE_SCANNER_MODE=eicar_only` (EICAR detection). Hosted
  `APP_ENV` values `staging` / `prod` / `production` reject test-only modes and
  missing/invalid `CLAMAV_HOST`/`CLAMAV_PORT` at startup when the scanner is enabled.
  Do not silently downgrade a hosted scanner to eicar-only.

If the scanner is enabled in a hosted environment without ClamAV config, startup
fails closed. If ClamAV is configured but unreachable at scan time, the verdict
is **`scan_failed`** (fail closed). The app remains deployable with
`EVIDENCE_SCANNER_ENABLED=false` until scanner infrastructure is configured.

## Trust write path

`assessments/{assessmentId}.evidenceTrustByStoragePath[encodeTrustMapKey(storagePath)]`

Fields include `state`, `storagePath`, `generation`, `updatedAt`, `scanner.{engine,verdict,signature,scannedAt}`.

A different Storage generation supersedes the prior trust record and starts a new
lifecycle (`shouldReplaceTrustRecord`). The same generation is terminal-immutable:
only an identical `clean` | `quarantined` | `scan_failed` verdict may be replayed.

Scanner terminals require a matching `scan_pending` record for the live generation
(`canPersistScannerVerdict`). Premature Eventarc/finalize must not call the engine
or write `clean` / `quarantined` / `scan_failed`; later metadata validation may
still create `scan_pending` and the normal enqueue scan proceeds.

Approval of `approved` re-checks live Storage metadata and requires
`reviewerTrustMatchesObject` against the current object generation. A scanner
event whose `generation` does not match the live object is rejected as
`stale_generation` and does not write trust.

## Staging ClamAV infrastructure (operator-verified)

Operator-verified infrastructure evidence (Actions #4–#8A).
This is **not** independently GitHub-verified cloud state.

| Item | Value |
|------|-------|
| ClamAV VM | **PROVISIONED — OPERATOR VERIFIED 2026-09-11** |
| Project | `guardentra-staging` |
| VM | `guardentra-staging-clamav-01` |
| Region / zone | `us-central1` / `us-central1-a` |
| Static private IP | `10.128.0.2` |
| External IP | **NONE** |
| Network / subnet | `default` / `default` |
| CIDR | `10.128.0.0/20` |
| TCP port | `3310` |
| Cloud NAT | existing `guardentra-staging-nat` reused (`guardentra-staging-nat-router`) |
| Firewall | `allow-guardentra-staging-clamav` — source `10.128.0.0/20`, target tag `guardentra-clamav`, `tcp:3310` |
| clamav-daemon | active |
| clamav-freshclam | active |
| Clean-file scan (on VM) | PASS (Infected files: 0) |
| Direct VPC egress (repo + live) | `PRIVATE_RANGES_ONLY` on `default`/`default` |
| `CLAMAV_HOST` / `CLAMAV_PORT` | `10.128.0.2` / `3310` (RUNTIME) |

### Action #7B — exact-commit staging rollout (VPC + ClamAV host)

| Item | Value |
|------|-------|
| Source commit | `ebcf6cae16a03b1f66e889d3548054d8ca005739` (PR #52) |
| Rollout | `rollout-2026-09-12-001` (SUCCEEDED) |
| Build | `build-2026-09-12-001` (READY) |
| Cloud Run revision | `guardentra-staging-build-2026-09-12-001` (100% traffic at #7B) |

### Private connectivity (operator-verified)

| Item | Value |
|------|-------|
| Connectivity test | `guardentra-staging-clamav-3310` |
| Result | **REACHABLE** |
| Source | App Hosting revision → `10.128.0.2:3310` TCP |
| ClamAV VM | `guardentra-staging-clamav-01` |

### Action #8A — scanner secret (Secret Manager)

| Item | Value |
|------|-------|
| Secret ID | `EVIDENCE_SCANNER_SECRET` |
| Status | **CREATED** in `guardentra-staging` Secret Manager |
| Version | `1` enabled |
| Secret value | **NEVER LOGGED / NOT STORED IN REPO** (symbolic `secret:` reference only) |
| Runtime SA | `firebase-app-hosting-compute@guardentra-staging.iam.gserviceaccount.com` |
| IAM | `roles/secretmanager.secretAccessor` |
| Scope | `EVIDENCE_SCANNER_SECRET` only |

### Action #8D — secret-reference revision live

| Item | Value |
|------|-------|
| Project | `guardentra-staging` |
| Rollout | `rollout-2026-09-12-002` (SUCCEEDED) |
| Build | `build-2026-09-12-002` (READY) |
| Revision | `guardentra-staging-build-2026-09-12-002` (100% traffic) |
| Source SHA | `483204bb9291371d6faf36ffa70909f13d58291b` |
| Secret reference | **LIVE** (`EVIDENCE_SCANNER_SECRET` → Secret Manager) |
| Automatic scanner before #8F | **OFF** (`EVIDENCE_SCANNER_ENABLED` absent) |

### Action #8E — manual authenticated GuardEntra → ClamAV proof

| Item | Value |
|------|-------|
| Status | **PASS** |
| Health | HTTP 200 before / 200 after |
| No secret | HTTP **401** |
| Wrong secret | HTTP **401** |
| Stale generation | HTTP **409** `stale_generation` |
| Clean fixture | `state=clean`, `engine=clamav`, `verdict=clean`, replay **PASS** |
| EICAR fixture | `state=quarantined`, `engine=clamav`, `verdict=infected`, signature `Eicar-Test-Signature`, replay **PASS** |
| Fixture assessment | `scanner-e2e-1789239115031` |
| Cleanup | temporary Storage objects deleted; temporary Firestore assessment deleted; temporary script removed |
| Secret value | **NEVER LOGGED / NOT COMMITTED** |

### Action #8F-A — enable staging flag in config

| Item | Value |
|------|-------|
| `EVIDENCE_SCANNER_ENABLED` | **ENABLED IN STAGING CONFIG** (`value: "true"`, RUNTIME) |
| Commit | `5c3887097845d020c2d47dd1fa3a069739568cdc` |

### Action #8F-C — staging rollout (scanner flag LIVE)

| Item | Value |
|------|-------|
| Rollout | `rollout-2026-09-13-001` (SUCCEEDED) |
| Build | `build-2026-09-13-001` (READY) |
| Revision | `guardentra-staging-build-2026-09-13-001` (100% traffic) |
| Source SHA | `5c3887097845d020c2d47dd1fa3a069739568cdc` |
| `EVIDENCE_SCANNER_ENABLED` | **`true` LIVE** |
| Delivery at this revision | **inline** `setImmediate` (happy path only; not durable) |

### Action #8G — staging portal automatic scan E2E

| Item | Value |
|------|-------|
| Status | **PASS** |
| Revision | `guardentra-staging-build-2026-09-13-001` |
| Source | `5c3887097845d020c2d47dd1fa3a069739568cdc` |
| Portal session | **PASS** |
| Firebase client Storage upload | **PASS** |
| Clean | `scan_pending` → `clean` / `clamav` / `clean` |
| EICAR | `scan_pending` → `quarantined` / `clamav` / `infected` (`Eicar-Test-Signature`) |
| Direct `/api/internal/evidence-scan` calls | **ZERO** |
| Harness `EVIDENCE_SCANNER_SECRET` access | **ZERO** |
| Generation binding | **PASS** |
| Validate replay | **PASS** |
| Cleanup | **PASS** |
| Durability | **NOT YET PROVEN** (inline enqueue) |

### Action #8H-A — durable Cloud Tasks delivery (historical repo-only stage)

| Item | Value |
|------|-------|
| Historical status | **REPO IMPLEMENTATION STAGE** — superseded by later staging provisioning/deploy/live proof |
| Code | Cloud Tasks adapter + OIDC worker route + await-before-200 enqueue |
| At #8H-A | Cloud Tasks API / queue / IAM were **NOT YET PROVISIONED** |
| At #8H-A | Staging `cloud_tasks` deploy was **NOT YET DONE** |
| Eventarc | **NOT CONFIGURED** (still optional) |
| Production | **UNCHANGED** |

This section records the historical #8H-A point in time. It is **not current staging state**.

### Actions #8H-C / #8H-D / #8H-E — durable staging delivery LIVE VERIFIED

Later operator-verified transitions superseded the #8H-A staging gaps:

| Item | Current verified staging state |
|------|------|
| Project | `guardentra-staging` |
| Delivery | **`cloud_tasks` LIVE VERIFIED** |
| Queue | `evidence-malware-scan` / `us-central1` / **RUNNING** |
| Task OIDC SA | `evidence-scan-task@guardentra-staging.iam.gserviceaccount.com` |
| Live revision | `guardentra-staging-build-2026-09-14-001` |
| Deployed scanner source | `39fde456312586b1fff36a9cd68c13656ca6fa39` |
| Durability proof | **PASS** — queue pause → portal validate → `scan_pending` + Cloud Task exists → queue resume → terminal verdict |
| Clean | **PASS** — `clean` / ClamAV / clean |
| EICAR | **PASS** — `quarantined` / ClamAV / infected / `Eicar-Test-Signature` |
| Generation binding | **PASS** |
| Deterministic task identity / idempotency | **PASS** |
| Eventarc | **NOT CONFIGURED** (optional) |
| Production | **NOT DEPLOYED** |

Evidence ledger: `docs/agent-ops/PROJECT_STATE.md` and the 2026-09-15 transition in
`docs/agent-ops/PROJECT_TRANSITIONS.md`. Those ledgers are navigation/evidence
records; production still requires a separate owner-authorized live workstream.

### Current incomplete controls

| Control | Status |
|---------|--------|
| Staging automatic scanner | **LIVE VERIFIED** |
| Durable Cloud Tasks delivery | **LIVE VERIFIED** |
| Eventarc | **NOT CONFIGURED** (optional; not required for the proven Cloud Tasks path) |
| Production scanner | **INFRA BUILT, CONFIG IN REPO, NOT ROLLED OUT** |

### Production

Owner-authorized workstream #73. State on 2026-12-19:

| Item | Value / status |
|------|----------------|
| ClamAV VM | `guardentra-prod-clamav-01`, us-central1-a, internal IP `10.128.0.2`, no external IP; clamd on tcp:3310 via a `clamav-daemon.socket` drop-in |
| Firewall | allow tcp:3310 (p800) only from the us-central1 `default` subnet (10.128.0.0/20, shared by the VM and the app's Direct VPC egress); deny tcp:3310 (p900) from the rest of the VPC. clamd has no authentication, so any VM placed in that subnet could reach it: residual risk, a dedicated subnet is a later option |
| Cloud Tasks | queue `evidence-malware-scan` (us-central1), created **PAUSED** |
| Task SA | `evidence-scan-task@guardentra-prod.iam.gserviceaccount.com`, no project roles |
| Secret | `EVIDENCE_SCANNER_SECRET` (Secret Manager reference only) |
| Read-only verify | ops `04-VERIFY` passed: clean file passes, EICAR caught, 25 MB scan 19.2 s (the verify script's own bar is 20 s; the app waits up to 60 s for the scanner, `server/lib/malwareScanner/engine.ts`) |
| App config | `apphosting.prod.yaml` / `apphosting.production.yaml`: Direct VPC egress + scanner variables; static gate `config_ready` |
| Rollout | **NOT DONE.** Owner-gated (scanner A4, with the uploads decision): roll out, read back revision/env/vpcAccess, run a connectivity test from the app subnet to `10.128.0.2:3310`, then resume the queue |

Before the A4 rollout, read back:

- the runtime SA's grants from ops `03` (enqueuer on the queue, actAs on the task SA,
  accessor on the secret), and that the secret value is at least 16 characters
  (otherwise the startup assertion fails and the revision crash-loops);
- free IPs in the us-central1 `default` subnet for Direct VPC egress;
- queue dispatch limits. The queue was created with 5 concurrent dispatches, but a
  25 MB scan took 19.2 s on the e2-micro, so lower `maxConcurrentDispatches` to 1-2
  (or size the VM up with a spend OK) before resuming;
- on the VM: `ss -ltnp 'sport = :3310'` shows one listener and clamd answers `PING`.

`config_ready` is not live proof. Record LIVE VERIFIED only after the A4 rollout,
readback and a hosted clean/EICAR run.

Rollback: pause the queue (uploads stay `scan_pending`, fail-closed), or roll
traffic back to the previous prod build.

A4 run order (prepared 20 Dec 2026, updated 23 Dec 2026, **not run**; scripts in the project's ops
folder `ops/73-prod-scanner/2026-12-27/`, run sheet `RUN-A4.md`). Release order agreed on 23 Dec:
the release without this configuration first (it carries the written-answers Approve rule, PR #425),
then this configuration alone as its own production release, then the steps below:

1. `A4-0-READBACK.ps1` (read-only): the readbacks above, the live revision and the uploads switch.
2. `A4-1-QUEUE-LIMITS.ps1`: one scan at a time; the queue stays paused.
3. The production release that carries this configuration. The release pre-check
   `ops/prod-release-acceptance/01-readonly-prechecks.ps1` must be run with `-ScannerRollout`
   for that release; without the flag, check E7 fails any release that would switch the scanner on.
   Since Release 4 the production files also carry the automatic email switches, so that run needs
   `-AutomaticEmailRollout` as well (E7 passes only with both flags; once the production files also
   carry AI file reading, #437, `-AiFileReadingRollout` is needed too).
4. `A4-2-CONNECTIVITY-AND-RESUME.ps1`: connectivity test from the live revision to the VM on
   tcp:3310; resumes the queue only if the result is REACHABLE.
5. `A4-3-UPLOADS-SWITCH.ps1 -On`: sets `system/uploads`; refused unless the VM, queue, live
   scanner configuration and connectivity test all pass, and a live probe over IAP ssh shows that
   clamd answers on tcp:3310 now (a clean sample passes, the EICAR string is detected). A started
   service is not enough: the staging scanner reported "started" about 20 s before its signatures
   were loaded (23 Dec 2026 rehearsal). Then one clean and one EICAR test upload.
6. `A4-9-ROLLBACK.ps1`: uploads off and, optionally, pause the queue.

Owner decisions: 20 Dec 2026, uploads may go on with the scanner alone
(`docs/release/NO_UPLOAD_LAUNCH.md`); 22 Dec 2026, Approve may rest on written answers with
uploads on (PR #425, must be in production before step 5); 23 Dec 2026, connect the scanner
before January (#73). Each production release still needs the owner's typed line for its exact
commit, and step 5 the owner's "uploads on".

Staging rehearsals with real uploads (journey input `uploads_rehearsal=true`): vendor and reviewer
side passed on 21 Dec 2026 (runs 50848840836, 50901688894) and with the written-answers rule on
23 Dec 2026 (run 51302745967). The staging VM is larger than the production e2-micro, so these runs
say nothing about production scan times. Before A4, check the ClamAV engine version on the
production VM (`04-VERIFY` prints it); the staging VM reported 1.4.6 as outdated. The secret was created by ops `03` from 32 random bytes (44 characters
as text), which satisfies the 16-character minimum; its value is never read back.

## Staging secrets / IAM

| Item | Purpose / status |
|------|------------------|
| `EVIDENCE_SCANNER_ENABLED=true` | **LIVE** on staging revision `…-2026-09-13-001` |
| `EVIDENCE_SCANNER_SECRET` | Secret Manager secret **created**; App Hosting YAML uses symbolic `secret:` reference only |
| `CLAMAV_HOST` / `CLAMAV_PORT` | Bound to `10.128.0.2:3310` |
| App Hosting runtime SA | Secret Accessor on this secret; Storage/Firestore for trust writes |
| Cloud Tasks queue / task SA | **LIVE VERIFIED in staging** — queue `evidence-malware-scan`; OIDC SA `evidence-scan-task@guardentra-staging.iam.gserviceaccount.com` |
| Eventarc (optional) | Object finalize → scan endpoint — **not configured** |

## Local verify

```bash
# Unit tests (mocked engine)
npm run test:vitest -- src/tests/malwareScanner.test.ts src/tests/evidenceTrust.test.ts

# Optional live ClamAV
EVIDENCE_SCANNER_ENABLED=true CLAMAV_HOST=127.0.0.1 EVIDENCE_SCANNER_SECRET=dev-secret-at-least-16 npm run dev
```
