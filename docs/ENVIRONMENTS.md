# Guardentra environments (local-first)

> **As-built 2026-10-31:** the branch mapping and email provider described below are the
> original plan. For what is actually wired today (staging builds from
> `release/rc-2026-10-08`; prod and legacy track `main` with automatic rollouts off;
> staging email via the Trigger Email extension on Gmail SMTP; SendGrid deferred), see
> [`docs/CURRENT_ARCHITECTURE.md`](./CURRENT_ARCHITECTURE.md).

Do **not** share one Firebase project across demo, staging, and production. Firestore, Auth, and Storage are project-scoped.

## Stages

| Stage | App | Firebase project | When |
|-------|-----|------------------|------|
| **local / demo** | `npm run dev` (PORT `8080`) | `guardentra-7f582` (demo only) | Daily development |
| **dev** | Local or App Hosting `dev` | `guardentra-dev` (create when ready) | Shared sandbox |
| **staging** | App Hosting, builds `release/rc-2026-10-08` (auto rollout on) | `guardentra-staging` | QA / demos |
| **prod** | App Hosting `main` → guardentra.com (auto rollout **off**; owner-started rollouts only) | `guardentra-prod` | Paying customers |
| **legacy** | App Hosting `main` (auto rollout **off**); serves no public domain | `guardentra-7f582` | Legacy only |

