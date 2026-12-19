#!/usr/bin/env node
/**
 * Flaky-test gate for pull requests (.github/workflows/flaky-check.yml).
 *
 * Re-runs the tests a change can affect several times and fails when any test gives
 * different results across runs (flaky) or fails in every run (failing). Local only:
 * Vitest, Jest, the e2e/lib unit tests and the emulator browser suite. No cloud
 * project, no credentials, no network targets.
 *
 *   node scripts/flaky-check.mjs plan    --base <sha> [--head <sha>]
 *   node scripts/flaky-check.mjs vitest  --base <sha> [--runs 5] [--full-runs 3]
 *   node scripts/flaky-check.mjs jest    [--runs 3]
 *   node scripts/flaky-check.mjs e2e-unit [--runs 5]
 *   node scripts/flaky-check.mjs browser [--runs 3]   (needs Java + e2e deps + Chromium)
 *
 * `plan` prints which suites the change touches and, in Actions, writes them to
 * GITHUB_OUTPUT. The other commands append a result table to GITHUB_STEP_SUMMARY.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// A change here can affect any Vitest file, so the whole suite is repeated.
const VITEST_GLOBAL = [
  /^package(-lock)?\.json$/,
  /^vite\.config\.[cm]?[jt]s$/,
  /^vitest\.config\.[cm]?[jt]s$/,
  /^tsconfig[^/]*\.json$/,
  /^src\/tests\/vitest\.setup\.[jt]sx?$/,
  /^src\/tests\/fixtures\//,
  /^scripts\/flaky-check\.mjs$/,
  /^\.github\/workflows\/flaky-check\.yml$/,
];
const CODE_FILE = /\.(c|m)?(j|t)sx?$/;
// The app, its rules and the browser harness: anything the emulator browser flows load.
const BROWSER_PATHS = [
  /^src\/(?!tests\/)/,
  /^server\//,
  /^server\.ts$/,
  /^index\.html$/,
  /^public\//,
  /^firestore\.(rules|indexes\.json)$/,
  /^firebase\.json$/,
  /^package(-lock)?\.json$/,
  /^vite\.config\.[cm]?[jt]s$/,
  /^e2e\/(tests\/local|lib)\//,
  /^e2e\/(playwright\.config\.mjs|package(-lock)?\.json)$/,
  /^scripts\/(run-local-[^/]+|local-demo-[^/]+|seed-local-demo-fixtures)\.mjs$/,
  /^scripts\/flaky-check\.mjs$/,
  /^\.github\/workflows\/flaky-check\.yml$/,
];
const JEST_PATHS = [/^app\.test\.js$/, /^jest\.config\.js$/, /^server\//, /^server\.ts$/, /^package(-lock)?\.json$/, /^scripts\/flaky-check\.mjs$/];
const E2E_UNIT_PATHS = [/^e2e\/lib\//, /^e2e\/package(-lock)?\.json$/, /^scripts\/flaky-check\.mjs$/];

const any = (patterns, file) => patterns.some((p) => p.test(file));

const clean = (list) => [...new Set(list.map((f) => f.trim().replace(/\\/g, '/')).filter(Boolean))].sort();

/**
 * Which suites the changed (added/modified/renamed) and deleted repo-relative paths
 * need repeated. Deleting a code file can break any test that imported it, and
 * `vitest related` cannot follow a file that no longer exists, so it repeats the whole suite.
 */
export function planFlakyCheck(changedFiles, deletedFiles = []) {
  const files = clean(changedFiles);
  const deleted = clean(deletedFiles);
  const vitestFull = files.some((f) => any(VITEST_GLOBAL, f)) || deleted.some((f) => CODE_FILE.test(f) && !f.startsWith('e2e/'));
  const vitestFiles = vitestFull ? [] : files.filter((f) => CODE_FILE.test(f) && !f.startsWith('e2e/'));
  const all = [...files, ...deleted];
  return {
    changed: files,
    deleted,
    vitest: vitestFull ? 'full' : vitestFiles.length ? 'related' : 'none',
    vitestFiles,
    jest: all.some((f) => any(JEST_PATHS, f)),
    e2eUnit: all.some((f) => any(E2E_UNIT_PATHS, f)),
    browser: all.some((f) => any(BROWSER_PATHS, f)),
  };
}

