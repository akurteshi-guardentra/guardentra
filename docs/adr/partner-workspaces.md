# ADR: partner (MSP) workspaces by explicit membership

Status: **proposed** (20 Dec 2026). Design document for the owner:
"Single sign-on and partner workspaces: design" (Claude Doc, linked from the
governing issue #354). Switched on for staging, in production with Release 8 (see "Switching on"), and this ADR is
not approval to deploy rules, spend money or offer the feature to anyone.

## Context

- A person belongs to exactly one organization: `users/{uid}.organizationId`.
  `firestore.rules` (`isOrgMember`, `isDocOrgMember`, `isCreatingForOwnOrg`,
  `isAdmin`) and the server both decide tenant access from that one field.
- A managed service provider that runs vendor risk for several client companies
  therefore needs one account per client today.

## Decision (proposed)

1. **The home organization never changes.** Switching workspaces by rewriting
   `users.organizationId` is rejected: two tabs can disagree, a half-finished
   switch leaves the person in the wrong tenant, and audit cannot tell which
   tenant they acted for.
2. **Access to a second organization is two explicit, server-written records.**
   - `partner_links/{partnerOrgId}_{clientOrgId}`: the client accepted the
     partner (`status: active`).
   - `org_memberships/{uid}_{clientOrgId}`: this named person may act in that
     client (`role: member`, `status: active`, `partnerOrgId`).
   Both must be present, active and consistent. Removing the link ends access for
   every person at that partner even if a membership record is left behind.
3. **Member role only.** A partner membership never carries `admin`. `isAdmin()`
   reads the home role and has no organization argument, so before any rule
   accepts a membership, every `isAdmin()` use must be bound to the home
   organization. Until then no rule accepts memberships.
4. **Every server call names its organization** and is checked by
   `server/lib/partner/workspaceAccess.ts` (`resolveWorkspaceAccess`). Nothing
   relies on a remembered current workspace.
5. **Two switches, off by default (on for staging from 27 Dec 2026, for production from Release 8):** server `PARTNER_WORKSPACES_ENABLED` (`true`,
   ignoring case and surrounding spaces) and web `VITE_FEATURE_PARTNER_WORKSPACES`.

## Slices

| Slice | Content | State |
|---|---|---|
| P1 | The two record collections with read-only client rules, the access decision module and its tests, the switches | this change |
| P2a | Server routes that write the two record collections (`/api/partner`: a client admin accepts or removes a partner, a partner admin assigns or takes off named staff, an overview for each side). 404 while the switch is off | added 20 Dec 2026 |
| P2b | Audit events for partner changes with home and acting organization (added 20 Dec 2026). Tenant data routes take the named organization through the decision module | five data routes added 21 Dec 2026, on for staging, in production with Release 8 (add a vendor, start an assessment, save a vendor's risk rating, record a decision, open an evidence file); AI review, mail and the administrator routes stay closed |
| P3 | Firestore rules accept an active membership for vendor and assessment working data (member-level, behind the server-written `system/partner_access` switch) | rules added 20 Dec 2026, live on staging since 22 Dec 2026 at the latest and in production since 23 Dec 2026 (Release 4); the stricter #493 rules and the switch are on staging since 27 Dec 2026, in production with Release 8 |
| P4 | Workspace switcher, partner client list, client screen to accept and remove a partner | built 21 Dec 2026, on for staging, in production with Release 8: Settings "Partners" card, workspace bar, and inside a client workspace the vendor list, "add vendor", risk rating, and the assessments list with review, evidence download and decision. Not built: sending an assessment, mail, the vendor's private link, AI review and the dashboard inside a client workspace |
| P5 | Partner roll-up (server-built, counts only) | built, on for staging, in production with Release 8 (see "The roll-up" below) |

## What the first P2b data routes do and do not do (21 Dec 2026)

- One helper, `server/lib/partner/callerWorkspace.ts`, answers "which
  organization does this signed-in request act in". A request may name another
  organization in the `X-Guardentra-Workspace` header. Without the header the
  answer is the caller's own organization and no extra record is read, so
  every existing caller behaves as before. Body and query fields naming an
  organization are still ignored.
- When the header names another organization, the decision module from slice
  P1 decides (server switch on, active membership for this person, active link
  accepted by the client, caller a settled member of the partner). A refusal
  is always the same 403 answer and never falls back to the caller's own
  organization, because the write would then land in a different company than
  the one on the person's screen.
- Used by two routes only: `POST /api/org/vendor-create` and
  `POST /api/org/assessment-create`. Partner staff act there as a plain
  `member` of the client whatever their role at home, so restoring an archived
  vendor (admin only) stays refused. The client's plan limit, name and logo
  apply. Both routes check the access again inside their write transaction, so
  access taken away in between stops the write.
- The audit entry stays in the client's trail (`tenantId` = client) with the
  partner person as actor, and its payload names `homeOrganizationId`,
  `actingOrganizationId` and `partnerOrgId`. Entries for the home path keep
  their exact shape.
- Second part (21 Dec 2026): `POST /api/org/assessment-decision` and
  `GET /api/org/evidence-download` use the same decision through
  `requireWorkspaceAssessmentAccess`. The assessment must belong to exactly the
  organization the header names; naming a client never opens the caller's own
  or a third company's assessment. The decision check runs inside the
  transaction callback on every attempt, with plain (not transactional) reads
  of the profile, membership and link, the same strength as the member check
  it sits beside, and once more with transactional reads before the writes,
  so access taken away meanwhile stops the decision. The decision's audit
  entry names home and acting organization. The name stored with a decision or as a vendor's owner is the
  person's chosen name, never an email address or the sign-up placeholder
  ("Partner staff" instead). The evidence download is the first way partner
  staff can open a client's files: `storage.rules` stays closed to them, the
  server signs the short-lived link after the same scan checks as for a member.
- Third part (21 Dec 2026): `POST /api/org/vendor-triage` (the vendor's risk
  rating) uses the same decision, with a transactional re-check, and names home
  and acting organization in its audit entry. Every evidence file a partner
  person opens is now journalled in the client's trail first
  (`evidence.partner_download`, with a fingerprint of the file instead of its
  name or path); if the entry cannot be written, no link is signed. A member's
  own download is still not recorded.
- Not opened: every other server route (vendor archive, private vendor link,
  attachment downloads, emptying an assessment, AI review, mail, audit
  verify/export/activity, team, logo, billing). They ignore the header and
  stay bound to the caller's own organization. AI review stays closed on
  purpose: its usage limit is counted per caller organization, so a partner's
  reviews of a client's assessments would need a decision on whose limit they
  use.
- Open before the switch goes on anywhere: a signed file link stays usable
  for up to 300 seconds after access was removed; the name stored with a
  decision comes from the session and the vendor owner name from the profile,
  and neither carries a marker that the person belongs to a partner; the
  activity history shows names only for people of the same organization, so
  the client sees a partner person's action without a name; the server switch
  (`PARTNER_WORKSPACES_ENABLED`) and the rules switch (`system/partner_access`)
  are separate and both must be on for a partner screen to work end to end;
  no browser code sends the header yet (slice P4); the mails that follow an
  assessment or a decision made by partner staff have not been walked through;
  not seen on a hosted project.

## What slice P1 does and does not do

- Adds read rules for `partner_links` and `org_memberships`. All client writes
  are denied. Before this change both collections were closed to every client by
  default.
- Grants **no** tenant data access. `isOrgMember()` and the other helpers are
  unchanged; rules tests pin that an active membership still cannot read or
  write the client's vendors or organization.
- `resolveWorkspaceAccess` is not called by any route yet.
- Nothing writes the records: there is no server endpoint and no screen.

## Consequences and open points

- Each rules publish stays a separate owner-run step, staging first.
- Document ids join two ids with `_`, so ids containing `_` (or anything outside
  letters, digits and `-`) are refused. Firebase-generated user and document ids
  fit; a custom id that does not is denied, not mapped.
- Seats, billing for partners and cross-client reuse of vendor answers are not
  decided here. No client data may cross between two clients of one partner.

## Rollback

Revert the commit. For published rules, re-release the previous ruleset; the two
collections then return to closed-by-default. No data migration is involved.

## What slice P2a does and does not do

- Adds the only writers of `partner_links` and `org_memberships`
  (`server/lib/partner/partnerAdmin.ts`, `server/routes/partner.ts`). The caller's
  organization and role always come from the server's read of `users/{uid}`.
- A link can only be created by an admin of the **client** organization, who names
  the partner by its partner code (the partner's organization id, shown to the
  partner's admins). Removing the partner ends the link and all memberships
  through it in one transaction; accepting the same partner again does not bring
  old memberships back.
- A partner admin can assign only people whose home organization is the partner,
  at most 50 per client, always as `member`.
- Who accepted, assigned or removed, and when, is stored on the records. Since
  20 Dec 2026 (first part of P2b) each change is also journalled for the audit
  trail in the same transaction (`partner.accepted`, `partner.removed`,
  `partner.staff_assigned`, `partner.staff_removed`). The event goes into the
  **client** organization's trail, whoever acted, and its payload names the
  actor's home organization and the organization acted in. A repeat that changes
  nothing and a refusal record nothing. A change whose journal entry cannot be
  written is not made (the request fails and can be repeated). The payload
  carries `occurredAt`, because the trail orders events by when they reach it.
- The client's audit export (any member of the client organization) shows, for
  these events, the acting admin's user id, the assigned person's user id and
  the partner's organization id, which is also the partner code. Naming who got
  access is the purpose; whether the partner code may reach non-admin members of
  a client is to be accepted or changed before the switch goes on.
- Still grants **no** tenant data access: no data route and no rule accepts a
  membership. Every `/api/partner` route answers 404 while
  `PARTNER_WORKSPACES_ENABLED` is not `true`.
- Ended links and memberships are kept. Lists, the 50-person count and the
  removal read active records only, so ended ones cannot crowd active ones out.
  A record that is made active again keeps when and by whom it was last ended.
- A person who moves from one partner to another can be assigned by the new
  partner; the old record granted nothing once their home organization changed.
- Known limits: lists are capped at 100 links per status. (Until 26 Dec 2026 a
  client admin who typed a valid organization id also learned that
  organization's name; see "The partner confirms or declines".)
- Open before the switch goes on anywhere: the partner has no trail entry of its
  own for these actions; the request limit is per address and per server process.
  (The missing confirm or decline step is built: see "The partner confirms or
  declines", 26 Dec 2026.)

## What slice P3 does and does not do

Owner decision, 20 Dec 2026: assigned partner staff work like a normal team
member on the client's vendors and assessments, and never see billing, team or
settings.

- `firestore.rules` gets one helper, `isDocWorkspaceMember()`: a member of the
  organization that owns the document, **or** assigned partner staff. It is used
  on exactly these rules and nowhere else: `vendors` read and update,
  `vendor_triage` read, `assessments` read and update, `assessment_reviews`
  read. Every limit a client member has on those rules (frozen fields, no
  decision or completion writes, organization unchanged) binds partner staff
  the same way.
- Partner staff are accepted only while all of this holds on the request:
  `system/partner_access.enabled` is exactly `true`; the caller is a settled
  member of a home organization other than the client;
  `org_memberships/{uid}_{client}` is active, names that person, that client and
  the caller's home organization, with role `member`; and
  `partner_links/{home}_{client}` is active for the same pair. Anything missing,
  inactive or mismatched denies.
- The switch is a document only the server can write (like `system/uploads`).
  It does not exist in any environment, so publishing these rules changes
  nothing for anyone until it is created. It is a second switch next to
  `PARTNER_WORKSPACES_ENABLED`: the rules cannot read server settings.
- Stays closed to partner staff, including an assigned partner administrator:
  the client's organization record (plan, seats, billing), team members and
  invites, vendor invites, every delete, creating vendors or assessments from
  the browser, risks, policies, evidence records and all other collections,
  reviewer notes and triage writes, and the audit journal. `isAdmin()` is only
  ever combined with membership of the caller's home organization, so no
  administrator right carries over.
- Read cost: at most four document reads on top of the calling rule (profile,
  switch, membership, link). The assessment update, the heaviest rule, passes
  for partner staff in the emulator. While the switch is off, a request from a
  non-member costs one extra read.
- Not opened by this slice: evidence files in Storage (`storage.rules` is
  unchanged, so partner staff cannot download a client's files), server routes
  (slice P2b data routes), and any screen (slice P4). Changes partner staff
  make directly in the browser carry no audit event naming the acting
  organization, the same as a member's direct edits today.
- Publishing rules is a separate owner step for staging and for production.
  Rollback is the previously released ruleset, or removing
  `system/partner_access`, which closes the access at once.
- Open before the switch goes on anywhere: the switch is global, so creating
  `system/partner_access` opens every active membership and link pair in that
  project at once, leftover test records included; a browser
  batch across several clients spends three extra reads per client; the
  1000-expression limit of the assessment update has only been seen to hold in
  the emulator; direct partner edits carry no audit event naming the acting
  organization.

## What the first screens do and do not do (P4 part 1, 21 Dec 2026)

- Everything is behind the browser flag `VITE_FEATURE_PARTNER_WORKSPACES`. With it off no screen
  changes, no request is added and no request carries the workspace header.
- The chosen client workspace is kept per browser tab and per signed-in person. It is only a request:
  the server and the security rules decide on every read and write. The choices offered come from the
  server's own list, and a stored choice is dropped when the server answers without it or is switched
  off, or says the person is not signed in or not allowed. A request that fails otherwise proves
  nothing, so the last answer is kept; the server still refuses.
- While a client workspace is open only the vendor list, "add vendor" (also in bulk) and the risk rating
  are shown; every other page is replaced by a notice. Leaving the workspace from such a page, or the
  server dropping it there, goes to the person's own vendor list; the hidden page stays unmounted until
  that move has happened. Switching closes open dialogs and forms. Plan usage, archiving, vendor invites and "advanced frameworks" are not offered there. Links in
  the client's vendor list that lead elsewhere (impact page, assessments, steps 3 to 6) are still shown
  and end at the notice.
- Seen in a real browser on the local emulators with the rules from slice 3 loaded (21 Dec 2026): with
  `system/partner_access` absent the client's vendor list stays closed; with it present the assigned
  person sees the client's vendors and adds one, the client sees it, and removing the partner ends the
  access. Not seen on a hosted environment.
- Open before any switch-on, in addition to the lists above:
  - Pages that load a record by its id must compare the record's organization with the organization on
    screen, because assigned partner staff can read a client's record once the rules from slice 3 are
    published. Done for the vendor impact page (the only vendor page of this kind): another
    organization's vendor is "Vendor not found." there. A new page of this kind needs the same check.
  - The partner code is the organization id, and asking takes one press and shows no company name.
    Since 26 Dec 2026 that press opens nothing: the partner must confirm, and the name appears only then.
  - The workspace list is asked for again on each page change and remembered for up to one minute, so a
    removed workspace can still be offered for that long (the server refuses it).
  - Leaving from the risk rating page keeps the client's vendor id in the address; the page then finds
    no such vendor in the home organization. Sign-out in another tab or an expired session does not
    clear the stored choice (it stays bound to the person).
  - The request limit of 30 a minute on `/api/partner` is per process and shared by everyone behind one
    address.
  - Keyboard focus is not moved when the bar changes between the chooser and the banner or when "Remove"
    becomes "Yes, remove / Keep"; the banner may not be announced by screen readers.

## Assessments inside a client workspace (P4 part 2, 21 Dec 2026)

- The assessments page reads the client's assessments and vendors, and the review dialog works as for a
  member: answers, findings, evidence download and the decision. The decision and the download carry the
  workspace header, so the server checks the assignment each time and writes the download entry.
- Not done there, by design for now: the vendor's private link, reminders and other mail, AI review
  (both kinds; the allowance is counted per calling organization), rebuilding or archiving an empty
  assessment, and the browser's own audit notes. Their buttons are still shown and answer with a short
  notice; no request is sent. The client's organization record is not read.
- Seen in a real browser on the local emulators (21 Dec 2026): an assigned partner person opened a
  client's answered assessment and recorded "Approve"; the stored decision is on the client's
  assessment. No AI request was made. Not seen on a hosted environment; evidence download not seen in
  a browser (uploads are off and the emulator cannot pass file validation).
- Open before any switch-on, in addition to the lists above: who the client sees as the decider (the
  stored name comes from the partner person's sign-in name); the review dialog's export (PDF report,
  decision packet) is available to partner staff and is not recorded for the client.

## The roll-up (P5, 21 Dec 2026)

What it is: a "Your clients" card on the overview page of a person who is assigned to client workspaces. One row per client: vendors, answers waiting for a review, late questionnaires, questionnaires still with the vendor, and an "Open" button that enters that client workspace.

What it does:

- `GET /api/partner/rollup` (`server/lib/partner/partnerRollup.ts`). Answers 404 while `PARTNER_WORKSPACES_ENABLED` is off, before any token or database work, like every other `/api/partner` route.
- Per person. The server lists the caller's own assignments and puts each one through `resolveWorkspaceAccess` (membership, link, home organization), the same decision the data routes use. A partner admin who is not assigned to a client gets no numbers for it. Removal of the person or of the partner ends the numbers on the next request.
- Counts only. The answer holds the client's name (already shown in the workspace switcher) and five numbers. No vendor name, answer, file, person or id other than the client organization's.
- The counting rules are the client's own overview rules (`src/lib/dashboardAttention.ts`): archived vendors left out, a "remediate" row counts as with the vendor, late from the UTC day after the due day.
- The reads use a field mask (`status` for vendors; `status`, `decisionOutcome`, `dueDate`, `dueAt` for assessments), so no other field of a client record reaches the server process for this route.
- The browser card (`src/components/ClientRollupCard.tsx`) renders nothing while the browser flag is off, for a person with no client, on a failed load, and while the person is working inside a client workspace.

What it does not do:

- No write and no audit event. It reads what the assigned person can already open one client at a time.
- No totals across clients and no per-vendor detail. A partner-wide risk view would need its own decision on what a partner may see side by side.
- No view for a partner admin over clients they are not assigned to.

Limits and open points before any switch-on:

- At most 20 clients per answer and 500 vendor and 500 assessment records per client. A client at the limit is marked and the card shows its numbers with a "+". Worst case is about 20,000 document reads for one request; the route shares the `/api/partner` limiter (30 requests a minute per address, per process). If partners with many large clients appear, replace the scans with stored counters or count queries.
- The two list queries filter on `organizationId` only, which needs no composite index, but they have not run against a hosted project.
- The client cannot see that a partner looked at its numbers (the same is true of the partner opening the client's lists; see the audit points above).

## Switching on: the order, and what each switch does alone (21 Dec 2026)

There are three switches and they are separate on purpose (the rules cannot read server settings, and the browser flag is fixed at build time). Production: the server switch and the browser flag come with Release 8; the rules of the release commit, which include those of PR #493, are published right after the app, and the setting is written last, each on the owner's typed yes. The rules in production before that already contain the partner helper; the rules of PR #493 only tighten that and must be published there before the setting is written. Staging, from 27 Dec 2026: all three are on, with the rules of PR #493 live.

| Switch | Where | Alone it gives |
|---|---|---|
| `PARTNER_WORKSPACES_ENABLED=true` | server environment (`apphosting.<env>.yaml`) | `/api/partner` exists and the `/api/org` routes accept the workspace header. Partner staff can add a vendor, rate it, decide and download through the server, but their lists stay empty because the rules still refuse the reads. |
| `system/partner_access {enabled: true}` | Firestore, server-written document | At the first switch-on nothing, because no membership can be created while the server switch is off. Later, with memberships in place, it opens the browser reads and edits for every active assignment even if the server switch has been turned off again. |
| `VITE_FEATURE_PARTNER_WORKSPACES=true` | browser build | The Partners settings section, the workspace bar and the "Your clients" card render; with the server off they hide again on the 404. |

Order to switch on (staging first, each step its own owner-approved change):

1. Publish the rules that contain the partner helper (owner step; released ruleset id recorded).
2. Server switch and browser flag together in one `apphosting.<env>.yaml` change.
3. Write `system/partner_access {enabled: true}` last, after a hosted check that steps 1 and 2 behave as the table says.

Order to switch off in a hurry: delete `system/partner_access` first. That closes every partner read and edit made from the browser at once, with no deploy. It does not close the server routes: adding a vendor, rating, deciding and downloading for a client check only the server switch and stay open until `PARTNER_WORKSPACES_ENABLED` is turned off and the server is redeployed. Do that second, and treat partner access as closed only after both.

## Partner staff are marked in the client's records (21 Dec 2026)

A name that partner staff leave in a client's data (the vendor owner on a vendor they add, "Decided by" on a decision they record) is written by the server as `<display name> (partner staff)`, or `Partner staff` when the display name is empty, an email address or the sign-up placeholder. People choose their own display name; the mark is added by the server. On a decision the person cannot drop it (the decision fields are not writable from a browser). On a vendor the rules keep it: assigned partner staff may edit a client vendor like a member, but not its owner name (only the client's own members may change that), so they cannot drop the mark from a browser (issue #409, point 19, closed 26 Dec 2026). Records written before this change would keep the unmarked name; there are none on a hosted environment, because the feature was first switched on (staging, 27 Dec 2026) after it.

## The partner confirms or declines (26 Dec 2026)

Closes issue #409, point 16 (21 Dec security review): a client admin could connect any organization as its partner by the code alone, and the answer named that organization.

- The client admin's step (`POST /api/partner/links/accept`) now writes the link as `pending`. A pending link grants nothing: the access decision, the staff assignment and the slice 3 rules all want `status == 'active'`, so no rules change is needed.
- An admin of the partner organization answers: `POST /api/partner/links/confirm` (pending to active) or `POST /api/partner/links/decline` (pending or active to `declined`; an active link ends with every membership through it, in one transaction). Both take the partner from the caller's own organization, never from the request.
- The client is not told the partner organization's name until the partner has confirmed: the accept answer and the client's list carry the code only while the link is pending. Left as it was: a wrong code is still answered differently from a right one (400), so a caller can tell that a code exists; codes are random organization ids.
- The partner admins see the asking client's name with the request. That name is chosen by the client, so a stranger can put text in front of a partner's admins this way; the screen tells them to confirm only a client they know, and the list is capped at 100.
- The client can withdraw a pending request (`links/remove`), and may ask again after a decline. A new request never brings old memberships back. A declined request stays in the client's list, by code, marked as declined, until the client clears it (`links/remove`) or asks again; the link keeps when it was last declined, and the partner's admins are told on a new request that they declined before. The link never carries the partner admin's account id (admins of both sides can read it); the audit event holds the actor. A partner that ended an active connection is shown to the client by name, as "ended the connection".
- Not limited yet: a declined client may ask again any number of times, a pending request does not expire, and the partner's request list shows the first 100 in no set order, so many unknown requests could push a real one off the screen. Settle before large partners use it.
- In the client's activity history the partner's steps read "A partner administrator confirmed (or declined or ended) the connection to this workspace": the partner's admin is not a member of the client and is not named there.
- Trail, always the client's: `partner.accepted` (the client asked), `partner.confirmed`, `partner.declined` (with the earlier status and the number of memberships ended), `partner.removed` (with the earlier status too, so a withdrawn request or a cleared decline is not worded as access that ended).
- Screen (Settings, Partners card): the client sees "Waiting for the partner to confirm" with the code and a withdraw button; the partner sees the request with Confirm and Decline. Ending an active connection from the partner's side is a server route only; there is no button for it yet.
- Links written before this change would be `active` already and stay so (there are none on a hosted environment: the feature was first switched on, on staging, on 27 Dec 2026, after this change).

## Settled for Release 8 (28 Dec 2026)

The sections above list points to settle before the switch goes on. This is what became of them. "Accepted" means: known, left as it is for Release 8, and named to the owner with the release request.

Done:

- **A person who leaves the partner loses the client workspaces for good.** Removing a member (`server/lib/orgMembers.ts`) ends every active assignment that person had through this organization, in the same transaction and whether or not the partner switch is on, with a `partner.staff_removed` entry in each client's trail. Inviting the person back opens no client; an admin has to assign them again. An assignment made at the same moment as the removal reads the person again inside its own transaction, so none is left behind.
- Issue #409, points 1, 2, 7 and 15 to 19.
- On staging, on 27 Dec 2026, as partner staff: rating, approving, sending back, declining, opening a stored file, the "Your clients" card, and refusal after removal.

Accepted:

| Point | What it means for a customer | Why it can wait |
|---|---|---|
| In production nobody can look at the audit trail yet: `AUDIT_SPINE_ENABLED` is off there. "Recorded" in this table means written to the server's journal, not visible to the customer | The Activity history in a client's workspace says it is not switched on, so the client cannot look up there what partner staff did. On the records themselves, decisions and vendors added by partner staff carry the "(partner staff)" mark, and the client's admins see the connected partner and how many of its people have access | The production audit database is a paid service the owner has postponed until the first paying customer. The entries are kept in the journal meanwhile. The owner is told this in so many words before partner workspaces go live |
| Report and decision packet exports by partner staff leave no entry in the client's trail (#409, 10) | The client does not see that partner staff saved a report. Opening an evidence file and every decision are recorded | The report holds only what the assigned person may already read on screen, and the browser builds it, so an entry would depend on that browser. Do this first when a client asks who exported what |
| A declined client may ask again without limit, a request never expires, and the partner's request list shows the first 100 (#409, 20) | A partner admin could see an unwanted request again | A request opens nothing until the partner confirms it, there is at most one per client organization, and the client must know the partner's code. Settle before large partners use it |
| Direct edits by partner staff in the browser carry no audit event naming the partner (slice 3) | The same as for a member's direct edits today | Ratings, decisions, new vendors and opened files go through the server and are recorded |
| Roll-up limits: 20 clients, 500 records each, up to about 20,000 reads for one request (#409, 12 to 14) | A person with more than 20 clients sees 20 on the card; the workspace switcher reads up to 100 assignments, ended ones included | No partner of that size exists yet |
| Wording, a missing "end connection" button on the partner's side, local-only fallback, test clean-up (#409, 3 to 6, 8, 9, 11, 21 to 24) | Small rough edges; the client can always end the connection | No access or data is affected |
| A signed file link stays usable for up to 300 seconds after access was removed | A file opened just before the removal can be opened again for up to five minutes | The same limit applies to a removed member of the client's own team |
| Any member of the client, not only an admin, can read the partner's code in the audit export | A member learns an organization id | The code opens nothing: only an admin can ask, and the partner must confirm. There is no export in production while the trail is off |
| Emails after an assessment or a decision by partner staff were not walked through | Such an email could read oddly to a vendor | They are the same emails as for a member's action |
| The partner has no trail of its own for its actions, and the request limit counts per address and server process | A partner cannot look up in its own history who assigned whom | The entry is in the client's trail, where the access is |

After a rollback to a build before Release 8, removing a member no longer ends that person's assignments. Look for leftover active assignments before switching on again.

## A partner's brand on client reports (30 Dec 2026)

Price sheet items "co-branded reports" and "white-label reports". Code: `server/lib/partner/reportBranding.ts`, `src/lib/vendor/vendorReportPdf.ts` (`ReportBrand`), `src/components/ReportBrandingSection.tsx`.

- **What it is.** An admin of a partner organization chooses one style for the PDF reports made in its clients' workspaces (the vendor report of an assessment and the executive report of the Reports page): Guardentra only (as before), the partner's name and logo beside Guardentra ("Northwind MSP with Guardentra"), or the partner's name and logo only. In the last style Guardentra is named nowhere in the file: header, footer, notices, the file's own properties and the download name. The client's own logo stays top right in every style.
- **Where the choice lives.** `partner_branding/{partnerOrgId}`, written only by the server (`POST /api/partner/branding`, partner admin). `firestore.rules` has no match for the collection, so every client read and write is denied; no rules change.
- **Whose brand a report carries.** `GET /api/partner/report-branding?organizationId=` answers only a person who may act in that organization (the same access decision as every partner route). Partner staff acting for a client get their own partner's brand. The client's own people get the brand of their one active partner that has a style on; with two or more such partners the report stays Guardentra's, because the server cannot tell which partner the report is for. The partner's own workspace is never branded by this setting.
- **Fail closed for the brand, not for access.** If the browser cannot check the style (anything but "switched off"), no report is made and the person is told to try again. A white-label report is never handed out under Guardentra's name because a request failed. A missing or unreadable partner logo leaves the name alone.
- **What it does not do.** It changes how a report looks, not who sees what. The content rules of the report (draft notice, decision fields, scope note) are the same in every style. The decision record that opens for printing, emails, the vendor page and the app itself still say Guardentra: that is the white-label platform, not built here.
- **Partner plans.** Co-branded reports need the Growth partner plan or higher, white-label reports Scale or higher (`PARTNER_PLAN_FEATURES`, `partner_plans/{partnerOrgId}`, docs/PLAN_FEATURES.md). Saving a style the plan does not include is refused with the usual `403 plan_feature_required`; the Settings section shows such a style as not selectable and names the plan. When a report is made, a stored style the plan no longer covers falls back to the next plainer one it does cover (white-label, then co-branded, then Guardentra only) without an error, and comes back by itself when the plan does. A partner with no active plan record has Guardentra-only reports.
- **Report downloads while it is off.** With partner workspaces on in the browser build (staging and production), every PDF report download asks `GET /api/partner/report-branding`. While report branding is off the route answers 404 before the shared limiter, the token check and any read, and the browser treats 404 as "plain report". The browser tries once more after a 429, a 5xx or a network error.
- **Request limit while it is on.** The route checks the sign-in first and then has a limit of its own (60 requests a minute per signed-in person, per server process; it does not depend on which address the server sees for a caller) and does not count against the 30 a minute of the partner settings routes, so an office downloading reports cannot lock its admin out of the Partners page, nor the other way round.
- **Break test.** `e2e/tests/local/partner-report-brand.spec.mjs` walks every choice on the emulators: no plan, Growth, Scale, a smaller plan later, requests the screens never send, a failing style check, a failing save, two branded partners and a removed partner. `e2e/tests/paid-companies/staging-paid-report-brand.spec.mjs` proves the same on staging with the two made-up paid companies.
- **Switch.** `PARTNER_REPORT_BRANDING_ENABLED` (server, on top of `PARTNER_WORKSPACES_ENABLED`). Staging: on. Production: on from the release that carries this line. No browser flag: the Settings section hides itself while the server answers 404.
- **Not journalled.** The style change is stored with who and when on the record itself (`updatedBy`, `updatedAt`), but writes no audit event: it is a display setting of the partner's own organization and opens no data. Open for later if partners want a history of it.
- **Rollback.** Remove the variable (or set it to anything but `true`): every report is Guardentra's again at once; stored choices stay and do nothing.

