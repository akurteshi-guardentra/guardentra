/**
 * Runs the look check (e2e/tests/look) against the app on the Firebase Auth +
 * Firestore emulators, with the same switches on as production. No cloud project, no
 * real accounts, no network egress from the app server (same isolation as
 * run-local-demo.mjs). Pictures and findings go to $LOOK_OUT (default e2e/look-out).
 *
 * Usage (wraps itself in the emulators; `npm run test:look` does the same):
 *   npx firebase emulators:exec --only auth,firestore --project demo-guardentra-local \
 *     "node scripts/run-look-check.mjs [01-walk|02-roles]"
 *
 * LOOK_BROWSER=safari uses Safari's engine (needs `npx playwright install webkit` in e2e/).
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
// The switches production runs with (apphosting.production.yaml), so the pictures show what customers see.
Object.assign(env, {
  VENDOR_ANSWER_REUSE_ENABLED: 'true',
  VITE_FEATURE_VENDOR_ANSWER_REUSE: 'true',
  PARTNER_WORKSPACES_ENABLED: 'true',
  VITE_FEATURE_PARTNER_WORKSPACES: 'true',
  // Reports: on in production for Business and up; pictured here for every plan, because the
  // look check's made-up workspaces are on the Free plan.
  VITE_FEATURE_EXECUTIVE_REPORTS: 'true',
  VITE_FEATURE_REPORTS_ALL_PLANS: 'true',
  VITE_TWO_STEP_SIGN_IN: '1',
  VENDOR_STANDARD_ENABLED: 'true',
  CUSTOM_QUESTIONNAIRES_ENABLED: 'true',
});
// LOOK_SWITCHES=production: only what apphosting.production.yaml has on (LOOK_SWITCHES_OFF = comma list to take out).
if (process.env.LOOK_SWITCHES === 'production') {
  for (const key of (process.env.LOOK_SWITCHES_OFF || 'VENDOR_SIGNALS_ENABLED,VITE_FEATURE_EXECUTIVE_REPORTS,VITE_FEATURE_REPORTS_ALL_PLANS,CUSTOM_QUESTIONNAIRES_ENABLED').split(',')) delete env[key.trim()];
}
const baseURL = `http://127.0.0.1:${env.PORT}`;
// LOOK_BROWSER=safari runs the same walk with Safari's engine (WebKit).
const lookProject = process.env.LOOK_PROJECT || (process.env.LOOK_BROWSER === 'safari' ? 'look-check-safari' : 'look-check');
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
      ['test', '--config', 'playwright.config.mjs', `--project=${lookProject}`, ...process.argv.slice(2)],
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
