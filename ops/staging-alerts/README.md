# Staging alerts

December launch checklist, item 3. Staging only (`guardentra-staging`, App Hosting backend `guardentra`).
Applied on staging on 2026-12-15 with Atdhe's yes. Applying it again needs a new yes. Production needs Dot's GO and Atdhe's explicit yes, and is not covered here.

## What it creates

| Alert | Fires when | Threshold comes from |
|---|---|---|
| `/api/health` is down | at least 2 of 3 regions fail for 5 minutes | proposal |
| `/api/*` 5xx | at least one 5xx in every minute for 5 minutes | `ops/prod-release-acceptance/RUNBOOK.md`: "5xx on `/api/*` sustained > 5 min" |
| `[auth] ID token verification failed` | 10 or more in 5 minutes | proposal, `-AuthFailuresPer5Min` |
| `[audit] emit-batch authorization failed` | 1 or more in 5 minutes | proposal, `-AuditFailuresPer5Min` |

Plus one email channel to `admin@guardentra.com`, one uptime check and three log-based counters.

- The audit line is only logged for unexpected errors; an ordinary refusal returns before it. So one line is
  already worth an email, and it lets one test log prove delivery.
- With very little traffic, 5xx errors that skip a minute do not fire the 5xx alert. The uptime check covers a full outage.
- The alerts count log lines. They do not copy log text into the email.

## Use

```powershell
.\staging-alerts.ps1                 # plan only, no network call
.\staging-alerts.ps1 -Mode Status    # read-only
.\staging-alerts.ps1 -Mode Apply     # owner-gated, asks for the project name
.\staging-alerts.ps1 -Mode TestLog   # owner-gated, one test line, then check the inbox
.\staging-alerts.ps1 -Mode Remove    # rollback: deletes only what this script created
```

## Estimated extra cost: USD 0 per month today

Source: <https://cloud.google.com/stackdriver/pricing>, read 2026-12-15. 30-day month, before tax.

| Item | Use | Price | Cost |
|---|---|---|---|
| Uptime check | 3 regions every 5 minutes = 25,920 executions | first 1,000,000 per project free | 0 |
| Log-based counters | 3 counters, 8 bytes per point | first 150 MiB per billing account free | 0 |
| Alert policies | 4 conditions | no charge before 1 September 2027 | 0 |
| Email | alert mail only | no price listed on the page | 0 assumed |

From 1 September 2027 the page lists USD 0.35 per metric reference per month, with uptime metrics exempt:
3 x 0.35 = about USD 1.05 per month, plus USD 0.50 per million points read.
The counters are free only while the whole billing account stays under 150 MiB of metrics; that was not checked.
