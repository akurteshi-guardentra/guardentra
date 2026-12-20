# Browser error reports

Status: in code, not yet released. No third-party service and no new spend.

## What happens

When a page fails in someone's browser (an uncaught error, an unhandled promise
rejection, or a screen that falls to the error card), the browser sends one
small POST to `/api/client-errors`. The server scrubs it and writes one JSON
line to its normal output. Nothing is stored in Firestore or the audit database.

| Sent by the browser | Kept in the log line |
|---|---|
| kind (`error`, `unhandledrejection`, `react`) | same |
| error message (300 characters) | scrubbed |
| stack (4,000 characters) | scrubbed |
| page path, without query string or hash | route words only; id-like segments become `:id` |
| (request header) browser user agent | 200 characters |

Never logged by this feature: the signed-in user or organization, email
addresses, the IP address, query strings, portal links or tokens. Email-shaped
text and any unbroken token of 24 or more characters are replaced before
logging (`server/lib/clientErrorReport.ts`). The hosting platform's own request
log is separate and unchanged.

Limits: 10 reports a minute per address, 8 KB per report, five reports per page
load, repeats dropped. Stale-file errors after a deploy are not reported because
the app reloads itself for those.

## Where to read them

Each line carries `severity: ERROR`, the release commit as
`serviceContext.version`, and the `ReportedErrorEvent` type that Google Cloud
Error Reporting groups on. In Cloud Logging, filter on
`jsonPayload.clientError.kind:*`.

Not verified yet on a hosted environment: that Error Reporting groups these
lines (it depends on the project having Error Reporting available), and that
staging log volume stays negligible. Check both after the first staging rollout
before relying on it. Alerting on these lines (email or chat) is a separate,
owner-approved step.

## Privacy notice

The draft privacy notice should mention diagnostic error reports (error text,
page route, browser type; no account identity). Counsel wording is pending with
the other legal drafts (#119).

## Rollback

Revert the commit. The endpoint then answers 404 and browsers drop the report
silently.
