# Per-change QA path

Every change to GuardEntra goes through the same QA stages, every time, and the PR
reports each stage's result. No stage is skipped because a change looks small. A
stage that does not apply (for example the browser flows on a docs-only change) is
reported as `SKIPPED (not affected)` with the reason, never left blank.

Result words: `PASS`, `FAIL`, `SKIPPED (not affected)`, `BLOCKED/NOT RUN` (with the
reason and what it waits on). CI is not deployment evidence: stages 3 to 7 need the
exact environment and commit.

## Stages

| # | Stage | Where it runs | Trigger | Evidence to link in the PR |
|---|---|---|---|---|
| 1 | **CI**: type check, Jest, Vitest, build, Firestore + Storage rules, mail-worker and portal-replay emulator tests, dispatcher suite | `ci.yml` (`verify`, `dispatcher`) | Every PR and every push to `release/**` | The `verify` and `dispatcher` checks on the PR head |
| 2 | **Flaky check**: repeated runs of the tests the change can affect | `flaky-check.yml` (summary check `flaky-check`) | Every PR into `release/**` or `main` | The `Flaky check` run summary (one table per suite) |
| 3 | **Staging rollout** | `promote-staging` in `ci.yml` moves `deploy/staging`; App Hosting rolls out | Merge to the RC with green CI | `promote-staging` job, and staging `/api/health` `sourceSha` equal to the merge commit |
| 4 | **Staging smoke** S1-S12 (read-only) | `post-release-qa.yml`, job `smoke` | Automatic on every `deploy/staging` push | The Post-release QA run for that SHA |
| 5 | **Signed-in regression** R1-R5 (read-only, synthetic staging admin) | `post-release-qa.yml`, job `regression` | Automatic on every `deploy/staging` push | Same run, `regression` job (SKIPPED there is not a pass) |
| 6 | **E2E journey** (#124 no-upload walkthrough) | `post-release-qa.yml`, suite `journey` | Manual dispatch on `deploy/staging` after stage 4-5 pass | The journey run for the same SHA (it writes one synthetic vendor and one invite) |
| 7 | **Prod post-release smoke** (read-only) | `post-release-qa.yml`, target `prod` with the released SHA, or `e2e/Run-PostReleaseQa.ps1 -Target prod` | After every owner-approved prod rollout | The prod run, pinned to the released SHA |

Stages 1 and 2 report on the PR before merge. Stages 3 to 6 report on the PR (a
comment after merge) or in the release issue for a batch. Stage 7 reports in the
release issue (#124 until a new one is named) when prod is rolled.

## Flaky check (stage 2)

`scripts/flaky-check.mjs` picks the suites from the PR's changed files
(merge commit vs. base tip) and repeats them:

| Suite | When | Runs |
|---|---|---|
| Vitest, tests related to the changed files (`vitest related`) | Any changed code file | 5; run 1 in normal order, runs 2-5 shuffled with seed = run number |
| Vitest, whole suite | `package.json`, lockfile, `vite.config.ts`, `tsconfig*.json`, test setup or fixtures, or the gate itself changed, or a code file was deleted | 3, same ordering rule |
| Jest (`app.test.js`, server port contract) | `server/`, `server.ts`, Jest config, lockfile | 3 |
| e2e/lib unit tests (`node --test`) | `e2e/lib/`, e2e package files | 5 |
| Playwright emulator flows (`e2e/tests/local`, L1-L3) | App code (not tests), rules, `index.html`, `public/`, the local harness | 3, each with a fresh emulator, server and browser |

A test **fails the gate** when:
- its result differs between runs (pass in one, fail or missing in another): **flaky**;
- Playwright passed it only on retry: **flaky** (applies to suites with retries; the emulator flows use none);
- it fails in every run: **failing**;
- a run exits non-zero without a failing test, or writes no report: **run error** (fails closed).

Replay a shuffled failure locally with the seed from the summary:
`npx vitest run <file> --sequence.shuffle --sequence.seed=<n>`.
Run the gate locally the same way CI does:

```bash
node scripts/flaky-check.mjs plan   --base origin/release/rc-2026-10-08
node scripts/flaky-check.mjs vitest --base origin/release/rc-2026-10-08
npm run test:browser-local                 # one browser run; the gate repeats it 3 times
```

What to do with a flaky result: fix the test or the race it exposes in the same PR,
or, if it predates the PR, open an issue with the summary row and fix it before the
PR merges. Never skip, retry-until-green, quarantine or delete a test to get the
gate green.

Limits:
- `vitest related` follows imports. A test that reads a source file as text, or
  reaches it only through a runtime path, is not selected; such changes rely on the
  full Vitest run in stage 1. Changing shared config always repeats the whole suite.
- Tests that need an emulator or an opt-in (`describe.skipIf(!FIRESTORE_EMULATOR_HOST)`
  in the mail-worker and portal-replay Firestore tests, the Postgres audit test) are
  skipped in the `unit` job, so they are not repeated. The summary prints how many
  tests were skipped in every run. They still run once in stage 1, as do the Firestore
  and Storage rules tests, which the gate does not repeat either.
- The smoke, regression and journey suites target hosted environments, so they are
  not repeated per PR. Post-release QA uses one retry in CI; Playwright marks a test
  that passed only on retry as `flaky` in that run's report, and a flaky smoke or
  regression test is reported in the PR like a failure.
- Runs on GitHub-hosted runners for a public repo (no billing). No secrets, no
  cloud project, no uploads.

## Making the gate required (owner step)

The workflow runs on every PR as soon as it is on the base branch, but it only
blocks a merge once its check is required. Require the single summary job
`flaky-check` (not `unit` or `browser`: GitHub counts a skipped job as passing, so a
failed `plan` would skip them and merge green; `flaky-check` always runs and fails in
that case). Adding it to the required checks of `release/**` next to `verify` and
`dispatcher` is a branch-protection change and needs the owner's explicit
authorization in the governing issue.

## Not automated yet

- **Journey (stage 6)** is manual because it writes one vendor and sends one real
  invite per run, and cleanup needs a CI identity (an owner IAM decision). Until
  then the person who merges dispatches it once per staging rollout.
- **Prod smoke (stage 7)** is manual because prod rollouts are owner-run. Running
  it on a schedule or after each prod rollout automatically needs the workflow on
  `main` and the owner's OK.