const normalize = (status) => {
  if (status === 'passed' || status === 'expected') return 'passed';
  if (status === 'skipped' || status === 'pending' || status === 'todo' || status === 'disabled') return 'skipped';
  if (status === 'flaky') return 'flaky';
  return 'failed';
};

/** Vitest or Jest `--reporter=json` output -> Map(testId -> passed|failed|skipped). */
export function readJestStyleReport(report, cwd = root) {
  const out = new Map();
  for (const suite of report.testResults ?? []) {
    const file = path.relative(cwd, path.resolve(cwd, suite.name)).replace(/\\/g, '/');
    // A file that fails to load reports no tests, so its suite status stands in for them.
    if (!suite.assertionResults?.length) out.set(`${file} :: (file)`, suite.status === 'skipped' ? 'skipped' : normalize(suite.status));
    for (const t of suite.assertionResults ?? []) {
      const name = [...(t.ancestorTitles ?? []), t.title].join(' > ');
      out.set(`${file} :: ${name}`, normalize(t.status));
    }
  }
  return out;
}

/** Playwright `json` reporter output -> Map(testId -> passed|failed|skipped|flaky). */
export function readPlaywrightReport(report) {
  const out = new Map();
  const walk = (suite, titles) => {
    const next = suite.title && !suite.file?.endsWith(suite.title) ? [...titles, suite.title] : titles;
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        const id = `${spec.file ?? suite.file} :: ${[...next, spec.title].join(' > ')} [${t.projectName ?? ''}]`;
        // A retried pass is already a flaky signal, even within one run.
        out.set(id, normalize(t.status));
      }
    }
    for (const child of suite.suites ?? []) walk(child, next);
  };
  for (const suite of report.suites ?? []) walk(suite, []);
  if ((report.errors ?? []).length) out.set('(playwright) :: global errors', 'failed');
  return out;
}

/**
 * Compare repeated runs. Each run is { label, exitCode, results: Map|null }.
 * A test is flaky when its status differs between runs (missing counts as a status),
 * or Playwright marked it flaky. It is failing when it failed in every run.
 */
export function compareRuns(runs) {
  const ids = new Set();
  for (const r of runs) for (const id of r.results?.keys() ?? []) ids.add(id);
  const flaky = [];
  const failing = [];
  for (const id of [...ids].sort()) {
    const statuses = runs.map((r) => (r.results ? r.results.get(id) ?? 'missing' : 'no-report'));
    const ran = statuses.filter((s) => s !== 'skipped');
    if (statuses.includes('flaky') || new Set(ran).size > 1) flaky.push({ id, statuses });
    else if (ran.length && ran.every((s) => s === 'failed')) failing.push({ id, statuses });
  }
  const runErrors = runs
    .filter((r) => !r.results || (r.exitCode !== 0 && ![...r.results.values()].some((s) => s === 'failed' || s === 'flaky')))
    .map((r) => `${r.label}: exit ${r.exitCode}${r.results ? ' with no failed test in its report' : ', no report'}`);
  const skipped = [...ids].filter((id) => runs.every((r) => r.results?.get(id) === 'skipped')).length;
  return { tests: ids.size, skipped, runs: runs.length, flaky, failing, runErrors, ok: !flaky.length && !failing.length && !runErrors.length };
}

