import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import {
  emulatorSignIn,
  findDocId,
  getDocFields,
  markEmailVerified,
  passwordResetCodesFor,
  setPasswordWithResetCode,
  waitForProfile,
} from '../../lib/emulatorAdmin.mjs';

// Runs only against the app on the Firebase emulators (scripts/run-local-browser-tests.mjs).
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'Synthetic-Pass-123!';
const NEW_PASSWORD = 'Synthetic-Changed-456!';
const run = Date.now().toString(36);
const adminEmail = `signin-admin-${run}@example.test`;
const teammateEmail = `signin-teammate-${run}@example.test`;

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
});

async function fillSignUp(page, name, email, password) {
  await page.goto('/login?signup=1');
  await page.getByPlaceholder('Full Name').fill(name);
  await page.getByLabel('Company name').fill('Synthetic Sign-in Company');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(password);
  await page.getByRole('button', { name: 'Create Account' }).click();
}

async function fillSignIn(page, email, password) {
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
}

test('P1 the sign-up form refuses an 11-character password and creates no account', async ({ page }) => {
  await fillSignUp(page, 'Synthetic Admin', adminEmail, 'Short-Pass1');
  // The browser marks the field itself (minlength), so nothing is sent.
  const tooShort = await page.getByPlaceholder('Password').evaluate((el) => el.validity.tooShort);
  expect(tooShort).toBe(true);
  await expect(page).toHaveURL(/\/login/);
  await expect(emulatorSignIn(adminEmail, 'Short-Pass1')).rejects.toThrow(/sign-in failed/);

  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create Account' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
});

test('P2 a wrong password and an unknown address get the same answer', async ({ page }) => {
  for (const [email, password] of [
    [adminEmail, 'Not-The-Password-1'],
    [`nobody-${run}@example.test`, PASSWORD],
  ]) {
    await fillSignIn(page, email, password);
    await expect(page.getByRole('alert')).toHaveText('Invalid email or password.');
    await expect(page).toHaveURL(/\/login/);
  }
});

test('P3 "Forgot password?" replaces the password: the old one stops working', async ({ page }) => {
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(adminEmail);
  await page.getByRole('button', { name: 'Forgot password?' }).click();
  await expect(page.getByText(/^Password reset email sent/)).toBeVisible();
  await expect.poll(async () => (await passwordResetCodesFor(adminEmail)).length).toBe(1);
  const [{ oobCode }] = await passwordResetCodesFor(adminEmail);
  await setPasswordWithResetCode(oobCode, NEW_PASSWORD);
  // A reset link works once.
  await expect(setPasswordWithResetCode(oobCode, PASSWORD)).rejects.toThrow(/reset failed/);

  await fillSignIn(page, adminEmail, PASSWORD);
  await expect(page.getByRole('alert')).toHaveText('Invalid email or password.');
  await fillSignIn(page, adminEmail, NEW_PASSWORD);
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
});

test('P4 after "Log out" the workspace pages ask for a sign-in again', async ({ page }) => {
  await fillSignIn(page, adminEmail, NEW_PASSWORD);
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
  await page.getByRole('button', { name: 'Log out' }).click();
  await page.waitForURL((url) => url.pathname === '/', { timeout: 30_000 });
  for (const path of ['/dashboard', '/vendors', '/assessments', '/settings']) {
    await page.goto(path);
    await expect(page, path).toHaveURL(/\/login/);
  }
});

