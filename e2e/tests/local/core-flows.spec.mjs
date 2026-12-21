import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import { archiveJourneyVendors, tidyJourneyVendors } from '../../lib/journeyVendorCleanup.mjs';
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
let syntheticVendorId = '';

async function signUp(page, name, email) {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create one' }).click();
  await page.getByPlaceholder('Full Name').fill(name);
  await page.getByLabel('Company name').fill('Synthetic Company');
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
  await expect(page.getByText(/Invitation (emailed|saved)/)).toBeVisible();

  // An invite only lets a VERIFIED address join (rules: hasVerifiedEmail), so an
  // unverified signup must not land in the company.
  const context = await browser.newContext();
  const teammatePage = await context.newPage();
  await teammatePage.goto('/login');
  await teammatePage.getByRole('button', { name: 'Create one' }).click();
  await teammatePage.getByPlaceholder('Full Name').fill('Synthetic Teammate');
  await teammatePage.getByLabel('Company name').fill('Synthetic Company');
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
  syntheticVendorId = String((await ok.json()).vendorId || '');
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

test('L3b an administrator changes a vendor contact on the screen; a member is offered no such control', async ({ page, browser }) => {
  expect(syntheticVendorId, 'L3 must run first').not.toBe('');
  const vendorName = `Synthetic Vendor ${run}`;
  const newEmail = `contact-${run}@example.test`;
  // On a desktop the action sits in the row's "More actions" menu.
  const moreActions = (p) => p.getByRole('button', { name: `More actions for ${vendorName}` });
  const changeContact = (p) => p.getByRole('button', { name: 'Change contact', exact: true });

  await signInAs(page, founderEmail);
  await page.goto('/vendors');
  // For an administrator the phone layout's button exists (hidden at this width); the member check below relies on that.
  await expect(page.locator(`[aria-label="Change contact for ${vendorName}"]`)).toHaveCount(1);
  await moreActions(page).click();
  await changeContact(page).click();
  const dialog = page.getByRole('dialog', { name: 'Change contact' });
  await dialog.getByLabel('Contact name').fill('Synthetic Contact');
  await dialog.getByLabel('Contact email').fill(newEmail);
  const [saved] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/org/vendor-contact')),
    dialog.getByRole('button', { name: 'Save contact' }).click(),
  ]);
  expect(saved.status(), await saved.text()).toBe(200);
  await expect(page.getByText(`Contact for ${vendorName} changed to ${newEmail}. Recorded in the activity history.`)).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect
    .poll(async () => (await getDocFields(`vendors/${syntheticVendorId}`))?.primaryContactEmail)
    .toBe(newEmail);

  // A member sees the vendor but not the control, and the server refuses the same request.
  const context = await browser.newContext();
  const memberPage = await context.newPage();
  await signInAs(memberPage, teammateEmail);
  await memberPage.goto('/vendors');
  await expect(memberPage.getByText(vendorName).locator('visible=true').first()).toBeVisible();
  // The member's menu opens (it shows the actions a member has) and does not offer the change.
  await moreActions(memberPage).click();
  await expect(memberPage.getByRole('button', { name: 'Impact assessment', exact: true })).toBeVisible();
  await expect(changeContact(memberPage)).toHaveCount(0);
  // The phone layout has its own button for it; it is in the page but hidden at this width, so look by attribute.
  await expect(memberPage.locator(`[aria-label="Change contact for ${vendorName}"]`)).toHaveCount(0);
  const { idToken } = await emulatorSignIn(teammateEmail, PASSWORD);
  const refused = await memberPage.request.post('/api/org/vendor-contact', {
    headers: { Authorization: `Bearer ${idToken}` },
    data: { vendorId: syntheticVendorId, primaryContactName: 'Member Pick', primaryContactEmail: `member-${run}@example.test` },
  });
  expect(refused.status()).toBe(403);
  // Refused for the role, not for another reason that also answers 403.
  expect((await refused.json()).code).toBe('admin_required');
  expect((await getDocFields(`vendors/${syntheticVendorId}`))?.primaryContactEmail).toBe(newEmail);
  await context.close();
});

test('L4 the journey housekeeping archives only synthetic journey vendors and frees their seats', async ({ page }) => {
  expect(founderOrgId, 'L1 must run first').not.toBe('');
  const { idToken } = await emulatorSignIn(founderEmail, PASSWORD);
  // L3 left the counter at the limit; put it back to the one real vendor.
  await setIntegerFields(`organizations/${founderOrgId}`, { vendorCount: 1 });
  const names = ['E2E Journey 9001-1', 'E2E Journey 9002-1', 'E2E Journey 9003-1'];
  for (const name of names) {
    const made = await page.request.post('/api/org/vendor-create', {
      headers: { Authorization: `Bearer ${idToken}` },
      data: { name, category: 'SaaS', criticality: 'Medium', source: 'create' },
    });
    expect(made.status(), await made.text()).toBe(200);
  }
  const count = async () => (await getDocFields(`organizations/${founderOrgId}`))?.vendorCount;
  await expect.poll(count).toBe(4);

  await signInAs(page, founderEmail);
  // One named vendor (what a run does for its own vendor at the end).
  expect(await archiveJourneyVendors(page, target.baseURL, { exactName: names[2], max: 1 })).toEqual({ archived: 1, kept: 0 });
  await expect.poll(count).toBe(3);
  // Leftovers from earlier runs, bounded.
  expect(await archiveJourneyVendors(page, target.baseURL, { max: 1 })).toEqual({ archived: 1, kept: 0 });
  expect(await archiveJourneyVendors(page, target.baseURL, { max: 12 })).toEqual({ archived: 1, kept: 0 });
  await expect.poll(count).toBe(1);
  // Nothing left to do, and a vendor that is not a journey vendor is refused and untouched.
  expect(await archiveJourneyVendors(page, target.baseURL, { max: 12 })).toEqual({ archived: 0, kept: 0 });
  await expect(archiveJourneyVendors(page, target.baseURL, { exactName: `Synthetic Vendor ${run}`, max: 1 })).rejects.toThrow();
  await expect(archiveJourneyVendors(page, target.baseURL, { exactName: 'E2E Journey Acme', max: 1 })).rejects.toThrow();
  await page.getByPlaceholder('Search vendors...').fill('');
  await expect(page.getByRole('button', { name: `More actions for Synthetic Vendor ${run}`, exact: true })).toBeVisible();
  // The register is still usable for the journey's next step straight after housekeeping.
  await expect(page.getByRole('button', { name: 'Add vendor' })).toBeEnabled();
});

test('L5 the journey housekeeping gives up quietly on a signed-out page', async ({ page }) => {
  test.setTimeout(120_000);
  expect(await tidyJourneyVendors(page, target.baseURL, 'signed out', { max: 1 })).toBeNull();
});

async function signInAs(page, email) {
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
}
