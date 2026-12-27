# ADR: outside checks between reviews

Status: **proposed** (26 Dec 2026), issue #472, cover list #436 item B3.
Built and switched off. Switching it on in staging needs a merge slot from the
chief operator; switching it on in production is an owner decision, because the
production server then makes new outbound connections.

This record replaces the open questions of `docs/ARCHITECTURE_FOUNDATION.md`
section 7 (design spike) with the choices that were built.

## Context

Between two questionnaires nothing tells a customer that something about a
vendor changed. Competitors offer monitoring; the paid kind (outside-in
security ratings, dark web feeds) costs money per vendor and produces a second
score that argues with the reviewer's own.

## Decision

1. **Free sources only, no key, no account.** Each vendor gets a small set of
   checks that anyone can make from the internet:

   | Check | Source |
   |---|---|
   | The website answers over HTTPS with a valid certificate | the vendor's own website, one GET of `/` |
   | Days until that certificate expires | same request |
   | HSTS header present | same request |
   | `/.well-known/security.txt` names a contact | the vendor's own website, one GET |
   | SPF record | public DNS (TXT) |
   | DMARC record and policy | public DNS (TXT) |
   | The domain appears in a public breach catalogue | Have I Been Pwned breach catalogue |

2. **Never part of the rating.** Results live in their own record
   (`vendor_signals/{vendorId}`) and are shown in their own dialog and as a
   small state under the vendor's name. Nothing in this feature writes to the
   vendor: `riskScore`, `residualRiskLevel`, `finalRating`, `assessmentStatus`
   and the review dates stay exactly as the review left them. A reviewer uses
   a finding to ask the vendor a question or to bring a review forward.

3. **Server only.** `firestore.rules` does not name `vendor_signals`, so a
   browser can neither read nor write it (proved in
   `src/tests/firestore.rules.test.mjs`). The screens use
   `/api/org/vendor-signals`. No rules change, no index change.

4. **One switch, off by default:** `VENDOR_SIGNALS_ENABLED`. It is in no
   apphosting file. Off means: the list route answers `enabled: false` without
   reading any vendor or check record (the caller's sign-in is still verified), the other routes answer 404, no worker timer runs and no
   request leaves the server. The screens then show nothing new.

5. **Which name is checked.** The domain of the vendor's contact email, unless
   it is a mailbox provider (gmail.com and the like); an administrator can set
   or correct the website. Who set it and when is kept on the server-only
   record.

6. **The server never connects where a customer points it without vetting.**
   The website is text typed by a customer, so (`server/lib/vendorSignals/`):
   - only a plain public host name is accepted: no addresses written as
     numbers, no single-label names, no private suffixes, port 443 only;
   - the name is resolved once, every address it returns must be a public IPv4
     address (private, loopback, link-local and metadata ranges, carrier NAT,
     documentation and reserved ranges are refused), and the connection goes
     to the vetted address, with the name used only to verify the certificate;
   - a redirect to another host is followed at most three times, every hop is
     vetted again, and the same fixed path is asked for there: a path named
     by a redirect is never requested;
   - GET only, fixed paths, no cookies or credentials, 6 s timeout, 16 KB read;
   - the certificate is always verified. A failed verification is a finding;
   - nothing fetched from a vendor's site is stored or shown, only the verdict.

7. **The breach catalogue is matched on our side.** The whole public list is
   downloaded once a day and matched in memory. No vendor name or domain is
   sent to the source. Only verified breaches of a named site count; spam
   lists, fabricated entries and malware collections do not. A breach counts
   only when it is listed under exactly the vendor's name, never under a
   parent name, so a vendor hosted under a shared platform's name does not
   inherit that platform's breach. The source is
   named and linked wherever the result is shown (CC BY 4.0).

8. **Cadence and load.** A vendor is enrolled when its workspace opens the
   vendor list, and is then looked at about once a day (12 vendors per
   five-minute pass, three at a time; a record is claimed in a transaction so
   two server instances never check the same vendor at once). "Check now" is
   refused within ten minutes of the last check. A vendor's site sees a
   handful of small requests a day from us, under a user agent that names
   Guardentra.

9. **A check that could not be completed is never a weakness.** A site that
   did not answer keeps its last known answer for at most three days, marked
   as such, and is not recorded as a change. After that it reads "could not
   be checked". A certificate's day count is never kept. One vendor's check
   is recorded after 60 seconds at the latest, and its website requests
   start nothing new in the last 15 seconds, so they are over by then too.
   One server process runs at most six checks at a time. "Check now"
   may use three of them, two per workspace, so the daily job always has room. A slow part costs
   only its own answer. A page from a bot filter or a failing server is not
   read as a missing setting.

## Not in this slice

- Email alerts on a change. They fit the weekly summary email (#436 B9).
- An entry in the activity history when an administrator changes the checked
  website. The change is recorded on the server-only record; it does not
  change who receives mail or what a vendor is rated.
- Partner staff acting inside a client's workspace: no outside checks there.
- Paid sources, and anything that would turn the checks into a score.

## On staging

`VENDOR_SIGNALS_DAILY=website_set` keeps the daily job to vendors whose website
an administrator set. The proof against real sites is suite `outside-checks` of
Post-release QA (`e2e/lib/outsideChecksRound.mjs`).

## Before production

- The owner's yes: new outbound connections from the production server (to
  vendor websites, public DNS and haveibeenpwned.com), and the wording that
  tells customers the feature exists.
- Re-read the breach catalogue's terms on the day (free and keyless on
  26 Dec 2026).
- One staging run against real sites, since the local suite cannot reach the
  internet by design.
- `docs/trust/DATA_HANDLING_AND_SERVICES.md` gets the new outbound service
  only together with approved wording.

## Rollback

Remove `VENDOR_SIGNALS_ENABLED` (or set it to anything but `true`/`1`) and
restart: the screens go back to showing nothing. The `vendor_signals` records
can stay; nothing reads them while the switch is off.
