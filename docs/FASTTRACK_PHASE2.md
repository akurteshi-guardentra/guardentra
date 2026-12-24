# FastTrack + Phase 2 — source of truth

Product FastTrack (training guide) is the user journey. Phase 2 is the security/evidence spine that wraps every material state change. Diagram “100% alignment” means architectural compatibility, not “already shipped.”

**Naming:** This is product Phase 2 (audit spine). Unrelated: billing “Phase 2” in `docs/ACCOUNT_MIGRATION.md`.

## Layers

| Layer | Store | Responsibility |
|-------|--------|----------------|
| Product / FastTrack | Firestore | Vendors, triage, assessments, portal, decisions |
| Phase 2 security | PostgreSQL audit DB | Append-only events, SHA-256 chain, verify/export |

Connection: every material product transition emits a durable audit intent (`POST /api/audit/emit` → outbox → worker → events + hash chain).

Security boundary: client never chooses region, never computes hashes, never decides evidence ACL.

## Canonical stages

1. **Add vendor** → 2. **Triage** (Lite/Standard/Enhanced) → 3. **Build & send** → 4. **Vendor portal** → 5. **Review & decide** → 6. **Monitor + verify**

## Gap matrix (repo vs training)

| Stage | Product today | Phase 2 today |
|-------|---------------|---------------|
| S1 Add vendor | Mostly OK | Emit wired when spine enabled |
| S2 Triage | Persist + Lite/Standard/Enhanced cap (max 20/50/100, add-on topic questions not counted, #442) | `triage.completed` emit |
| S3 Build & send | Wizard + portal link; created/sent emits on create | Reminder schedule + sent-version lock still thin |
| S4 Portal | Q&A + evidence; no AI proposals/attestations | submit/evidence emit; attestations TBD |
| S5 Review | Exceptions + 4 decisions | decision.finalized emit TBD |
| S6 Monitor/verify | Thin nextReview / reports | verify + export APIs (UI TBD) |

## Event catalog

`vendor.created` · `vendor.imported` · `vendor.invite_queued` · `triage.completed` · `assessment.created` · `assessment.sent` · `answer.saved` · `evidence.uploaded` · `assessment.submitted` · `decision.finalized` · `audit.chain_verified`

Payloads are redacted (no secrets, tokens, full document bodies).

## Material event identity (`mat-uuid-v1`)

Firestore journal document ids stay `mat_` plus the full SHA-256 hex digest from `materialAuditEventId()`. Migrations `001`–`003` keep `event_id` as PostgreSQL `UUID` and are not rewritten. `emitAuditIntent()` is the only mapping boundary:

- A `mat_` id becomes an RFC 4122 UUID v5 of the entire source id, using namespace `68217ea0-def2-5886-9e2f-d6f33c2e117c` (`audit.guardentra.com` under the DNS UUID namespace). The full `mat_` id is stored as `sourceEventId` and, inside the hashed event payload, `auditIdentity`. The mapping is not a truncation.
- An existing UUID is lowercased to the form PostgreSQL returns and is stored without `auditIdentity`, so already persisted UUID hash history is not rewritten.
- The same source id always maps to the same SQL id. A lost acknowledgement retries that id; `audit_outbox` deduplicates it. A different tenant, event type, object, or source id on that SQL id is an identity conflict, not a silent duplicate.
- A pre-mapping UUID outbox envelope, with no `sourceEventId` or `eventIdMapping`, still retries as that same UUID. The stored envelope and any existing event/hash bytes stay as they were. Partial mapping metadata is a conflict.
- The worker checks the claimed row's tenant and source provenance before persistence. An inconsistent row is not acknowledged and does not add an event or chain link.
- Already queued Firestore journals keep their ids. No journal rename, replay, or live backfill is part of this mapping.
- `AUDIT_SPINE_ENABLED=false` still returns before a database pool is opened. The worker does not map ids again.

## Local audit DB

```bash
docker compose -f docker-compose.audit.yml up -d
npm run migrate:audit
# .env.local:
AUDIT_SPINE_ENABLED=true
AUDIT_DATABASE_URL=postgres://audit_app:audit_app@localhost:5433/guardentra_audit
AUDIT_DATABASE_URL_MIGRATOR=postgres://audit_migrator:audit_migrator@localhost:5433/guardentra_audit
AUDIT_WORKER_ENABLED=true
```

When `AUDIT_SPINE_ENABLED` is false (default), emit APIs no-op safely so App Hosting without Cloud SQL still boots.

## APIs

- `POST /api/audit/emit` — queue outbox row (auth)
- `GET /api/audit/verify?tenantId=` — recompute SHA-256 chain
- `GET /api/audit/export?tenantId=&format=json|csv` — export redacted trail

## Tamper test (manual / staging)

With audit spine enabled and at least one event in the chain:

1. As migrator role, `UPDATE audit_hash_chain SET hash = 'deadbeef' WHERE seq = 1;`
2. `GET /api/audit/verify?tenantId=<org>` must return a failure (`ok: false` / broken).
3. Restore from backup or re-seed; duplicate `event_id` emit must not double-link.

## P2B regional isolation

Preparatory work is in-repo; dual Firebase projects are still required before live residency routing.

| Piece | Status |
|-------|--------|
| `organizations.dataRegion` (`eu`\|`us`) | Set on org create (`us` default); immutable in Firestore rules |
| Settings data region | [`DataRegionCard`](../src/components/DataRegionCard.tsx) is read-only since 20 Dec 2026: it says no choice of region is offered (see [ADR](./adr/one-deployment-per-region.md)); the one-time pin was removed from the screen because it recorded a value without moving data |
| Deployment label | [`server/lib/deploymentRegion.ts`](../server/lib/deploymentRegion.ts): optional `DEPLOYMENT_DATA_REGION`, set by the operator. The per-request router (`regionRouter.ts`) and its tests were removed on 23 Dec 2026 under the accepted ADR |
| Live dual projects | Blocked until paid `guardentra-eu` / `guardentra-us` (or equivalent) exist |

Env: each regional deployment has its own Firebase project and configuration; `DEPLOYMENT_DATA_REGION` (`us`\|`eu`) labels it. No code reads per-region project variables.

## Retention & CMEK (Track B notes)

- **Retention:** interim **7 years** (`server/lib/audit/retention.ts`) until legal confirms.
- **CMEK evaluation:** prefer Cloud SQL CMEK + Secret Manager CMEK once EU staging Terraform applies Cloud SQL (`infra/modules/cloud-sql`). Document key ring + rotation cadence in the DoD evidence pack before prod spine enablement. No production CMEK toggle ships until that review.

## E2E gate checklist

Automated (local):

```bash
npm run test:e2e-gate
```

Covers Lite vs Enhanced depth, attestations/proposals, decision packet HTML, hash-chain tamper (pure), idempotent event id.

Staging (manual after automated green):

1. Add vendor → triage Lite → wizard shows ≤20 questions (more only when an add-on topic is picked) → send with due + reminders → portal evidence + attest + submit → exceptions review → decision → decision PDF → Settings verify chain.
2. Repeat Enhanced path; question count differs.
3. Tamper one hash with migrator role → verify fails.
4. Duplicate `event_id` → no double chain link.
5. Enable `AUDIT_SPINE_ENABLED` on staging only after gate; prod after staging sign-off.