Branch mapping today: `release/rc-2026-10-08` → staging (an RC merge deploys staging); `main` → production and legacy, but only through a manual rollout. The original `dev` → sandbox, `test` → staging plan is not wired. Branch name is never deployment truth; read the live rollout (#126).

## Firebase CLI aliases

[`.firebaserc`](../.firebaserc) defines aliases. The `guardentra-staging` and `guardentra-prod` projects exist; `guardentra-dev` has not been created.

```bash
# After creating projects in Firebase Console:
firebase use demo      # current default
firebase use dev
firebase use staging
firebase use prod
```

Replace placeholder IDs in `.firebaserc` once projects exist (`guardentra-dev`, `guardentra-staging`, `guardentra-prod`).

## Client config

**Hard rule:** every deployed client Firebase configuration must be coherent and belong to exactly one Firebase project. Staging/production Vite builds must **not** fall back field-by-field to demo JSON.

| Environment | Firebase project | Client config source |
|-------------|------------------|----------------------|
| **local / demo** | `guardentra-7f582` | `VITE_FIREBASE_API_KEY` + committed [`firebase-applet-config.json`](../firebase-applet-config.json) identifiers (dev only) |
| **staging** | `guardentra-staging` | Complete `VITE_FIREBASE_*` from `apphosting.staging.yaml` (+ API key secret) |
| **production** | `guardentra-prod` | Complete `VITE_FIREBASE_*` from `apphosting.prod.yaml` / `apphosting.production.yaml` (+ API key secret) |

- Committed demo config: [`firebase-applet-config.json`](../firebase-applet-config.json) — **demo project identifiers only**. The Web **`apiKey` is not committed** (empty in git).
- Resolver: [`src/lib/firebaseClientConfig.ts`](../src/lib/firebaseClientConfig.ts) (used by [`src/firebase.ts`](../src/firebase.ts) and portal auth).
  - **Production Vite builds:** require the full set — `VITE_FIREBASE_API_KEY`, `PROJECT_ID`, `AUTH_DOMAIN`, `STORAGE_BUCKET`, `MESSAGING_SENDER_ID`, `APP_ID`. Fail closed when any are missing. No demo merge. Rejects resolving to `guardentra-7f582` in production builds.
  - **Local/dev:** demo identifiers remain available when no project identifiers are set. Partial env overrides are rejected (would mix environments).
- **App Hosting:** [`apphosting.yaml`](../apphosting.yaml) holds safe common defaults only (including the API key secret name). Environment-specific identifier files are mandatory:
  - `apphosting.staging.yaml` — backend Environment name must be `staging`
  - `apphosting.prod.yaml` — current live backend Environment name is `prod`
  - `apphosting.production.yaml` — preferred if Environment is renamed to `production`
- Staging and production Firebase identifiers must **never** cross environments.
- Get keys from Firebase Console → Project settings → Your apps. Restrict in Google Cloud (HTTP referrers + API allowlist). See **[`docs/SECRETS.md`](./SECRETS.md)**.
- Never commit prod service-account JSON, live Web API keys, or server API secrets.

## Server / Cloud Run

- Always bind `process.env.PORT || 8080` on `0.0.0.0`.
- Per-env secrets: `GEMINI_API_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`.
- Staging Stripe = test mode; prod Stripe = live mode.

## Automatic assessment reminders (#365)

`server/lib/reminders/worker.ts` runs inside the app server and queues reminder
emails into the same `mail` collection as invitations. It is **off unless**
`ASSESSMENT_REMINDER_WORKER_ENABLED=true` (optional `ASSESSMENT_REMINDER_POLL_MS`,
default 5 minutes, minimum 1 minute). It also needs `PUBLIC_APP_URL`: without the
public address there is no questionnaire link, and nothing is queued.

- Per assessment schedule (chosen in the send step): 3 days before, on the due
  date, then 3, 7 and 14 days overdue. Each is queued once (deterministic queue id).
  The recipient is the vendor's current primary contact; a removed contact or a
  deleted vendor means no email.
  The email carries the vendor's private link (#360), read from the server-only
  link record at send time. If the contact address was changed after the link was
  issued, nothing is sent until an administrator re-addresses the link; an
  assessment with no vendor record gets no automatic email. A held-back email is
  noted once: one log line (`vendor email held (<reason>)`, no address) and the
  reason in `vendorMailHeld` on the assessment, cleared when the next email goes out.
  Before and due-day reminders have a one-day window; an overdue step stays due
  until the next one starts, and nothing is sent from 21 days after the due date.
- Reminders stop when the vendor submits, the portal closes or the schedule is "none".
- The timer only runs while the server instance has CPU, so on App Hosting a tick
  can be late on a quiet day. The catch-up window above covers that; the worker is
  not a precise scheduler.
- Queued is not delivered: delivery depends on the mail consumer of that environment.
- Switching it on is an `apphosting.<env>.yaml` change (release lane), staging first.
  Production needs the owner's approval because it starts sending email to vendors.

## AI review reads uploaded files (#437)

Off unless `AI_REVIEW_FILES_ENABLED=true`, and then only while `system/uploads` is on and an
administrator of the workspace turned file reading on in Settings (off by default).
Set for staging (`apphosting.staging.yaml`) and in the two production files, where it
reaches the live app only with an owner-approved release. Production also sets
`AI_REVIEW_FILES_NOTICE_FROM` (a UTC time): files the scanner checked before that moment are
never read, because they were uploaded before vendors saw the AI notice; the release pre-check
requires the two together (see [AI evidence review](AI_EVIDENCE_REVIEW.md)). Optional `AI_FILE_REVIEWS_PER_DAY`
(default 25 per organization and UTC day).

## Outside checks between reviews (#472)

`server/lib/vendorSignals/` runs inside the app server. For each vendor it looks
at what anyone can see from the internet (website certificate, HSTS,
`security.txt`, SPF, DMARC, a public breach catalogue), about once a day, and
keeps the result apart from the vendor's rating. Decisions and limits:
[ADR](adr/vendor-outside-checks.md).
It is **off unless** `VENDOR_SIGNALS_ENABLED=true` (optional
`VENDOR_SIGNALS_POLL_MS`, default 5 minutes). It is set for **staging only**
(`apphosting.staging.yaml`), together with `VENDOR_SIGNALS_DAILY=website_set`:
the daily job then looks only at vendors whose website an administrator set, so
old test vendors' contact addresses cause no requests to other companies' sites.
"Check now" works for any vendor. Leave that variable out where all vendors
should be checked daily. Production is not set and needs the owner's approval,
because the server then connects to vendor websites, public DNS and haveibeenpwned.com.
The local demo and the local browser tests never look anything up: every check
there ends as "could not be checked".

## Weekly summary email (#436 B9)

`server/lib/reminders/weeklySummary.ts` runs inside the app server next to the
workers above. On Monday from 13:00 UTC (`WEEKLY_SUMMARY_HOUR_UTC`) it queues one
plain-text email per workspace to the customer's admins (up to 5, verified
sign-in address only): answers waiting for a decision, questionnaires overdue
or due in the next 7 days, vendor reviews due, and counts for the last 7 days.
It is **off unless** `WEEKLY_SUMMARY_ENABLED=true` (optional
`WEEKLY_SUMMARY_POLL_MS`, default 15 minutes). It also needs `PUBLIC_APP_URL`.
It is switched on for **staging only** (`apphosting.staging.yaml`); production is not set
and needs the owner's approval, because it is a new recurring customer email.

