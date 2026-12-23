import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import { emulatorSignIn, findDocId, getDocFields, markEmailVerified } from '../../lib/emulatorAdmin.mjs';

// Issue #436 B1: send one questionnaire to several vendors from the vendor list,
// then change a due date and email the vendor the new date. Emulators only.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'Synthetic-Pass-123!';
const run = Date.now().toString(36);
const email = `bulk-send-${run}@example.test`;
const first = `Alpha Supply ${run}`;
const second = `Beta Hosting ${run}`;
const noContact = `Gamma Print ${run}`;
const shots = process.env.BULK_SEND_SHOTS || '';

async function shot(page, name) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
}

async function signIn(page) {
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
}

async function addVendor(page, name, contactEmail) {
  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Add vendor' }).click();
  const form = page.locator('form').filter({ hasText: 'Add Vendor' });
  await form.locator('input[name="name"]').fill(name);
  if (contactEmail) {
    await form.locator('input[name="primaryContactName"]').fill('Synthetic Contact');
    await form.locator('input[name="primaryContactEmail"]').fill(contactEmail);
  }
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden({ timeout: 30_000 });
}

const assessmentIdFor = async (vendorName) => {
  const vendorId = await findDocId('vendors', 'name', vendorName);
  return findDocId('assessments', 'vendorId', vendorId);
};

test('B1 one questionnaire goes to every selected vendor that can receive it', async ({ page, browser }) => {
  const signup = await browser.newContext();
  const signupPage = await signup.newPage();
  await signupPage.goto('/login');
  await signupPage.getByRole('button', { name: 'Create one' }).click();
  await signupPage.getByPlaceholder('Full Name').fill('Synthetic Buyer');
  await signupPage.getByLabel('Company name').fill('Synthetic Company');
  await signupPage.getByPlaceholder('Email Address').fill(email);
  await signupPage.getByPlaceholder('Password').fill(PASSWORD);
  await signupPage.getByRole('button', { name: 'Create Account' }).click();
  await signupPage.waitForURL(/\/dashboard/, { timeout: 45_000 });
  await signup.close();

  // Guardentra only sends email for a verified account; verify, then sign in for a session that says so.
  const { uid } = await emulatorSignIn(email, PASSWORD);
  await markEmailVerified(uid);
  await signIn(page);

  await addVendor(page, first, `alpha-${run}@example.test`);
  await addVendor(page, second, `beta-${run}@example.test`);
  await addVendor(page, noContact, '');

  await page.goto('/vendors');
  for (const name of [first, second, noContact]) {
    await page.getByRole('checkbox', { name: `Select ${name}` }).check();
  }
  await page.getByTestId('vendor-selection-bar').getByRole('button', { name: 'Send questionnaire' }).click();
  const dialog = page.getByTestId('bulk-send-dialog');
  await expect(dialog.getByRole('heading', { name: 'Send one questionnaire to 2 vendors' })).toBeVisible();
  await expect(dialog.getByTestId('bulk-send-excluded')).toContainText(noContact);
  await expect(dialog.getByTestId('bulk-send-excluded')).toContainText('No contact email');
  await shot(page, '1-bulk-send-before');

  await dialog.getByRole('button', { name: 'Send to 2 vendors' }).click();
  await expect(dialog.getByRole('status')).toContainText('2 of 2 sent.', { timeout: 60_000 });
  await shot(page, '2-bulk-send-result');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByTestId('vendor-selection-bar')).toHaveCount(0);

  for (const name of [first, second]) {
    const id = await assessmentIdFor(name);
    expect(id, `assessment for ${name}`).toBeTruthy();
    const assessment = await getDocFields(`assessments/${id}`);
    expect(assessment.status).toBe('Sent');
    const mail = await getDocFields(`mail/notify_assessment_invite_${id}`);
    expect(mail, `invitation for ${name}`).toBeTruthy();
  }
  expect(await assessmentIdFor(noContact)).toBeNull();

  // A second bulk send leaves out vendors whose assessment is now under way.
  await page.goto('/vendors');
  await page.getByRole('checkbox', { name: `Select ${first}` }).check();
  await page.getByTestId('vendor-selection-bar').getByRole('button', { name: 'Send questionnaire' }).click();
  await expect(page.getByTestId('bulk-send-excluded')).toContainText('Already has an open assessment');
  await expect(page.getByTestId('bulk-send-dialog').getByRole('button', { name: 'Send to 0 vendors' })).toBeDisabled();
});

test('B1 a new due date is saved, shown, recorded and emailed to the vendor once', async ({ page }) => {
  await signIn(page);
  await page.goto('/assessments');
  const id = await assessmentIdFor(first);
  const before = await getDocFields(`assessments/${id}`);
  const newDay = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
  expect(before.dueDate).not.toBe(newDay);

  await page.getByRole('button', { name: `Change due date for ${first}` }).click();
  const dialog = page.getByTestId('change-due-date-dialog');
  await expect(dialog).toContainText(`alpha-${run}@example.test`);
  await dialog.getByLabel('New due date').fill(newDay);
  await shot(page, '3-change-due-date');
  const [saved] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/org/assessment-due-date')),
    dialog.getByRole('button', { name: 'Save due date' }).click(),
  ]);
  expect(saved.status(), await saved.text()).toBe(200);
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: 'The vendor is being emailed the new date.' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: first })).toContainText(`Due ${newDay}`);
  await shot(page, '4-after-change');

  const after = await getDocFields(`assessments/${id}`);
  expect(after.dueDate).toBe(newDay);
  expect(after.dueAt).toBe(`${newDay}T12:00:00.000Z`);
  expect(after.dueRevision).toBe(1);
  expect(after.status).toBe('Sent');
  const mail = await getDocFields(`mail/notify_assessment_due_changed_${id}_d1`);
  expect(mail, 'new due date email').toBeTruthy();
  const journalId = await findDocId('audit_material_intents', 'envelope.eventType', 'assessment.due_date_changed');
  expect(journalId, 'journal entry').toBeTruthy();

  // The other vendor's assessment is untouched.
  const otherId = await assessmentIdFor(second);
  const other = await getDocFields(`assessments/${otherId}`);
  expect(other.dueRevision).toBeUndefined();
});