export function renderSummary(title, summary, notes = []) {
  const lines = [`### Flaky check: ${title}`, ''];
  lines.push(`${summary.ok ? 'PASS' : 'FAIL'}: ${summary.tests} test(s) x ${summary.runs} run(s); ${summary.flaky.length} flaky, ${summary.failing.length} failing, ${summary.runErrors.length} run error(s); ${summary.skipped ?? 0} skipped in every run (not repeated: emulator-only or opt-in tests).`);
  for (const n of notes) lines.push('', n);
  const table = (name, rows) => {
    if (!rows.length) return;
    lines.push('', `**${name}**`, '', '| Test | Results by run |', '|---|---|');
    for (const r of rows.slice(0, 50)) lines.push(`| \`${r.id.replace(/\|/g, '\\|')}\` | ${r.statuses.join(', ')} |`);
    if (rows.length > 50) lines.push(`| ... ${rows.length - 50} more | |`);
  };
  table('Flaky', summary.flaky);
  table('Failing in every run', summary.failing);
  if (summary.runErrors.length) lines.push('', '**Run errors**', '', ...summary.runErrors.map((e) => `- ${e}`));
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------- CLI

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function count(name, fallback) {
  const n = Number(arg(name, fallback));
  if (!Number.isInteger(n) || n < 2 || n > 20) throw new Error(`--${name} must be an integer from 2 to 20`);
  return n;
}

function gitDiff(base, head) {
  const args = (range) => ['diff', '--name-status', '--no-renames', ...range];
  let r = spawnSync('git', args([`${base}...${head}`]), { cwd: root, encoding: 'utf8' });
  // Merge refs checked out with fetch-depth 2 may have no merge base for `...`; compare trees directly.
  if (r.status !== 0) r = spawnSync('git', args([base, head]), { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git diff failed: ${r.stderr}`);
  const changed = [];
  const deleted = [];
  for (const line of r.stdout.split('\n')) {
    const [status, file] = line.split('\t');
    if (!file) continue;
    (status === 'D' ? deleted : changed).push(file);
  }
  return { changed, deleted };
}

function changedFiles() {
  const base = arg('base');
  const head = arg('head', 'HEAD');
  const ref = /^(?!-)[\w./~^-]+$/;
  if (!base || !ref.test(base) || !ref.test(head)) throw new Error('--base <ref> is required (and --head, if given, must be a ref)');
  return gitDiff(base, head);
}

function writeSummary(text) {
  process.stdout.write(text);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n');
}

function run(cmd, args, opts = {}) {
  console.log(`\n$ ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', ...opts });
  return r.error ? 1 : r.status ?? 1;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

const tmp = () => fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'flaky-check-'));

function cmdPlan() {
  const plan = (({ changed, deleted }) => planFlakyCheck(changed, deleted))(changedFiles());
  console.log(JSON.stringify({ ...plan, changed: plan.changed.length, deleted: plan.deleted.length }, null, 2));
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(
      process.env.GITHUB_OUTPUT,
      `vitest=${plan.vitest}\njest=${plan.jest}\ne2e_unit=${plan.e2eUnit}\nbrowser=${plan.browser}\n`,
    );
  }
  return 0;
}

function cmdVitest() {
  const plan = (({ changed, deleted }) => planFlakyCheck(changed, deleted))(changedFiles());
  if (plan.vitest === 'none') {
    writeSummary('### Flaky check: Vitest\n\nSKIPPED: no changed or deleted code file.\n');
    return 0;
  }
  const runs = plan.vitest === 'full' ? count('full-runs', 3) : count('runs', 5);
  const dir = tmp();
  const vitest = path.join(root, 'node_modules/vitest/vitest.mjs');
  const results = [];
  for (let i = 1; i <= runs; i++) {
    const out = path.join(dir, `vitest-${i}.json`);
    // Run 1 keeps the normal order; later runs shuffle files and tests with a fixed seed
    // so an order-dependent test shows up and can be replayed with the same seed.
    const order = i === 1 ? [] : ['--sequence.shuffle', `--sequence.seed=${i}`];
    // './' keeps a path that starts with '-' from being read as an option ('--' would end the selection).
    const selection = plan.vitest === 'full' ? ['run'] : ['related', '--run', ...plan.vitestFiles.map((f) => `./${f}`)];
    const code = run(process.execPath, [vitest, ...selection, ...order, '--passWithNoTests', '--reporter=dot', '--reporter=json', `--outputFile=${out}`]);
    const report = readJson(out);
    results.push({ label: `run ${i}${i === 1 ? '' : ` (seed ${i})`}`, exitCode: code, results: report ? readJestStyleReport(report) : null });
  }
  const summary = compareRuns(results);
  const scope = plan.vitest === 'full' ? 'whole suite (a shared config, setup or lockfile changed)' : `tests related to ${plan.vitestFiles.length} changed file(s)`;
  writeSummary(renderSummary('Vitest', summary, [`Scope: ${scope}. Run 1 in normal order, runs 2-${runs} shuffled with seed = run number (replay: \`npx vitest run --sequence.shuffle --sequence.seed=<n>\`).`]));
  return summary.ok ? 0 : 1;
}

function cmdJest() {
  const runs = count('runs', 3);
  const dir = tmp();
  const results = [];
  for (let i = 1; i <= runs; i++) {
    const out = path.join(dir, `jest-${i}.json`);
    const code = run(process.execPath, [path.join(root, 'node_modules/jest/bin/jest.js'), '--runInBand', '--config', 'jest.config.js', '--json', `--outputFile=${out}`], {
      env: { ...process.env, NODE_OPTIONS: '--experimental-vm-modules' },
    });
    const report = readJson(out);
    results.push({ label: `run ${i}`, exitCode: code, results: report ? readJestStyleReport(report) : null });
  }
  const summary = compareRuns(results);
  writeSummary(renderSummary('Jest', summary));
  return summary.ok ? 0 : 1;
}

function cmdE2eUnit() {
  const runs = count('runs', 5);
  const results = [];
  for (let i = 1; i <= runs; i++) {
    const files = fs.readdirSync(path.join(root, 'e2e/lib')).filter((f) => f.endsWith('.test.mjs')).map((f) => `lib/${f}`);
    const code = run(process.execPath, ['--test', ...files], { cwd: path.join(root, 'e2e') });
    // node --test has no stable machine report here; the whole suite is one result per run.
    results.push({ label: `run ${i}`, exitCode: 0, results: new Map([['e2e/lib :: node --test', code === 0 ? 'passed' : 'failed']]) });
  }
  const summary = compareRuns(results);
  writeSummary(renderSummary('e2e/lib unit tests', summary, ['Granularity: whole `node --test` run per repeat.']));
  return summary.ok ? 0 : 1;
}

function cmdBrowser() {
  const runs = count('runs', 3);
  const dir = tmp();
  const report = path.join(root, 'e2e/test-results/results.json');
  const results = [];
  for (let i = 1; i <= runs; i++) {
    fs.rmSync(report, { force: true });
    // A fresh emulator, server and Playwright process each time: state never carries over.
    const code = run('npm', ['run', 'test:browser-local']);
    const json = readJson(report);
    if (json) fs.copyFileSync(report, path.join(dir, `browser-${i}.json`));
    results.push({ label: `run ${i}`, exitCode: code, results: json ? readPlaywrightReport(json) : null });
  }
  const summary = compareRuns(results);
  writeSummary(renderSummary('Emulator browser flows (Playwright, e2e/tests/local)', summary));
  return summary.ok ? 0 : 1;
}

const commands = { plan: cmdPlan, vitest: cmdVitest, jest: cmdJest, 'e2e-unit': cmdE2eUnit, browser: cmdBrowser };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = commands[process.argv[2]];
  if (!cmd) {
    console.error(`Usage: node scripts/flaky-check.mjs <${Object.keys(commands).join('|')}> [options]`);
    process.exit(2);
  }
  try {
    process.exit(cmd());
  } catch (err) {
    console.error(`flaky-check: ${err.message}`);
    process.exit(2);
  }
}