- `WEEKLY_SUMMARY_ONLY_DOMAIN` limits it to sign-in addresses at exactly that domain
  (staging: `guardentra.com`). Unset means no limit; an invalid value means nobody.
- Nothing is sent to a workspace with nothing open and no activity in the last 7 days.
- An administrator can turn it off for the workspace in Settings (the card shows
  only where the switch above is on). The choice and the "sent for this week"
  marker live in `organizations/{orgId}/serverSettings/notifications`, which no
  browser can read or write; a change is recorded in the audit journal. A change made
  after Monday's summaries went out takes effect the following Monday.
- A summary missed because the server was not running is caught up for 36 hours
  after Monday's hour, then that week is skipped.
- A questionnaire that was never sent is not listed, also when its due date has passed
  (the dashboard counts it as overdue): the email's overdue section is about vendors.
- The email carries vendor names, question set names, dates and counts only.
- Rollback: unset the switch (queued documents stay, nothing new is queued).

## Vendor review reminder (#431)

`server/lib/reminders/reviewDue.ts` runs inside the app server next to the two
workers above. When a vendor's `nextReviewAt` arrives it queues one "Vendor
review due" email to the customer's admins (up to 5, verified sign-in address
only) with a link to the vendor list filtered to the vendors that are due.
It is **off unless** `VENDOR_REVIEW_REMINDER_ENABLED=true` (optional
`VENDOR_REVIEW_REMINDER_POLL_MS`, default 15 minutes). It also needs `PUBLIC_APP_URL`.
It is switched on for **staging only** (`apphosting.staging.yaml`); production is not set
and needs the owner's approval, because it is a new kind of customer email.

- One email per admin per workspace per UTC day, listing every vendor that came
  due. A vendor that comes due after that day's email waits for the next day's.
- Only review dates that arrived in the last 7 days are announced, so switching
  it on does not mail about old dates. Older ones show "Review due" in the app only.
- No email for a vendor that is archived or terminated, or that has an
  assessment under way.
- The marker `reviewReminderFor` on the vendor holds the review date that was
  announced; a new review date is announced again. The emails and the markers
  of one workspace are written in one atomic batch.
- The scan reads every vendor whose review date arrived in the window, newest
  first, up to 100 pages of 200 or 60 seconds per pass; hitting either limit is
  logged.
- `nextReviewAt` and `reviewReminderFor` can be written from a browser by a
  member of the vendor's own workspace (the vendor rules do not fix them). A
  member can so hold back the email for a vendor, or cause one email a day to
  their own admins. Nothing crosses a workspace.
- Not retried by email: a vendor whose assessment was under way when its date
  arrived, a workspace with no verified admin at that moment, and vendors beyond
  100 per workspace per day that leave the 7-day window. All of them still show
  "Review due" in the app.
- The app shows "Review due", the "Review due" quick view and the
  overview item without this switch; the switch only controls the email.
- Switching it on is an `apphosting.<env>.yaml` change (release lane), staging
  first. Production needs the owner's approval: it is a new kind of email to customers.

## Assessment status emails (#372)

`server/lib/reminders/statusMail.ts` runs inside the app server next to the
reminder worker and queues two kinds of email into the same `mail` collection.
It is **off unless** `ASSESSMENT_STATUS_MAIL_ENABLED=true` (optional
`ASSESSMENT_STATUS_MAIL_POLL_MS`). It also needs `PUBLIC_APP_URL`.

- **Answers are in** (to the customer): when a vendor submits, up to 5 admins of
  the organization get one email each with a link to the assessments list. The
  address comes from the sign-in account and must be verified; an organization
  with no verified admin gets no email.