test('P5 an administrator changes a role and removes a teammate, whose old token opens nothing', async ({ page, browser }) => {
  await fillSignIn(page, adminEmail, NEW_PASSWORD);
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
  await page.goto('/settings');
  await page.getByPlaceholder('teammate@company.com').fill(teammateEmail);
  await page.getByRole('button', { name: 'Send Invite' }).click();
  await expect(page.getByText(/Invitation (emailed|saved)/)).toBeVisible();

  const context = await browser.newContext();
  const mate = await context.newPage();
  await mate.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  await fillSignUp(mate, 'Synthetic Teammate', teammateEmail, PASSWORD);
  await expect(mate.getByRole('heading', { name: 'Verify your email to join your team' })).toBeVisible({ timeout: 30_000 });
  const { uid } = await emulatorSignIn(teammateEmail, PASSWORD);
  await markEmailVerified(uid);
  await mate.getByRole('button', { name: 'Retry' }).click();
  const { organizationId } = await waitForProfile(uid);
  await mate.waitForURL(/\/dashboard/, { timeout: 45_000 });

  const members = page.getByTestId('team-member-list');
  const role = members.getByRole('combobox', { name: `Role of ${teammateEmail}` });
  await role.click();
  await page.getByRole('option', { name: 'Admin', exact: true }).click();
  await expect.poll(async () => (await getDocFields(`users/${uid}`))?.role).toBe('admin');
  // Wait for the page too: picking the role it still shows does nothing.
  await expect(role).toHaveText('Admin');
  await role.click();
  await page.getByRole('option', { name: 'Member', exact: true }).click();
  await expect.poll(async () => (await getDocFields(`users/${uid}`))?.role).toBe('member');
  await expect(role).toHaveText('Member');

  // A sign-in token from before the removal is still unexpired; it must open nothing.
  const { idToken } = await emulatorSignIn(teammateEmail, PASSWORD);
  const readSettings = () =>
    page.request.get('/api/org/settings/ai-file-reading', { headers: { Authorization: `Bearer ${idToken}` } });
  expect((await readSettings()).status()).toBe(200);

  await members.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(members.getByText('Remove from this workspace?')).toBeVisible();
  await members.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(members.getByText(teammateEmail)).toHaveCount(0);

  expect([401, 403, 404]).toContain((await readSettings()).status());
  const profile = await getDocFields(`users/${uid}`);
  expect(profile?.organizationId ?? null).not.toBe(organizationId);
  await context.close();
});

test('P6 the addresses of switched-off modules open "Coming later", not the module', async ({ page }) => {
  test.setTimeout(120_000);
  await fillSignIn(page, adminEmail, NEW_PASSWORD);
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
  // Every route behind a switch that is off by default (src/lib/featureFlags.ts).
  for (const path of [
    '/gov-intel', '/trust-intelligence', '/risks', '/compliance', '/incidents', '/devices', '/trust-vault',
    '/contract-negotiator', '/connectors', '/gmail-audit', '/policies', '/policies/draftsman', '/vendors/legacy',
    '/calendar', '/executive-reports', '/health', '/ai-assistant',
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: 'Coming later' }), path).toBeVisible();
  }
});

test('P7 the vendor impact page saves the level and the notes', async ({ page }) => {
  await fillSignIn(page, adminEmail, NEW_PASSWORD);
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
  const vendorName = `Impact Supplier ${run}`;
  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Add vendor' }).first().click();
  const form = page.locator('form').filter({ hasText: 'Add Vendor' });
  await form.locator('input[name="name"]').fill(vendorName);
  await form.locator('input[name="primaryContactName"]').fill('Synthetic Contact');
  await form.locator('input[name="primaryContactEmail"]').fill(`impact-${run}@supplier.example.test`);
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden({ timeout: 30_000 });
  const vendorId = await findDocId('vendors', 'name', vendorName);

  await page.goto(`/vendors/${vendorId}/impact`);
  await page.getByRole('button', { name: 'Critical', exact: true }).click();
  await page.getByLabel('Notes').fill('Synthetic note: holds payroll data.');
  await page.getByRole('button', { name: 'Save impact assessment' }).click();
  await page.waitForURL((url) => url.pathname === '/vendors', { timeout: 30_000 });
  const saved = await getDocFields(`vendors/${vendorId}`);
  expect(saved.impactLevel).toBe('Critical');
  expect(saved.impactNotes).toBe('Synthetic note: holds payroll data.');

  await page.goto(`/vendors/${vendorId}/impact`);
  await expect(page.getByLabel('Notes')).toHaveValue('Synthetic note: holds payroll data.');
});
