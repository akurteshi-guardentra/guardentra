/**
 * Browser steps for the two features that are switched on per environment:
 * a vendor reusing its earlier answers (#370) and partner workspaces (#354).
 * Staging runs them; they also run unchanged on the emulators. Synthetic data only.
 */
import { expect } from '@playwright/test';
import { FIRST_NOTE, vendorFirstSubmission, vendorLinkPath } from './remediationRound.mjs';

const post = (page, path) =>
  page.waitForResponse(
    (r) => new URL(r.url()).pathname === path && r.request().method() === 'POST',
    { timeout: 45_000 },
  );

export async function addVendor(page, name, contact) {
  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Add vendor' }).click();
  const form = page.locator('form').filter({ hasText: 'Add Vendor' });
  await form.locator('input[name="name"]').fill(name);
  if (contact) {
    await form.locator('input[name="primaryContactName"]').fill('E2E Journey');
    await form.locator('input[name="primaryContactEmail"]').fill(contact);
  }
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden({ timeout: 45_000 });
}

/** Sends one questionnaire and returns the vendor's private link. */
async function sendQuestionnaire(page, vendorName, { reuse }) {
  await page.goto('/assessments/new');
  await page.getByPlaceholder('Search vendors...').fill(vendorName);
  await page.getByRole('button', { name: new RegExp(vendorName) }).click();
  await expect(page.getByText('Selected vendor')).toBeVisible();
  await page.getByRole('button', { name: 'Preview questionnaire' }).click();
  await page.getByRole('button', { name: 'Continue to Send' }).click();
  const choice = page.getByRole('checkbox', { name: /Let this vendor reuse their earlier answers/ });
  await expect(choice).not.toBeChecked();
  if (reuse) await choice.check();
  const [created, notified] = await Promise.all([
    post(page, '/api/org/assessment-create'),
    post(page, '/api/notify/mail'),
    page.getByRole('button', { name: 'Send assessment', exact: true }).click(),
  ]);
  expect(created.status(), 'assessment create').toBe(200);
  // Only a sent assessment can be answered. The emulators queue no email but answer the same.
  expect(notified.status(), 'invite').toBe(200);
  const authorization = (await created.request().allHeaders()).authorization || '';
  return vendorLinkPath(page.request, String((await created.json()).assessmentId), authorization);
}

/**
 * The vendor answers once, then gets the same questionnaire twice more: without the
 * customer's permission nothing is offered; with it, the earlier answer is offered
 * and fills in only when the vendor presses the button.
 */
export async function answerReuseRound({ step, reviewer, newVendorPage, vendorName, contact }) {
  await step('vendor added', () => addVendor(reviewer, vendorName, contact));
  const first = await step('first questionnaire sent', () => sendQuestionnaire(reviewer, vendorName, { reuse: false }));
  await step('vendor submits the first one', async () => vendorFirstSubmission(await newVendorPage(), first));

  const open = async (link) => {
    const page = await newVendorPage();
    const asked = page.waitForResponse(
      (r) => /previous-answers/.test(new URL(r.url()).pathname), { timeout: 45_000 },
    );
    await page.goto(link);
    await page.getByRole('button', { name: 'Start Questionnaire', exact: true }).click();
    expect((await asked).status(), 'earlier answers request').toBe(200);
    return page;
  };
  const hint = (page) => page.getByTestId('previous-answer-hint');
  const note = (page) => page.getByRole('main').locator('h2').locator('..').locator('textarea').first();

  const second = await step('second questionnaire sent without permission', () => sendQuestionnaire(reviewer, vendorName, { reuse: false }));
  await step('without permission no earlier answer is offered', async () => {
    const page = await open(second);
    await expect(note(page)).toBeVisible();
    await page.waitForTimeout(1_500);
    await expect(hint(page)).toHaveCount(0);
  });

  const third = await step('third questionnaire sent with permission', () => sendQuestionnaire(reviewer, vendorName, { reuse: true }));
  await step('with permission the earlier answer is offered, not filled in', async () => {
    const page = await open(third);
    await expect(hint(page)).toBeVisible();
    await expect(hint(page)).toContainText(FIRST_NOTE);
    await expect(note(page)).toHaveValue('');
    await hint(page).getByRole('button', { name: 'Use this answer' }).click();
    await expect(note(page)).toHaveValue(FIRST_NOTE);
  });
}

/** /api/partner answers 30 requests a minute per address, and both companies share one here. */
const LIMITER_WINDOW_MS = 61_000;

export async function signUpCompany(page, { name, company, email, password }) {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create one' }).click();
  await page.getByPlaceholder('Full Name').fill(name);
  await page.getByLabel('Company name').fill(company);
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(password);
  await page.getByRole('button', { name: 'Create Account' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 90_000 });
}

