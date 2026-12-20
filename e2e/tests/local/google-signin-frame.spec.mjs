import { devices, expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';

// #329 follow-up: on phones and Safari the Firebase SDK used to load Google's
// hidden sign-in frame during auth start-up on every page, and held back "is
// anyone signed in?" until it arrived. The app now loads that frame only on the
// sign-in screen, in the background (src/lib/deferredPopupResolver.ts).
//
// These checks run the real SDK in the browser with a phone or Safari user
// agent (the SDK decides by user agent) and watch for the frame's loader
// script. They do not prove that real Safari lets the popup through: that needs
// one tap on a real iPhone.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'Synthetic-Pass-123!';
const FRAME_LOADER = /^https:\/\/apis\.google\.com\/js\/api\.js/;

const PROFILES = {
  'iPhone Safari': {
    userAgent: devices['iPhone 13'].userAgent,
    viewport: devices['iPhone 13'].viewport,
    hasTouch: true,
    isMobile: true,
  },
  'Android Chrome': {
    userAgent: devices['Pixel 7'].userAgent,
    viewport: devices['Pixel 7'].viewport,
    hasTouch: true,
    isMobile: true,
  },
  'desktop Safari': {
    userAgent: devices['Desktop Safari'].userAgent,
    viewport: { width: 1280, height: 800 },
  },
};

/** Opens a page that records, and answers locally, every request for the frame loader. */
async function openWatchedPage(browser, profile, storageState, { holdLoader } = {}) {
  const context = await browser.newContext({ ...profile, storageState });
  const page = await context.newPage();
  const loaderRequests = [];
  await context.route(FRAME_LOADER, async (route) => {
    loaderRequests.push(Date.now());
    if (holdLoader) await holdLoader;
    // No egress: an empty script. The SDK then gives up on the frame, quietly.
    await route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
  });
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  return { context, page, loaderRequests };
}

for (const [label, profile] of Object.entries(PROFILES)) {
  test.describe(label, () => {
    let signedInState;

    test(`G1 ${label}: the sign-in screen gets Google sign-in ready in the background`, async ({ browser }) => {
      // Google answers slowly: the loader stays pending until released below.
      let release;
      const holdLoader = new Promise((resolve) => (release = resolve));
      const { context, page, loaderRequests } = await openWatchedPage(browser, profile, undefined, { holdLoader });
      await page.goto('/login');
      // The frame is asked for in the background...
      await expect.poll(() => loaderRequests.length, { timeout: 15_000 }).toBeGreaterThan(0);
      // ...and the email form is usable while Google has still not answered.
      // Before the change this screen stayed on its spinner until the frame
      // arrived. Only the Google button waits, so a tap cannot come too early.
      const google = page.getByRole('button', { name: 'Google' });
      await expect(google).toBeVisible();
      await expect(page.getByPlaceholder('Email Address')).toBeEditable();
      await expect(google).toBeDisabled();
      // It never waits longer than three seconds, even if Google stays silent.
      await expect(google).toBeEnabled({ timeout: 6_000 });
      release();
      await context.close();
    });

    test(`G2 ${label}: a signed-in page never loads the Google sign-in frame`, async ({ browser }) => {
      test.setTimeout(180_000);
      const email = `frame-${label.replace(/\W+/g, '').toLowerCase()}-${Date.now().toString(36)}@example.test`;
      const signup = await openWatchedPage(browser, profile);
      await signup.page.goto('/login');
      await signup.page.getByRole('button', { name: 'Create one' }).click();
      await signup.page.getByPlaceholder('Full Name').fill('Synthetic Frame Check');
      await signup.page.getByLabel('Company name').fill('Synthetic Company');
      await signup.page.getByPlaceholder('Email Address').fill(email);
      await signup.page.getByPlaceholder('Password').fill(PASSWORD);
      await signup.page.getByRole('button', { name: 'Create Account' }).click();
      await signup.page.waitForURL(/\/dashboard/, { timeout: 60_000 });
      signedInState = await signup.context.storageState({ indexedDB: true });
      await signup.context.close();

      // A fresh visit with the saved session, straight to the dashboard.
      const { context, page, loaderRequests } = await openWatchedPage(browser, profile, signedInState);
      await page.goto('/dashboard');
      await expect(page).toHaveURL(/\/dashboard/);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 45_000 });
      // Long enough for the old start-up load to have happened.
      await page.waitForTimeout(3_000);
      expect(loaderRequests, 'requests for the Google sign-in frame on a signed-in page').toEqual([]);
      await context.close();
    });

    test(`G3 ${label}: the public home page never loads the Google sign-in frame`, async ({ browser }) => {
      const { context, page, loaderRequests } = await openWatchedPage(browser, profile);
      await page.goto('/');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.waitForTimeout(3_000);
      expect(loaderRequests, 'requests for the Google sign-in frame on the home page').toEqual([]);
      await context.close();
    });
  });
}
