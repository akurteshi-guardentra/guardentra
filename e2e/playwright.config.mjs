import { defineConfig, devices } from '@playwright/test';
import { resolveTarget } from './lib/targets.mjs';

const target = resolveTarget();
const UA = 'GuardEntra-PostRelease-QA (Playwright)';

// The repo is public and CI artifacts can be downloaded by anyone signed in to
// GitHub. Traces and videos record typed values (passwords), so they stay off for
// every project. Screenshots are taken on failure only for the signed-out smoke suite.
export default defineConfig({
  testDir: './tests',
  outputDir: './test-results',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ['list'],
    ['json', { outputFile: 'test-results/results.json' }],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
  ],
  use: {
    baseURL: target.baseURL,
    trace: 'off',
    video: 'off',
    screenshot: 'off',
    launchOptions: process.env.E2E_CHROMIUM_PATH ? { executablePath: process.env.E2E_CHROMIUM_PATH } : {},
  },
  projects: [
    {
      name: 'smoke',
      testDir: './tests/smoke',
      use: { ...devices['Desktop Chrome'], userAgent: UA, screenshot: 'only-on-failure' },
    },
    {
      name: 'regression',
      testDir: './tests/regression',
      use: { ...devices['Desktop Chrome'], userAgent: UA },
    },
    {
      // Sends ONE real email on staging. Manual dispatch only; never retried.
      name: 'mail',
      testDir: './tests/mail',
      retries: 0,
      use: { ...devices['Desktop Chrome'], userAgent: UA },
    },
    {
      // #124 journey. Writes one vendor and sends one invite. Manual dispatch only.
      name: 'journey',
      testDir: './tests/journey',
      retries: 0,
      timeout: 20 * 60 * 1000,
      // Bounded actions: a stuck click or navigation fails its step instead of the whole budget.
      use: { ...devices['Desktop Chrome'], userAgent: UA, actionTimeout: 60_000, navigationTimeout: 90_000 },
    },
    {
      // #481 round after a "Remediate" decision. Same limits as the journey.
      name: 'remediation',
      testDir: './tests/remediation',
      retries: 0,
      timeout: 15 * 60 * 1000,
      use: { ...devices['Desktop Chrome'], userAgent: UA, actionTimeout: 60_000, navigationTimeout: 90_000 },
    },
    {
      // #360 two-step sign-in with the synthetic admin; turns it off again. Manual only.
      name: 'two-step',
      testDir: './tests/two-step',
      retries: 0,
      timeout: 14 * 60 * 1000,
      use: { ...devices['Desktop Chrome'], userAgent: UA, actionTimeout: 45_000, navigationTimeout: 60_000 },
    },
    {
      // Answer reuse (#370), partner workspaces (#354), outside checks (#472), vendor standard (#436 B11). Manual only.
      name: 'switch-on',
      testDir: './tests/switch-on',
      retries: 0,
      timeout: 20 * 60 * 1000,
      use: { ...devices['Desktop Chrome'], userAgent: UA, actionTimeout: 60_000, navigationTimeout: 90_000 },
    },
    {
      // The two made-up companies kept on a paid plan (lib/paidCompanies.mjs). Manual only.
      name: 'paid-companies',
      testDir: './tests/paid-companies',
      retries: 0,
      timeout: 10 * 60 * 1000,
      use: { ...devices['Desktop Chrome'], userAgent: UA, actionTimeout: 45_000, navigationTimeout: 60_000 },
    },
    {
      // Signup, teammate invite and plan limit on the Firebase emulators only
      // (scripts/run-local-browser-tests.mjs). Never runs against a cloud target.
      name: 'emulator-flows',
      testDir: './tests/local',
      retries: 0,
      timeout: 120_000,
      use: { ...devices['Desktop Chrome'], userAgent: UA, actionTimeout: 20_000, navigationTimeout: 60_000 },
    },
    {
      // Look check: pictures of every page, state and screen size plus layout measurements
      // (scripts/run-look-check.mjs). Emulators only; never runs against a cloud target.
      name: 'look-check',
      testDir: './tests/look',
      retries: 0,
      timeout: 15 * 60 * 1000,
      use: { ...devices['Desktop Chrome'], userAgent: UA, actionTimeout: 20_000, navigationTimeout: 60_000 },
    },
    {
      // Every-button check: presses every control on every page and records what happened.
      name: 'button-check',
      testDir: './tests/buttons',
      retries: 0,
      timeout: 60 * 60 * 1000,
      use: { ...devices['Desktop Chrome'], userAgent: UA, actionTimeout: 10_000, navigationTimeout: 60_000 },
    },
    {
      // The same walk with Safari's engine (WebKit), for what iPhone, iPad and Mac
      // Safari users get. Playwright's WebKit build on Linux, not a real Apple device.
      // Keeps Safari's own user agent, so the app sees a Safari browser.
      name: 'look-check-safari',
      testDir: './tests/look',
      retries: 0,
      timeout: 25 * 60 * 1000,
      use: { ...devices['Desktop Safari'], launchOptions: {}, actionTimeout: 20_000, navigationTimeout: 60_000 },
    },
  ],
});
