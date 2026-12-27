/**
 * #360 two-step sign-in on staging, with the one synthetic admin: turn it on in
 * Settings, sign in with a password and a code, then turn it off again.
 *
 * The setup key lives only in this process. It is never printed, and no
 * screenshot, trace or report of this run is uploaded. Whatever fails, the last
 * step turns the second step off, because the other suites use the same account.
 */
import { test, expect } from '../../lib/fixtures.mjs';
import { msToNextCode, totpCode } from '../../lib/totp.mjs';

const email = process.env.E2E_ADMIN_EMAIL;
const password = process.env.E2E_ADMIN_PASSWORD;
if (process.env.E2E_TARGET !== 'staging') throw new Error('The two-step check is staging-only.');
// Asked for by name, so missing credentials are a failure and never a silent skip.
if (!email || !password) throw new Error('E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD not configured');

const ON = 'Two-step sign-in is on for your account.';
const OFF = 'Two-step sign-in is off for your account.';

async function typePassword(page) {
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
}

/** A code is accepted once, so every use waits for a new one. */
async function freshCode(page, key) {
  await page.waitForTimeout(msToNextCode());
  return totpCode(key);
}

async function signInWithCode(page, key) {
  await typePassword(page);
  const field = page.getByLabel('Code from your authenticator app');
  await expect(field).toBeVisible({ timeout: 45_000 });
  await field.fill(await freshCode(page, key));
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
}

async function turnOff(page) {
  await page.goto('/settings');
  await expect(page.getByText(ON)).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Turn off', exact: true }).click();
  await expect(page.getByText('Turn off two-step sign-in?')).toBeVisible();
  await page.getByRole('button', { name: 'Turn off', exact: true }).click();
  await expect(page.getByText(OFF)).toBeVisible({ timeout: 30_000 });
}

async function turnOffIfOn(page, key) {
  await typePassword(page);
  const field = page.getByLabel('Code from your authenticator app');
  await expect(field.or(page.getByRole('navigation', { name: 'Main navigation' }))).toBeVisible({ timeout: 45_000 });
  if (!(await field.isVisible())) return; // It was never turned on, or is off already.
  await signInWithCode(page, key);
  await turnOff(page);
}

test('two-step sign-in: turn on, sign in with a code, turn off', async ({ browser }) => {
  let key = '';
  let mayBeOn = false;
  let failure = null;
  const inNewSession = async (work) => {
    const context = await browser.newContext();
    // The first-visit guide would cover the page and catch the clicks.
    await context.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
    try {
      return await work(await context.newPage());
    } finally {
      await context.close();
    }
  };

  try {
    await inNewSession(async (page) => {
      await test.step('1 sign in with the password and turn it on', async () => {
        await typePassword(page);
        await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
        await page.goto('/settings');
        await expect(page.getByText(OFF)).toBeVisible({ timeout: 30_000 });
        await page.getByRole('button', { name: 'Set up an authenticator app' }).click();
        await expect(page.getByRole('img', { name: /QR code to set up two-step sign-in/ })).toBeVisible();
        const address = await page.getByRole('link', { name: 'open the authenticator app' }).getAttribute('href');
        key = new URL(address).searchParams.get('secret') || '';
        const shown = (await page.getByTestId('two-step-key').textContent()).replace(/\s/g, '');
        // Compared as true/false so a failure cannot print the key.
        expect(key.length >= 16 && shown === key, 'the shown key is the key in the QR address').toBe(true);
        const code = totpCode(key);
        mayBeOn = true;
        // Printed first, so a run that is cut off here still says what may be left behind.
        console.log('SECOND_STEP may be on for the synthetic admin until this run prints SECOND_STEP off.');
        await page.getByLabel(/Type the six-digit code/).fill(code);
        await page.getByRole('button', { name: 'Turn on', exact: true }).click();
        await expect(page.getByText(ON)).toBeVisible({ timeout: 30_000 });
      });
    });

    await inNewSession(async (page) => {
      await test.step('2 the password alone does not sign in, and a wrong code is refused', async () => {
        await typePassword(page);
        const field = page.getByLabel('Code from your authenticator app');
        await expect(field).toBeVisible({ timeout: 45_000 });
        await page.goto('/dashboard');
        await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });

        await typePassword(page);
        await expect(field).toBeVisible({ timeout: 45_000 });
        const real = totpCode(key);
        await field.fill(String((Number(real) + 500_000) % 1_000_000).padStart(6, '0'));
        await page.getByRole('button', { name: 'Continue', exact: true }).click();
        await expect(page.getByText(/That code is not right/)).toBeVisible({ timeout: 30_000 });
        await expect(page).toHaveURL(/\/login/);
      });
    });

    await inNewSession(async (page) => {
      await test.step('3 password and code sign in', () => signInWithCode(page, key));
      await test.step('4 turn it off', () => turnOff(page));
    });

    await inNewSession(async (page) => {
      await test.step('5 the password alone signs in again', async () => {
        await typePassword(page);
        await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
      });
    });
    mayBeOn = false;
  } catch (error) {
    failure = error;
  }

  // The other suites use this account, so it must not keep a second step.
  let cleanUpError = null;
  for (let attempt = 1; mayBeOn && attempt <= 2; attempt += 1) {
    try {
      await test.step(`clean up, attempt ${attempt}: turn the second step off`, () => inNewSession((page) => turnOffIfOn(page, key)));
      mayBeOn = false;
    } catch (error) {
      cleanUpError = error;
    }
  }
  if (!mayBeOn) console.log('SECOND_STEP off.');
  if (mayBeOn) {
    console.log('CLEAN_UP_FAILED: the synthetic admin may still have a second step. Remove it with the Admin SDK.');
    if (failure) console.log('The clean-up failed after the first failure, which is reported below.');
  }
  if (failure) throw failure;
  if (mayBeOn) throw cleanUpError;
});
