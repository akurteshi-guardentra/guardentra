# Post-release QA (Playwright)

Automated checks that run after a release reaches staging or production.
Kept in its own package (Playwright 1.56.1, same as the PC harness) so the app's `npm ci` is unchanged.

## Suites

| Suite | Where | What it does | Writes data? |
|---|---|---|---|
| `smoke` (S1-S12) | staging, prod | `/api/health` environment, project and `sourceSha`; unknown `/api` is JSON 404; security headers; `security.txt`; CORS (foreign origin refused, app origin allowed); bundle isolation; landing and `/login` render with no errors; signed-out `/dashboard` goes to `/login`; a bogus portal link is refused | No. GET requests and signed-out page loads only |
| `regression` (R1-R5) | staging only | Signs in as one fixed synthetic staging admin and opens dashboard, vendors, assessments, triage and settings. Fails on runtime errors, "Missing or insufficient permissions" or an error panel | No. It clicks nothing that creates, sends or saves |
| `journey` | staging only, manual | #124 no-upload steps. Dispatch Post-release QA, suite `journey`, on `deploy/staging`; the job runs only there and only against the commit staging serves (uploads off: no file is uploaded). One synthetic vendor and one queued invite to a controlled `@guardentra.com` address. The questionnaire carries one add-on topic ("Quantum readiness", #442), which must show in the preview and in the vendor's portal; step 5a then changes the due date of the sent assessment from the list with the vendor email switched off (#440). The scanner rehearsal leaves the topic out. Before the decision it presses "Review answers with AI" once and prints one `AI_REVIEW` line (fixed label and counts only; a note, not a step, so a busy or switched-off model does not fail the journey). That is one model call per run on staging (two in the uploads rehearsal, which first runs one review with its workspace's AI file reading off and prints `AI_FILE_READING` and `AI_REVIEW_ROUND` lines; if turning it back on is refused there is no `workspace_on` line and the last review reads no file); PASS means a well-formed answer, not finding quality. Post-release QA, suite `journey`, requires the approved staging execution route. | Yes. Cleanup is separately scoped to the run. |
| `remediation` | staging only, manual | #481, the round after a "Remediate" decision. Dispatch Post-release QA, suite `remediation`, on `deploy/staging`: the vendor submits, the reviewer sends it back, the vendor corrects one answer, saves, reloads and submits again, the reviewer approves. `remediation_round=leave` stops after sending back and prints `<assessment id>:<run>-<attempt>`; give that value to a later run to finish it. | Yes. One synthetic vendor; the invite and the status emails go to one controlled `@guardentra.com` address |
| `two-step` | staging only, manual | #360. Dispatch Post-release QA, suite `two-step`, on `deploy/staging`: turns two-step sign-in on for the synthetic admin, checks that the password alone and a wrong code are refused, signs in with a code, and turns it off again. The setup key is never printed. If the clean-up step also fails, remove the account's second factor with the Admin SDK before the next signed-in run. | Only the synthetic admin's own second step, removed at the end |
| `switch-on` | staging only, manual | Suites `answer-reuse` (#370), `partner` (#354), `outside-checks` (#472) and `vendor-standard` (#436 B11) of Post-release QA, on `deploy/staging`, once those features are on for staging. `answer-reuse`: the vendor answers once; a second questionnaire without permission offers nothing, a third with permission offers the earlier answer, which fills in only on the button. `partner`: a made-up company is asked, confirms, assigns its person, works in the client's list and is removed; `partner_reads=closed` (default) expects the list to stay empty while `system/partner_access` is absent, `open` expects it to show, and the partner's person then rates the client's vendor, sees the waiting review on the "Your clients" card, sends the answers back, approves the corrected ones, declines a second vendor and opens a stored file. That file is a made-up one from the uploads rehearsal of 26 Dec 2026 (`STORED_FILE_VENDOR` in `lib/switchOnRounds.mjs`), so uploads can stay off; the run stops before it makes a company if the file is gone. `outside-checks`: one made-up vendor is pointed at a few real public sites in turn, the daily job checks our own site, and the vendor's rating must stay as it was; no email is sent. `vendor-standard`: the administrator writes three requirements, the reviewer judges a submitted questionnaire against them, a reworded one asks again, and the decision closes the check; the AI draft must be off. | Yes. `vendor-standard`: one vendor, one invite and its status emails to one controlled address; the wording of the workspace's own standard is put back at the end, unless someone wrote other requirements meanwhile. Its requirements get new ids, so open assessments ask for those verdicts again. `answer-reuse`: one vendor, three invites to one controlled address. `partner`: one made-up company and account per run (its password is never kept) and one or two vendors, archived at the end; `open` also sends two questionnaires and their status emails to our own mailbox; sign-up also sends one verification email to our own mailbox. `answer-reuse` ends by rejecting its three questionnaires and archiving the vendor. After a failed check these suites still clean up and print a `CLEANUP` line for what is left. A cancelled or timed-out run cleans up nothing: then remove the partner in Settings and reject the open questionnaires by hand, and write the workspace's vendor standard again if it only holds "Synthetic" requirements |
| `paid-companies` | staging only, manual | Suite `paid-companies` of Post-release QA, on `deploy/staging`: signs in to the two made-up companies that stay on a paid plan, `E2E Paid Enterprise` and `E2E Paid Partner` (`lib/paidCompanies.mjs`). Other suites sign in with `paidCompanyLogin` and `signInPaidCompany` (`lib/paidCompaniesRound.mjs`). Connect the partner to `E2E Paid Enterprise`, not to the regression workspace, which stays on Free. The plan is set by an operator, not by this suite. The suite also proves the features that follow the plan: Reports (`staging-paid-reports.spec.mjs`) and custom questionnaires (`staging-paid-questionnaires.spec.mjs`, which writes one questionnaire in `E2E Paid Enterprise` and removes it again; each run adds two versions and two journal entries there). `staging-paid-questionnaire-send.spec.mjs` walks the whole round there: it writes a questionnaire, sends it alone to a new made-up vendor, answers and submits as the vendor, reads the answers as the company and removes the questionnaire. Then it rejects the assessment and archives the vendor, so each run leaves one archived vendor with one decided assessment in `E2E Paid Enterprise`. A failed run tries the same clean-up and prints a `CLEANUP` or note line; what it could not close stays until the next run or an operator. | Only with `create_companies=yes`, once: one account, company and verification email to our own mailbox each. The companies stay. Each run: one assessment invitation and the app's status emails about that assessment, to our own mailbox (`E2E_MAIL_TO`) |

The #124 summary separates workflow and hosted app SHAs. Automated completion is
not #124 acceptance: provider and inbox receipt, the received invitation link,
stored verdicts for the two exact upload generations, current-run durable audit,
and cleanup require separate private evidence. The test enters the matching portal
path in an isolated browser context; it does not read the inbox. Collect terminal
mail/scan and audit evidence before cleanup. Never use public Actions output to
transfer invite links or raw fixture IDs. A blocked or partial attempt is not a
reason to resend or delete fixtures from another run. Step 13 checks the final
decision in the actual Print / Save as PDF window and renders a PDF in memory.
It does not save or publish the packet.

**Bundle isolation** reads the inlined `VITE_FIREBASE_*` values in every chunk, in any quote style
including backtick template literals, and strips a trailing `\r\n`. A bare `guardentra-staging` or
`guardentra-7f582` string is not a failure: the source names both on purpose. See `lib/bundle.mjs`
and its unit tests (`npm run test:unit`).

## Page speed

- `perf/lighthouse-check.mjs` loads the home and sign-in pages as a throttled phone and as a desktop
  (Lighthouse, median of 3) and compares them with `perf/budgets.json`. GET only, no sign-in.
  On every PR it runs against the build served on the runner and fails over budget (`.github/workflows/perf.yml`).
  After a release it runs against the released site and reports only (`perf` job in `post-release-qa.yml`).
  `perf/` is its own package (`cd perf && npm ci`), so Lighthouse is not installed in the jobs that hold staging credentials.
- `scripts/load-test.mjs` is a small bounded load check: at most 5 users, 60 s and 10 requests/s, redirects not followed.
  **Staging or loopback only.** Production is refused in code (`lib/perfBudget.mjs`), whatever is passed.
- The signed-in regression prints how long each page took until its heading was visible (record only).

## When it runs

These suites are stages 4-7 of the [per-change QA path](../docs/release/PER_CHANGE_QA.md). The emulator flows in `tests/local` also run 3 times on every PR that touches the app, in `flaky-check.yml`.


- **After every staging promote**: `promote-staging` in `ci.yml` pushes `deploy/staging`, which starts
  `.github/workflows/post-release-qa.yml`. It waits for staging `/api/health` to report the pushed SHA
  (up to 45 min), then runs smoke and regression. Results are in the run's summary.
- **After a prod rollout**: run the workflow by hand with target `prod` and the released SHA, or from the PC:

```powershell
cd C:\Users\Admin\repos\guardentra\e2e
.\Run-PostReleaseQa.ps1 -Target prod -ExpectSha <40-char sha>
.\Run-PostReleaseQa.ps1 -Target staging -Suite all     # prompts for the synthetic staging admin
```

## Safety rules built in

- Only three hosts are allowed (`lib/targets.mjs`): staging, `guardentra.com`, and loopback. Anything else stops before a browser starts.
- Prod is read-only. The signed-in suite refuses to load for prod, the workflow skips it for prod, and the PowerShell runner refuses it.
- Traces and videos are off everywhere, because they record typed passwords and the repo is public.
  Smoke failure screenshots (signed-out pages) are kept 7 days. Signed-in runs upload nothing.
- Credentials exist only as `staging-e2e` environment secrets (`E2E_ADMIN_EMAIL`, `E2E_ADMIN_PASSWORD`). The regression job stays off until repo variable `E2E_REGRESSION_ENABLED` is `true`.
  Without them the regression tests show as SKIPPED, never as passed.

## Checking the suites locally

```bash
npm run build && NODE_ENV=production APP_ENV=production GOOGLE_CLOUD_PROJECT=demo-guardentra-local \
  FIREBASE_STORAGE_BUCKET=demo-guardentra-local.appspot.com node dist/server.cjs &
cd e2e && npm ci && E2E_TARGET=local E2E_LOCAL_PROJECT=demo-guardentra-local npx playwright test --project=smoke
```