- **Review outcome** (to the vendor): after a decision is recorded, the vendor's
  current primary contact gets one email. "More detail needed" carries the
  questionnaire link and is sent only while the questionnaire is open. It follows
  the same private-link rule as reminders. Every other
  outcome gets a neutral "review complete" email that does not state the outcome,
  the notes or the risk rating; the customer tells the vendor those themselves.
- Each event is queued once (deterministic queue id per submission / decision).
  Only events from the last 2 days are picked up, so switching it on does not
  email about old assessments, and a server that was down for longer skips them.
  Each pass checks at most 1,000 events per kind in that window (a warning is logged
  at the cap).
- Same limits as reminders: the timer runs only while the instance has CPU, and
  queued is not delivered.
- Switching it on is an `apphosting.<env>.yaml` change (release lane), staging
  first. Production needs the owner's approval because it starts sending email.

**Production (Release 4):** the owner approved switching both on in production on
21 Dec 2026. `apphosting.prod.yaml` and `apphosting.production.yaml` carry both
switches from that release. Before the rollout, run the read-only count
`ops/prod-release-acceptance/06-readonly-first-pass-email.ps1` and show the result in the
release approval: it lists how many reminders, "answers are in" and decision emails the
first pass would queue, and the delivery state of the newest `mail` queue documents (the
automatic emails use the same queue and consumer as invitations, which production has
delivered since 19 Dec 2026). The status emails only look back 2 days, so repeat the count
right before the rollout. Rollback: set both to `"false"` and roll out again.

**Staging:** while the staging switches are on, repeat the recipient check before a
promotion that changes who is mailed (new test organizations or vendor contacts): every
staging vendor contact and administrator address must be synthetic or the owner's.

## Phase 2 audit spine (optional Postgres)

Default **off** so App Hosting boots without Cloud SQL. Local:

```bash
docker compose -f docker-compose.audit.yml up -d
# .env.local — see .env.example
AUDIT_SPINE_ENABLED=true
AUDIT_DATABASE_URL=postgres://audit_app:audit_app@localhost:5433/guardentra_audit
AUDIT_DATABASE_URL_MIGRATOR=postgres://audit_migrator:audit_migrator@localhost:5433/guardentra_audit
npm run migrate:audit
```

Details: [`docs/FASTTRACK_PHASE2.md`](./FASTTRACK_PHASE2.md). Prod later attaches Cloud SQL and sets the same env vars as App Hosting secrets.

Week 0 runbook + Terraform: [`docs/PHASE2_WEEK0_START_HERE.md`](./PHASE2_WEEK0_START_HERE.md), [`infra/`](../infra/).

## Dual Firebase residency (Phase 2 Week 1 — not live yet)

> Accepted direction since 23 Dec 2026: [one deployment per region](./adr/one-deployment-per-region.md). The per-request routing prep code was removed on 23 Dec 2026.

`organizations.dataRegion` (`eu`|`us`) exists as a recorded field only; nothing is routed by it. Optional server variable `DEPLOYMENT_DATA_REGION` (`us`|`eu`; anything else stops start-up; not set anywhere today) labels a deployment and, when set, is reported as `deploymentRegionLabel` in `/api/health`. Live isolation still needs two Firebase projects, e.g.:

| Region | Suggested project | Deployment label |
|--------|-------------------|------------------|
| US | `guardentra-us` (or staging/prod aliases) | `DEPLOYMENT_DATA_REGION=us` |
| EU | `guardentra-eu` | `DEPLOYMENT_DATA_REGION=eu` |

Each would be its own complete deployment with its own configuration. No code reads per-region project variables, and no regional deployment exists today.

## Deploying the app (Firebase App Hosting)

[`apphosting.yaml`](../apphosting.yaml) is the deploy config. App Hosting runs
`npm run build` then `npm start`, which this repo already satisfies — verified locally:
health, the SPA index, and the `/portal/{id}` deep-link fallback all serve from
`dist/server.cjs`, and `APP_ENV=production` makes `/api/*` correctly return 401 without
a token.