const rowsNamed = (page, vendorName) => page.getByRole('row').filter({ hasText: vendorName });

/**
 * A client asks a partner company, the partner confirms and assigns its person, that person
 * works in the client's vendor list, and removing the partner ends the access.
 *
 * reads 'closed': the Firestore setting system/partner_access is absent, so the client's list
 * must stay empty for the partner. reads 'open': the list shows, and a vendor can be added.
 */
export async function partnerRound({ step, client, partner, partnerCompany, partnerPerson, clientVendor, reads, addedVendor, onAsked }) {
  const code = await step('partner reads its code', async () => {
    await partner.goto('/settings');
    const own = partner.getByTestId('own-partner-code');
    await expect(own).toBeVisible({ timeout: 45_000 });
    return (await own.innerText()).trim();
  });
  await step('client asks, and sees no company name yet', async () => {
    await client.goto('/settings');
    await client.getByLabel('Partner code').fill(code);
    await client.getByRole('button', { name: 'Ask this partner' }).click();
    onAsked(code);
    const row = client.getByTestId('partner-list').getByRole('listitem').filter({ hasText: code });
    await expect(row).toContainText('Waiting for the partner to confirm', { timeout: 30_000 });
    await expect(row).not.toContainText(partnerCompany);
  });
  await step('before the partner confirms it has nothing to work in', async () => {
    await partner.reload();
    await expect(partner.getByTestId('partner-request-list')).toBeVisible({ timeout: 30_000 });
    await expect(partner.getByTestId('client-list')).toHaveCount(0);
    await expect(partner.getByTestId('workspace-bar')).toHaveCount(0);
  });
  await step('partner confirms and assigns its person', async () => {
    await partner.getByTestId('partner-request-list').getByRole('button', { name: /^Confirm / }).click();
    const list = partner.getByTestId('client-list');
    await expect(list).toBeVisible({ timeout: 30_000 });
    await list.getByLabel(/^Team member for /).selectOption({ label: partnerPerson });
    await list.getByRole('button', { name: 'Give access' }).click();
    await expect(list.getByRole('button', { name: `End access for ${partnerPerson}` })).toBeVisible({ timeout: 30_000 });
  });
  await partner.waitForTimeout(LIMITER_WINDOW_MS);
  await step('partner enters the client workspace', async () => {
    await partner.goto('/vendors');
    const bar = partner.getByTestId('workspace-bar');
    await expect(bar).toBeVisible({ timeout: 45_000 });
    await bar.getByLabel('Work in').selectOption({ index: 1 });
    await bar.getByRole('button').click();
    await expect(bar).toContainText('as partner staff', { timeout: 30_000 });
  });
  if (reads === 'closed') {
    await step('with the partner setting off the client list stays closed', async () => {
      await partner.waitForTimeout(8_000);
      await expect(rowsNamed(partner, clientVendor)).toHaveCount(0);
    });
  } else {
    await step('partner sees the client vendor', async () => {
      await partner.getByPlaceholder('Search vendors...').fill(clientVendor);
      await expect(rowsNamed(partner, clientVendor)).toHaveCount(1, { timeout: 45_000 });
    });
    await step('partner adds a vendor for the client, marked as partner staff', async () => {
      await addVendor(partner, addedVendor);
      await client.goto('/vendors');
      await client.getByPlaceholder('Search vendors...').fill(addedVendor);
      await expect(rowsNamed(client, addedVendor)).toHaveCount(1, { timeout: 45_000 });
      await expect(rowsNamed(client, addedVendor)).toContainText('(partner staff)');
    });
  }
  await partner.waitForTimeout(LIMITER_WINDOW_MS);
  await step('client removes the partner, and its access ends', async () => {
    await client.goto('/settings');
    const row = client.getByTestId('partner-list').getByRole('listitem').filter({ hasText: partnerCompany });
    await expect(row).toBeVisible({ timeout: 45_000 });
    await row.getByRole('button', { name: `Remove ${partnerCompany}` }).click();
    await row.getByRole('button', { name: 'Yes, remove' }).click();
    await expect(row).toHaveCount(0, { timeout: 30_000 });
    await partner.goto('/vendors');
    await expect(partner.getByText('as partner staff')).toHaveCount(0, { timeout: 45_000 });
    await expect(partner.getByRole('heading', { name: 'Vendors', exact: true })).toBeVisible();
    await partner.waitForTimeout(3_000);
    await expect(rowsNamed(partner, clientVendor)).toHaveCount(0);
  });
}
