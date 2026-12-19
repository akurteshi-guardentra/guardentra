import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import {
  emulatorSignIn,
  getDocFields,
  markEmailVerified,
  setIntegerFields,
  verificationEmailsFor,
  waitForProfile,
} from '../../lib/emulatorAdmin.mjs';

// Runs only against the app on the Firebase emulators (scripts/run-local-browser-tests.mjs).
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'Synthetic-Pass-123!';
const run = Date.now().toString(36);
const founderEmail = `founder-${run}@example.test`;
const teammateEmail = `teammate-${run}@example.test`;
let founderOrgId = '';

async function signUp(page, name, email) {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create one' }).click();
  await page.getByPlaceholder('Full Name').fill(name);
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create Account' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
}

test('L1 signup creates a new company workspace with the founder as admin', async ({ page }) => {
  await signUp(page, 'Synthetic Founder', founderEmail);
  await expect(page.getByText('Your Guardentra workspace is ready')).toBeVisible();

  const { uid } = await emulatorSignIn(founderEmail, PASSWORD);
  const profile = await waitForProfile(uid);
  expect(profile.role).toBe('admin');
  founderOrgId = profile.organizationId;

  const org = await getDocFields(`organizations/${founderOrgId}`);
  expect(org).not.toBeNull();
  expect(org.seatCount).toBe(1);
  expect(org.vendorCount).toBe(0);
});

test('L2 an invited teammate signs up into the same company, not a new one', async ({ page, browser }) => {
  expect(founderOrgId, 'L1 must run first').not.toBe('');
  await signInAs(page, founderEmail);
  await page.goto('/settings');
  await page.getByPlaceholder('teammate@company.com').fill(teammateEmail);
  await page.getByRole('button', { name: 'Send Invite' }).click();
  await expect(page.getByText('Invite created.')).toBeVisible();

  // An invite only lets a VERIFIED address join (rules: hasVerifiedEmail), so an
  // unverified signup must not land in the company.
  const context = await browser.newContext();
  const teammatePage = await context.newPage();
  await teammatePage.goto('/login');
  await teammatePage.getByRole('button', { name: 'Create one' }).click();
  await teammatePage.getByPlaceholder('Full Name').fill('Synthetic Teammate');
  await teammatePage.getByPlaceholder('Email Address').fill(teammateEmail);
  await teammatePage.getByPlaceholder('Password').fill(PASSWORD);
  await teammatePage.getByRole('button', { name: 'Create Account' }).click();
  // The app asks them to verify instead of failing or creating a separate company.
  await expect(teammatePage.getByRole('heading', { name: 'Verify your email to join your team' })).toBeVisible({
    timeout: 30_000,
  });
  const { uid } = await emulatorSignIn(teammateEmail, PASSWORD);
  expect(await getDocFields(`users/${uid}`)).toBeNull();
  await expect.poll(async () => (await verificationEmailsFor(teammateEmail)).length).toBeGreaterThan(0);

  // After clicking the verification link, Retry joins the inviting company.
  await markEmailVerified(uid);
  await teammatePage.getByRole('button', { name: 'Retry' }).click();
  const profile = await waitForProfile(uid);
  await teammatePage.waitForURL(/\/dashboard/, { timeout: 45_000 });
  await context.close();
  expect(profile.organizationId).toBe(founderOrgId);
  expect(profile.role).toBe('member');

  await expect
    .poll(async () => (await getDocFields(`organizations/${founderOrgId}`))?.seatCount, { timeout: 20_000 })
    .toBe(2);
});

test('L3 the vendor plan limit is shown and enforced by the server', async ({ page }) => {
  expect(founderOrgId, 'L1 must run first').not.toBe('');
  const { idToken } = await emulatorSignIn(founderEmail, PASSWORD);
  const create = (name) =>
    page.request.post('/api/org/vendor-create', {
      headers: { Authorization: `Bearer ${idToken}` },
      data: { name, category: 'SaaS', criticality: 'Medium', source: 'create' },
    });

  // Below the limit a vendor is created and counted.
  const ok = await create(`Synthetic Vendor ${run}`);
  expect(ok.status(), await ok.text()).toBe(200);
  await expect
    .poll(async () => (await getDocFields(`organizations/${founderOrgId}`))?.vendorCount)
    .toBe(1);

  // Put the company at its limit, then a new vendor is refused.
  const org = await getDocFields(`organizations/${founderOrgId}`);
  const cap = typeof org.vendorCap === 'number' ? org.vendorCap : 25;
  await setIntegerFields(`organizations/${founderOrgId}`, { vendorCount: cap });
  const refused = await create(`Synthetic Over Limit ${run}`);
  expect(refused.status()).toBe(409);
  expect((await refused.json()).code).toBe('vendor_cap_reached');

  await signInAs(page, founderEmail);
  await page.goto('/vendors');
  await expect(page.getByText(/limit reached/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Upgrade plan' })).toBeVisible();
});

async function signInAs(page, email) {
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
}
