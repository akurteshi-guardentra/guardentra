/**
 * Runs the local browser suite (e2e/tests/local) against the app on the Firebase
 * Auth + Firestore emulators. No cloud project, no real accounts, no network egress
 * from the app server (same isolation as run-local-demo.mjs).
 *
 * Usage (wraps itself in the emulators):
 *   npx firebase emulators:exec --only auth,firestore --project demo-guardentra-local \
 *     "node scripts/run-local-browser-tests.mjs"
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareLocalDemoLaunchEnv } from './run-local-demo.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
  console.error('Run inside `firebase emulators:exec --only auth,firestore --project demo-guardentra-local`.');
  process.exit(2);
}

const env = prepareLocalDemoLaunchEnv({ PATH: process.env.PATH, LANG: process.env.LANG });
// Outside checks (#472) are on for this suite, so their screens are covered.
// The local demo never looks anything up (service.ts offlineCheckDeps): results
// are seeded by the spec, and a check run here ends as "could not be checked".
env.VENDOR_SIGNALS_ENABLED = 'true';
// The workspace's own review workflow (#530) is on for this suite. It writes to the
// emulator only; a workspace that never saves a workflow behaves as before.
env.REVIEW_WORKFLOW_ENABLED = 'true';
// The Reports page is on for this suite (e2e/tests/local/reports.spec.mjs); the plan still decides who sees it.
env.VITE_FEATURE_EXECUTIVE_REPORTS = 'true';
// Partner workspaces and a partner's brand on client reports are on for this suite
// (e2e/tests/local/partner-report-brand.spec.mjs); the partner plan still decides the style.
env.PARTNER_WORKSPACES_ENABLED = 'true';
env.VITE_FEATURE_PARTNER_WORKSPACES = 'true';
env.PARTNER_REPORT_BRANDING_ENABLED = 'true';
const baseURL = `http://127.0.0.1:${env.PORT}`;
// One node process (tsx as an import hook) so stopping it leaves no child behind.
const server = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
  cwd: root,
  env,
  stdio: ['ignore', 'inherit', 'inherit'],
  // Own process group, so the tsx wrapper and its node child stop together.
  detached: true,
});

async function waitForHealth() {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (server.exitCode != null) throw new Error(`server exited ${server.exitCode} before health`);
    try {
      const r = await fetch(`${baseURL}/api/health`);
      if (r.ok && (await r.json()).status === 'ok') return;
    } catch {
      /* booting */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('server health timeout');
}

let code = 1;
try {
  await waitForHealth();
  code = await new Promise((resolve) => {
    const pw = spawn(
      path.join(root, 'e2e/node_modules/.bin/playwright'),
      ['test', '--config', 'playwright.config.mjs', '--project=emulator-flows', ...process.argv.slice(2)],
      {
        cwd: path.join(root, 'e2e'),
        env: {
          ...process.env,
          E2E_TARGET: 'emulator',
          E2E_LOCAL_URL: baseURL,
        },
        stdio: 'inherit',
      },
    );
    pw.on('exit', (c) => resolve(c ?? 1));
  });
} finally {
  const stop = (signal) => {
    try {
      process.kill(-server.pid, signal);
    } catch {
      /* already gone */
    }
  };
  stop('SIGTERM');
  const deadline = Date.now() + 5_000;
  while (server.exitCode == null && server.signalCode == null && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
  }
  if (server.exitCode == null && server.signalCode == null) stop('SIGKILL');
}
process.exit(code);
