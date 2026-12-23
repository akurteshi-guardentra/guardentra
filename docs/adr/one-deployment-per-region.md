# ADR: one deployment per data region

Status: **accepted** (23 Dec 2026; proposed 20 Dec 2026), issue #347. Accepted by
Claude under the owner's general delegation of routine choices (project chat,
19 Dec 2026 20:10Z; evidence:
https://github.com/akurteshi-guardentra/guardentra/issues/347#issuecomment-7974009266).
The owner was told on 22 Dec 2026 and can still object; an objection returns this
record to proposed. Code readiness only. Acceptance is not
approval to create a project, spend money, move data or tell any customer that
EU hosting exists, and it makes no residency statement. Provisioning a regional
deployment stays an owner decision (spend, IAM, DNS), and any customer-facing
residency wording stays subject to `docs/trust/DATA_HANDLING_AND_SERVICES.md`
(verified production configuration and counsel).

## Context

- The repository records where compute runs: staging App Hosting backend
  `us-east4` (`apphosting.staging.yaml`, owner readback 2026-10-10), production
  App Hosting backend `us-central1` as last recorded in
  `docs/agent-ops/PROJECT_STATE.md`, staging task queue `us-central1`. It does **not** record the location of the production or
  staging Firestore databases and file buckets. Those need an owner read-only
  readback before anything is said about where data is stored.
- `organizations.dataRegion` (`us`|`eu`) exists and is immutable in the rules once
  set, and `server/lib/regionRouter.ts` sketches per-request routing to a regional
  Firebase project. No server code imports that module: nothing is routed by
  region.
- Until this change, Settings let an administrator "pin" the organization to a
  region once. The card did say "Region-specific hosting is not available yet;
  this records your preference for when it is", but after pinning it showed
  "Current region: EU (locked)". The pin only wrote the field, moved no data and
  could not be undone.

## Decision

1. **One deployment serves one region.** A regional offering is a second, complete
   deployment: its own Firebase project (database and file bucket created in that
   region), its own backend, task queue, scanner and audit database, its own
   secrets and its own address. No request crosses from one deployment to another,
   and no backend holds credentials for more than one.
2. **The region is a label on the deployment, not a customer setting.** The server
   reads `DEPLOYMENT_DATA_REGION` (no default; refuses to start on a value other than
   `us`/`eu`) and, only when it is set, reports it as `deploymentRegionLabel` in
   `/api/health` for release checks. Nothing is published while it is unset,
   because today's data locations are not verified. It is never taken from a
   request.
3. **A customer would choose a region by choosing where they sign up.** There is
   no control that changes it afterwards.
4. **Settings does not offer a choice that does not exist.** The "Data region"
   card is read-only: it says no choice of region is offered, and tells an
   organization that has EU recorded that the record moved no data.
   (`us` is the default written at creation, so it proves no selection and gets no
   note.) It does not state where data is stored.
5. **Per-request routing (`regionRouter.ts`) is not built on.** It stays in the
   repository, marked as not wired. Now that this ADR is accepted, it, the
   client helper `src/lib/orgRegion.ts` (now used only by tests) and their tests
   can be removed in a separate change.

## Why not per-request routing inside one backend

- One backend would hold credentials for both regions, so one bug or one stolen
  credential reaches both. Separate deployments rule out cross-region access by
  construction, which is also easier to show to an auditor.
- Sign-in, the task queue, the scanner and the audit database are each tied to
  one project and location. Routing only the database and file storage would
  leave the rest in one place while claiming residency.
- An incident, a bad release or a rollback in one region cannot affect the other.

The cost is running two deployments (two rollouts, two sets of secrets, and a
second set of fixed infrastructure; an estimate, not costed) and no shared
sign-in between regions.

## What a regional (EU) deployment still needs (none of it done)

| Item | Note |
|---|---|
| Readback of today's locations | Owner read-only readback of the Firestore and bucket locations for production and staging, recorded here. |
| Firebase project with database and file bucket in an EU location | Location is fixed when the database and bucket are created. |
| Backend in an EU location | App Hosting location is chosen per backend; the EU locations on offer were not confirmed for this ADR. |
| Task queue, scanner, audit database in the EU | The existing infrastructure code pins US locations (for example `infra/envs/named-staging/variables.tf` validates `us-central1`), so it needs changes, not only new values. `infra/envs/eu-staging` is a historical root (Secret Manager only, default `europe-west3`, apply refused without a packet), not a deployment. Each has a cost. |
| Web app and new organizations | The web app has no deployment-region setting yet and `src/lib/orgBootstrap.ts` writes `dataRegion: 'us'`. Both must take the region from the server (one source of truth) before a second deployment exists, because the rules make the value permanent. |
| Sign-in | Firebase's public privacy page lists Firebase Authentication as processing data only in US data centers (as read on 20 Dec 2026; re-check at decision time). With it, account details would be processed in the US even for an EU deployment. Either state that exception or choose a different sign-in service. Open decision. |
| AI evidence review | Where model calls are served from must be established and stated. Open. |
| Email delivery | Staging sends through Gmail/Google Workspace; production delivery is not live. Processing location to be established. Open. |
| Billing provider | The Stripe integration exists in code; whether it is live in production is not verified in the repository; its processing location belongs in the same statement. Open. |
| Rules, indexes, secrets, DNS, release pipeline for the second deployment | Owner-gated steps, one packet. |
| Legal | Sub-processor list, transfer terms and the privacy notice must match the real set-up before regional hosting is offered (counsel). |
| Organizations that pinned a region | They stay where they are. Moving one would be a data migration; no tool or policy for it exists. |
| Rules | An organization without `dataRegion` can still have it set once by its admin through the API, and the create rule does not validate the value. Unchanged here; tighten in a rules change when regions become real. |

## Consequences of this change (the code that ships now)

- No change to where anything is stored or routed.
- The Settings screen no longer lets an administrator record a region preference.
- An organization that has EU recorded sees that the record moved no data, instead of "Current region: EU (locked)".
- `/api/health` is unchanged while the variable is unset (it is set in no
  configuration file in the repository; live console values were not read back).

## Rollback

Revert the merge commit. No data, rules or configuration change is involved.
