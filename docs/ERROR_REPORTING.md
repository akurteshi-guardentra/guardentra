# Browser error reports

Status: in code, not yet released. No third-party service and no new spend.

## What happens

When a page fails in someone's browser (an uncaught error, an unhandled promise
rejection, or a screen that falls to the error card), the browser sends one
small POST to `/api/client-errors`. The server scrubs it and writes one JSON
line to its error output (`console.error`), which the hosting platform already
collects. Nothing is stored in Firestore or the audit database.

| Sent by the browser | Kept in the log line |
|---|---|
| kind (`error`, `unhandledrejection`, `react`) | same |
| error message (300 characters) | after best-effort removal, see below |
| stack (4,000 characters) | after best-effort removal |
| page path, without query string or hash | known route words only; every other segment becomes `:id` |
| (request header) browser user agent | 200 characters |

A rejected promise that carries an object (for example an API response) is
never serialized: only its type and a short `code` or `name` are sent.

## What is and is not removed

The log line has no field for the user, the organization or the IP address,
and unknown fields in the request are dropped. From the free text (message and
stack) the server removes, before any length cut: email addresses, the path
segment after words such as `organizations/`, `vendors/`, `assessments/` and
`portal/`, UUIDs, any run of 12 or more letters and digits that mixes both
(document ids, keys, token pieces), runs of 7 or more digits and numbers
written with spaces, dashes or brackets, IPv4 addresses, and query strings and
hashes (`server/lib/clientErrorReport.ts`). The list of words whose following
path segment is treated as an id is fixed in that file; a new collection or
id-carrying route must be added there.

This is best-effort removal, not a guarantee. An error message is free text:
a person's name, a company name or an address written in words can still be in
it, an email written as "jane (at) example.com" is not recognised, and short
or unusual identifiers (under 12 characters, IPv6 addresses, file names) can
pass. The user agent header is cut to length but not scrubbed. Treat
the log as possibly containing personal data and keep its access and retention
as for other application logs.

The hosting platform's own request log is separate and unchanged. It records
the POST with its IP address, time and user agent, so a report line can be
matched to a request by time. Same-origin browser requests may also carry the
site's cookies; the endpoint does not read them.

## Limits

- 10 reports a minute per address (an IPv6 /64 counts as one address), checked
  before the body is read. The limit is per server instance.
- 8 KB per report; malformed or oversized bodies get the same empty 204 answer
  and nothing is logged.
- At most 120 log lines a minute per server instance, whoever sends them.
- In the browser: five reports per page load, repeats dropped, browser noise
  (`Script error.`, `ResizeObserver loop`, aborted requests, extensions)
  ignored. Stale-file errors after a deploy are not reported because the app
  reloads itself for those. A failure while the main bundle itself is loading
  is not reported (the reporter is not installed yet).

## Where to read them

Each line carries `severity: ERROR`, the release commit as
`serviceContext.version`, and the `ReportedErrorEvent` type that Google Cloud
Error Reporting groups on. In Cloud Logging, filter on
`jsonPayload.clientError.kind:*`.

## Not verified on a hosted environment

Check these after the first staging rollout, before relying on the feature:

1. That Error Reporting groups these lines (depends on the project).
2. Staging log volume.
3. What `req.ip` is behind the hosting front end (`TRUST_PROXY_HOPS`, see
   `server.ts`). If it is the proxy's address, all visitors share one
   10-a-minute allowance and reporting can be crowded out; if it is taken from
   a client-supplied header, the per-address limit can be bypassed and only the
   120-a-minute instance ceiling bounds volume.

Alerting on these lines (email or chat) is a separate, owner-approved step.

## Privacy notice

The draft privacy notice should mention diagnostic error reports: error text,
page route and browser type, with best-effort removal of identifiers and no
account field. Counsel wording is pending with the other legal drafts (#119).

## Rollback

Revert the commit. The endpoint then answers 404 and browsers drop the report
silently.
