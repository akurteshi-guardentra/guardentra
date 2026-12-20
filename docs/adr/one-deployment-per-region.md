# ADR: one deployment per data region

Status: **proposed** (20 Dec 2026). Code readiness only. This is not approval to
create a project, spend money, move data or tell any customer that EU hosting
exists. Provisioning an EU deployment stays an owner decision (spend, IAM, DNS).

## Context

- Every current deployment (staging, production) stores data in the United States.
- `organizations.dataRegion` (`us`|`eu`) exists and is immutable in the rules, and
  `server/lib/regionRouter.ts` sketches per-request routing to a regional Firebase
  project. No server code imports that module: nothing is routed by region today.
- Until this change, Settings let an administrator "pin" the organization to EU
  once. That only wrote the field. It moved no data and could not be undone, so an
  organization could read "Current region: EU (locked)" while its data was in the
  US.

## Decision

1. **One deployment serves one region.** An EU offering is a second, complete
   deployment: its own Firebase project (Firestore database and file bucket created
   in an EU location), its own backend, task queue, scanner and audit database, its
   own secrets and its own address. No request ever crosses from one deployment to
   the other, and no backend holds credentials for both.
2. **The region is a fact about the deployment, not a customer setting.** The
   server reads `DEPLOYMENT_DATA_REGION` (`us` when unset, refuses to start on any
   other value than `us`/`eu`) and reports it as `dataRegion` in `/api/health`. The
   web app is built with `VITE_DATA_REGION` (same default).
3. **A customer chooses a region by choosing where they sign up.** New
   organizations get `dataRegion` = the deployment's region. There is no control
   that changes it afterwards.
4. **Settings states the truth.** The "Data region" card is read-only: it says
   where the workspace is stored. If an organization once pinned a different
   region, the card says that this was a recorded preference that moved no data.
5. **Per-request routing (`regionRouter.ts`) is not built on.** It stays in the
   repository, marked as not wired, until this ADR is accepted; then it and its
   tests can be removed in a separate change.

## Why not per-request routing inside one backend

- One backend would hold credentials for both regions, so one bug or one stolen
  credential reaches both. Separate deployments make cross-region access
  impossible by construction, which is also far easier to show to an auditor.
- Sign-in, the task queue, the scanner and the audit database are each tied to
  one project and location. Routing only Firestore and file storage would leave
  the rest in one place while claiming residency.
- An incident, a bad release or a rollback in one region cannot affect the other.

The cost is running two deployments (two rollouts, two sets of secrets, roughly
double the fixed infrastructure cost) and no shared sign-in between regions.

## What an EU deployment still needs (none of it done)

| Item | Note |
|---|---|
| Firebase project with Firestore and file bucket in an EU location | Location is fixed when the database and bucket are created. |
| Backend in an EU location | App Hosting location is chosen per backend; confirm the EU locations offered at provisioning time. |
| Task queue, scanner, audit database in the EU | Same scripts as the US ones with EU locations; each has a cost. |
| Sign-in | Firebase's privacy page states that Firebase Authentication processes data only in US data centers (read 20 Dec 2026). With it, account details (name, email address) are processed in the US even for an EU deployment. Either state that exception plainly (the card already does for `eu`) or choose a different sign-in service before promising full EU residency. Open decision. |
| AI evidence review | Which location the model calls are served from must be checked and stated before any EU claim. Open. |
| Email delivery | Sent through Google Workspace; processing location to be checked. Open. |
| Rules, indexes, secrets, DNS, release pipeline for the second deployment | Owner-gated steps, one packet. |
| Legal | EU sub-processor list, transfer terms and the privacy notice must match the real set-up before EU hosting is offered. |
| Existing organizations that pinned EU | They stay in the US deployment. Moving one is a data migration with the customer's agreement; no tool exists. |

## Consequences of this change (the code that ships now)

- No behaviour change for where data is stored: every deployment still reports `us`.
- Administrators can no longer record a region preference in Settings.
- Organizations that already pinned EU see an honest note instead of "EU (locked)".
- `/api/health` gains `dataRegion`.

## Rollback

Revert the commit. No data, rules or configuration change is involved.