**One backend per environment**, each pointed at its own Firebase project and branch
(today: `release/rc-2026-10-08` → staging, via the CI-promoted `deploy/staging` branch per `docs/release/STAGING_PROMOTION.md`; `main` → prod and legacy with automatic rollouts off):

```bash
firebase apphosting:backends:create --project guardentra-7f582
```

Then set the secrets that backend needs. These live in Google Secret Manager, never git:

```bash
firebase apphosting:secrets:set VITE_FIREBASE_API_KEY --project guardentra-7f582
firebase apphosting:secrets:set GEMINI_API_KEY        --project guardentra-7f582
firebase apphosting:secrets:set STRIPE_SECRET_KEY     --project guardentra-7f582
firebase apphosting:secrets:set STRIPE_WEBHOOK_SECRET --project guardentra-7f582
```

After that, pushing to the connected branch builds and deploys automatically **only where automatic rollouts are on** (staging today). Prod and legacy need a manual rollout.

### Verifying a live App Hosting rollout

Firebase CLI rollout commands need a fresh login. If you see
`Authentication Error: … firebase login --reauth`, restore CLI first:

```bash
npm run firebase:reauth
# or: npx firebase-tools login --reauth
npx firebase-tools projects:list
npx firebase-tools apphosting:rollouts:list --backend guardentra --project guardentra-7f582
```

**Do not wait on CLI to know if guardentra.com updated.** After every `main` push, run
the CDN string probe (no Firebase auth required):

```bash
npm run verify:live
# optional: node scripts/verify-live-deploy.mjs --base https://guardentra.com
```

What it checks:

1. Homepage HTML → hashed `/assets/index-*.js`
2. Entry → `AppAuthenticated-*.js` graph includes `PageShell`, `VendorsDirectory`, `Assessments`, `AddVendorDialog` chunks
3. Eager spine copy in `AppAuthenticated`: `Step 1 of 6 · Add vendor`, `Step 5 of 6 · Review & decide`, `Risk triage`, `Opening review`
4. Lazy `VendorPortal` graph contains P0-1 markers (`submittedSnapshot`, `correctionReopenedAt`, `portalOpen:!1`)

Exit `0` = live bundle looks current. Exit `1` = stale or incomplete vs markers — then open
Firebase Console → App Hosting → backend `guardentra` and compare rollout commit to
`origin/main`.

Human backup: hard-refresh `/vendors` and confirm the **Step 1 of 6 · Add vendor** eyebrow (builds before UI slice 1 show **FastTrack · Add vendor**; use the script from the same commit as the build you verify).

### Two prerequisites that fail silently if missed

1. **Grant the backend's service account `roles/iam.serviceAccountTokenCreator`.**
   `server/routes/portal.ts` calls `createCustomToken()` to mint vendor-portal
   sessions, which requires signing a JWT. Without this role every portal link
   returns "Portal link invalid" — the app looks fine until a vendor opens one.

2. **Deploy the app *before* the rules.** `firestore.rules`/`storage.rules` now require
   the `portalAssessmentId` claim that only a build containing `9519bd3` mints. A
   scoped token still satisfies the *old* rules, so app-first is safe; rules-first
   breaks every in-flight vendor portal link at once. Once the app is live:

   ```bash
   firebase deploy --only firestore:rules,storage --project guardentra-7f582
   npm run smoke:portal -- --open <assessmentId> --other-open <assessmentId>
   ```

   The smoke run reports `[mode: scoped-token]` and gates the cross-assessment check
   only when the portal endpoint is reachable; otherwise it falls back to anonymous
   and says so, so a stale deploy can't produce a misleading pass.

`Dockerfile` is retained for local container testing and keeps Cloud Run available as
an alternative; it is not used by App Hosting.

## Secrets & identity

See **[`docs/SECRETS.md`](./SECRETS.md)** for the full policy:

- Never paste Stripe Dashboard passwords into chat; **rotate** any password that was exposed.
- Store API secrets in **1Password** (local mounts) or App Hosting / Cloud Run secret env — not in git.
- Stripe: restricted API keys + Cursor Stripe MCP **OAuth** (not admin password).
- App users: Firebase Auth; enterprise SSO later.

