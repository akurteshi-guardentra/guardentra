# Guardentra production infrastructure as code (not applied)

Target only: `guardentra-prod` / `us-central1`. Issue #436 item B12.

**Nothing in this folder has been run against production.** Every resource below
already exists. It was built by owner-approved, hand-run scripts for the malware
scanner (#73, 19 to 24 December 2026). This root writes that state down so that:

- a change to production infrastructure can be reviewed as a code diff,
- drift between what was approved and what is live can be shown by one read-only plan,
- the scanner environment can be rebuilt from the repository.

## What is described here

| Area | Resources |
|---|---|
| APIs | Compute Engine, Cloud Tasks, Secret Manager, IAP, Network Management |
| Network | Cloud Router and NAT for the default subnet (VM updates only); firewall: allow tcp:3310 from the app's private range (priority 800), deny tcp:3310 from everyone else (900), ssh through IAP only |
| Scanner VM | `guardentra-prod-clamav-01`, no external address, reserved internal address, shielded VM, OS Login, startup script `clamav-startup.sh`, identity `clamav-vm` (logs and metrics only) |
| Scan queue | `evidence-malware-scan` (1 scan at a time, 1 per second, 10 attempts), task identity `evidence-scan-task` (no roles), queue-scoped enqueue right for the app |
| Secret | `EVIDENCE_SCANNER_SECRET`: the container and its two read grants. **The value is not in this code and not in Terraform state.** |

## What is deliberately not here

| Not managed | Where it lives instead |
|---|---|
| App Hosting backend, its runtime settings and environment | `apphosting.yaml`, `apphosting.prod.yaml` |
| Firestore and Storage security rules, indexes | `firestore.rules`, `storage.rules`, `firestore.indexes.json` (owner-approved publish) |
| Mail worker functions and their identity | `ops/72-prod-email` scripts and `docs/STAGING_EMAIL_DELIVERY.md` |
| Secret values, API keys, DNS, billing, project-level owner or editor grants | owner only |
| Whether the scan queue is paused or running, whether the VM is started or stopped | operating switches (scanner step A4, cost stop) |
| Audit database in production | not built yet (needs a spend approval; staging shape is in `../named-staging`) |
| Terraform state bucket | does not exist yet; creating one is an owner step |

The default network and subnet are Google-created; they are read, not managed.

## Values that must be confirmed by a read-only inventory before the first plan

These defaults come from the scanner run book and the app's production config, not
from a fresh read of production:

- `project_number` (default `191663365586`)
- `scanner_internal_ip` (default `10.128.0.2`, the `CLAMAV_HOST` in `apphosting.prod.yaml`)
- `scanner_client_ranges` (default `10.128.0.0/20`, the us-central1 default subnet)
- `scan_queue_max_concurrent` and `scan_queue_max_per_second` (default 1 and 1, scanner step A4-1)
- `scanner_machine_type` (default `e2-micro`)

```bash
gcloud projects describe guardentra-prod --format='value(projectNumber)'
gcloud compute addresses describe guardentra-prod-clamav-ip --region us-central1 --project guardentra-prod
gcloud compute firewall-rules list --project guardentra-prod
gcloud compute instances describe guardentra-prod-clamav-01 --zone us-central1-a --project guardentra-prod
gcloud tasks queues describe evidence-malware-scan --location us-central1 --project guardentra-prod
gcloud compute routers nats describe guardentra-prod-nat --router guardentra-prod-nat-router --region us-central1 --project guardentra-prod
```

Do not read secret payloads.

## Local validation (no credentials, no cloud access)

```bash
terraform fmt -check
terraform init -backend=false
terraform validate
terraform test
```

`terraform test` uses a mocked provider. It proves the guardrails (wrong project,
public scanner range, larger VM are refused; the VM stays private), not that this
code matches production.

## Hard stop before any plan with credentials

Do not run `terraform plan` against production until all of these are done, each
with the owner's specific approval:

1. the read-only inventory above is recorded and the variable defaults are corrected to match it;
2. the owner approves and verifies a dedicated production state bucket (state holds
   resource details, so the bucket needs its own access review);
3. a first `terraform plan` is run read-only and shows **only imports**:
   `0 to add, 0 to destroy`. Any planned change is a difference between this code
   and production and is fixed in the code first;
4. `terraform apply` of that import-only plan is a production change with its own
   owner approval, like any other.

`first-plan/imports.tf` adopts the existing resources. Copy it next to `main.tf`
for the first plan only: it sits in a subfolder because the mocked guardrail tests
cannot run with import blocks present. It was validated together with `main.tf`
when it was written (`terraform validate`), and is not covered by CI. Non-authoritative `*_iam_member`
resources are used on purpose: they add or track one grant and never remove a
grant that someone else made.

The scanner VM, the queue and the secret carry `prevent_destroy`. `clamav-startup.sh`
is byte for byte the script the VM was created with; reformatting it would show as
a metadata change.

## Rollback

This root has no effect until someone applies it. Removing the folder removes it.
The hand-run teardown script for the scanner remains `99-TEARDOWN.ps1` in the #73
run book.
