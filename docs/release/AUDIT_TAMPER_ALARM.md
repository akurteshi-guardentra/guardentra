# Audit record tamper alarm (#15, F4)

Status: built for **staging**, where the audit record (`AUDIT_SPINE_ENABLED`) is on. Production has no audit database yet, so nothing runs there until the owner approves one.

## What runs

`server/lib/audit/tamperCheck.ts`, started with the server.

| Item | Value |
|---|---|
| Cadence | every 60 minutes, and one minute after each server start (`AUDIT_TAMPER_CHECK_INTERVAL_MINUTES`, 5 to 1440) |
| Detection window | a change to an already checked entry is reported within one interval plus the run time (default: about one hour) |
| Algorithm | the same `verifyTenantChain` as the "Verify" button (`GET /api/audit/verify`), for every organization |
| Extra check | a checkpoint (last sequence number and hash per organization) kept in Firestore `audit_chain_checkpoints`, outside the audit database. Catches cut-off newest entries, an emptied record and a rewrite with recomputed hashes |
| Gave-up entries | counts `audit_outbox` rows and `audit_material_intents` documents in state `dead` |
| Switch | `AUDIT_TAMPER_CHECK_ENABLED=false` turns only this check off |
| One at a time | PostgreSQL advisory lock `15004015`: two instances never check at the same moment. With several instances the check can still run more than once per interval |

The check only reads the audit database. Its single write is the checkpoint document, which no browser can read or write (default deny in `firestore.rules`).

## The alarm

One JSON log line per finding, `event: "audit_tamper_check"`, `result: "finding"`:

| `kind` | Severity | Meaning |
|---|---|---|
| `chain_broken` | CRITICAL | an entry or link was changed or removed; `firstBreakSeq` is the first sequence number that fails |
| `chain_rewritten_or_truncated` | CRITICAL | the chain verifies but no longer holds the checkpointed link `checkpointSeq` |
| `dead_entries` | ERROR | recorded actions gave up before reaching the chain (`deadOutbox`, `deadJournal`) |
| `check_failed` | ERROR | the check could not read the database or one organization's chain |

Every run also writes one INFO line with `result: "clean"` or `"completed_with_findings"` and the counts.

**Redaction:** an alarm line holds the organization id, sequence numbers and counts. It never holds an entry's payload, a name, an address or a database error text. Next to it the server writes a plain `[audit-tamper-check]` error line with the database driver's message (as the audit worker already does), for whoever investigates; no secret is in it. **Retention:** Cloud Logging default for the project (30 days in `_Default`); copy the lines into the incident issue if they must be kept longer.

**Routing:** `ops/audit-tamper-alarm/alert-policy.json` is a Cloud Monitoring log-match policy for these lines (at most one notification per hour). Creating it and its email notification channel in a Google Cloud project is an owner step:

```
gcloud monitoring policies create --project=<project> --policy-from-file=ops/audit-tamper-alarm/alert-policy.json
```

Add the notification channel id to `notificationChannels` first. Until the policy exists, the lines are still written and can be found with the filter inside that file. **Owner of the alarm:** the operations lane; a CRITICAL finding goes to the owner the same day.

## When it fires

1. Do not edit, repair or delete anything in the audit database. The checkpoint does not move after a finding, so the last known good state stays recorded.
2. Open a private incident note (the repository is public: no organization ids or customer data in issues).
3. `chain_broken`: run `GET /api/audit/verify?tenantId=<id>` as a member of that organization to confirm, export the record (`/api/audit/export`) and compare the entry at `firstBreakSeq` with the last backup of the audit database.
4. `chain_rewritten_or_truncated`: compare the chain's newest sequence number with `checkpointSeq` in `audit_chain_checkpoints/<id>`. Lower means entries were cut off; equal or higher with another hash means a rewrite. Restore-and-compare against the last backup, and review who holds a database login other than the application's (the application login cannot update or delete audit rows; migrations 002 and 003).
5. `dead_entries`: read `last_error` on the dead rows / `lastError` on the dead journal documents. Fix the cause, then set them back to `pending` (journal documents: Admin SDK; outbox: the migration role). Nothing is lost while they are dead.
6. `check_failed`: check that the audit database is running and reachable. On staging it is sometimes stopped to save cost; then this line is expected.
7. After a planned restore or re-creation of the audit database, every organization with a checkpoint raises `chain_rewritten_or_truncated` until its checkpoint is reset. Resetting (deleting the documents in `audit_chain_checkpoints` with the Admin SDK) is an owner-approved step, recorded in the incident note; the next clean run writes new checkpoints. Never point a server at the same Firestore project and a different audit database.
8. Record what was found and done in the incident note. The owner decides about telling customers.

## Proof

- Tamper simulation on PostgreSQL 16: `npm run test:audit-material-pg` (`src/tests/auditTamperCheck.postgres.test.ts`): edited entry, removed link, cut-off tail, emptied record, full rewrite with recomputed hashes, gave-up entries, application login cannot edit, one instance at a time.
- Unit: `src/tests/auditTamperCheck.test.ts`.

## Limits

- Entries added and removed again between two runs are not seen.
- The timer lives in the server process; it relies on at least one instance staying up (`minInstances: 1`).
- Each run reads every organization's whole chain. Fine at today's size; switch to checking from the checkpoint onward when chains grow large.
- Someone who controls both the audit database and Firestore can defeat the checkpoint.