## Before real customers

1. Create separate Firebase projects for staging and prod.
2. **Create Firestore `(default)`** in each project (Console → Firestore → Create database). Local stores are backup only.
3. Deploy rules from this repo to each project (`firebase deploy --only firestore:rules,storage --project …`).
4. Confirm production rules have **no** personal email bypass (`isAtIdhee` removed).
5. Point App Hosting / Cloud Run `main` at `guardentra-prod` only.
6. Keep `GEMINI_API_KEY` server-only (not in client production bundles).
7. **Install and verify the "Trigger Email from Firestore" extension** (required for Invite Vendor / reminders to reach inboxes such as `akurteshi@guardentra.com`).

### Trigger Email (`firestore-send-email`) — ops checklist

App code path (already implemented):

1. **Invite Vendor** → `POST /api/notify/mail` (auth + rate limit) → Admin SDK writes `mail/{id}` via `server/lib/mailQueue.ts` (`to`, `message.{subject,text,html?}`, `createdAt`, `source`).
2. Firestore rules deny all client access to `mail` — only the server route can queue.
3. The UI **awaits** queue success for Invite Vendor and shows a banner: queued OK, or “Vendor saved; email could not be queued…”. Queue success is not delivery success.
4. **Delivery** (`delivery.*`) is written by the extension — not by App Hosting. **SUCCESS = provider/SMTP accepted the message. Inbox receipt must be confirmed separately.**

What code cannot do: deliver the message. That requires the extension + SMTP/SendGrid.

**Staging (Issue #72):** live today on the Trigger Email extension with **Gmail SMTP** (sending as `admin@guardentra.com`). SendGrid is deferred until incorporation (see [`CURRENT_ARCHITECTURE.md`](./CURRENT_ARCHITECTURE.md) §4). For the original SendGrid procedure, follow the full no-code install, secret-name list, acceptance, and failure procedure in [`docs/STAGING_EMAIL_DELIVERY.md`](./STAGING_EMAIL_DELIVERY.md). Production delivery was set up and authorized separately by the owner in December 2026 (#72); do not change its configuration without a new owner authorization.

**Install (each Firebase project that sends mail; staging first):**

1. Firebase Console → **Extensions** → search **Trigger Email from Firestore** (`firebase/firestore-send-email`).
2. Collection: `mail` (must match `MAIL_COLLECTION` in `server/lib/mailQueue.ts`).
3. Configure SMTP (staging uses Gmail SMTP today; SendGrid later). Prefer From: `support@guardentra.com` on a verified domain.
4. Deploy/enable the extension; wait until status is **Active**. Record the installed extension version before relying on status/retry fields.
5. Keep SMTP password / API key in extension config (or Secret Manager name `SENDGRID_API_KEY` if Owner stores it there). Never commit values.

**Diagnose after Invite Vendor to `akurteshi@guardentra.com`:**

| Observation | Likely cause | Next step |
|---|---|---|
| UI banner: email could not be queued | `/api/notify/mail` auth/Admin/rate-limit failure | App Hosting logs for `[notify] failed to queue email` |
| UI banner: Welcome email queued, but inbox empty | Extension missing, misconfigured, or SMTP rejected | Console → Extensions; Firestore → `mail` docs for `delivery` / error fields; confirm inbox separately |
| `mail` doc has `delivery.state: SUCCESS` | Provider/SMTP accepted the message (not proof of inbox) | Confirm From domain / spam / inbox receipt |
| `mail` doc has `delivery.state: ERROR` | Provider rejection / bad SMTP | Read `delivery.error`; fix SendGrid; follow installed extension version for any re-send |
| `mail` doc stuck without SUCCESS/ERROR | Extension down, not installed, or version-specific behavior | Fix extension; re-invite; verify against installed version docs |

**Retest:** Vendors → Invite → contact `akurteshi@guardentra.com` → expect queue banner within seconds, then `delivery.state: SUCCESS` (SMTP accepted), then separately confirm inbox (or spam) once the extension is healthy.

CLI note: listing extensions needs a valid Firebase login (`npm run firebase:reauth` in a local interactive terminal). Agent shells cannot complete browser OAuth.
