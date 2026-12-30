import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import { emulatorSignIn, getDocFields, waitForProfile } from '../../lib/emulatorAdmin.mjs';

// Issue #336: a new customer sends a first assessment without paying, downloads the
// PDF report and meets the Free plan limit. Emulators only; never a cloud target.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'Synthetic-Pass-123!';
const run = Date.now().toString(36);
const email = `first-assessment-${run}@example.test`;
const vendorName = `First Vendor ${run}`;
let orgId = '';
let startedAt = 0;

async function signIn(page) {
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
}

test('F1 a new workspace is on the Free plan and is pointed at its first vendor', async ({ page }) => {
  startedAt = Date.now();
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create one' }).click();
  await page.getByPlaceholder('Full Name').fill('Synthetic Buyer');
  await page.getByLabel('Company name').fill('Synthetic Company');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create Account' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
  await expect(page.getByTestId('add-first-vendor-cta')).toBeVisible();

  const { uid } = await emulatorSignIn(email, PASSWORD);
  orgId = (await waitForProfile(uid)).organizationId;

  await page.goto('/settings');
  const note = page.getByTestId('free-plan-note');
  await expect(note).toBeVisible();
  await expect(note).toContainText('The Free plan covers 5 vendors and 3 seats');
  await expect(page.getByText('0 / 5', { exact: true })).toBeVisible();

  await page.goto('/pricing');
  const free = page.getByTestId('pricing-free-plan');
  await expect(free).toContainText('$0');
  await expect(free).toContainText('Up to 5 vendors');
  // A workspace on the Free plan sees that card marked as its own (the note reads
  // "Every new workspace starts here" only until the plan is known).
  await expect(free).toContainText('Your current plan');
});

test('F2 the first assessment goes out with a US buyer pack', async ({ page }) => {
  expect(orgId, 'F1 must run first').not.toBe('');
  await signIn(page);
  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Add vendor' }).click();
  const form = page.locator('form').filter({ hasText: 'Add Vendor' });
  await form.locator('input[name="name"]').fill(vendorName);
  await form.locator('input[name="primaryContactName"]').fill('Synthetic Contact');
  await form.locator('input[name="primaryContactEmail"]').fill(`contact-${run}@example.test`);
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden({ timeout: 30_000 });

  // With one vendor and no assessment, the dashboard offers the next step.
  await page.goto('/dashboard');
  await page.getByTestId('send-first-assessment-cta').click();
  await page.waitForURL(/\/assessments\/new/);
  await page.getByPlaceholder('Search vendors...').fill(vendorName);
  await page.getByRole('button', { name: new RegExp(vendorName) }).click();
  await expect(page.getByText('Selected vendor')).toBeVisible();

  const packs = page.getByTestId('us-buyer-packs');
  const baseline = packs.getByRole('button', { name: /US baseline/ });
  const healthcare = packs.getByRole('button', { name: /US healthcare/ });
  // The wizard starts on the US baseline selection.
  await expect(baseline).toHaveAttribute('aria-pressed', 'true');
  await healthcare.click();
  await expect(healthcare).toHaveAttribute('aria-pressed', 'true');
  await expect(baseline).toHaveAttribute('aria-pressed', 'false');
  await expect(healthcare).toContainText(/\d+ unique questions/);

  // #442: an add-on topic is picked on its own tab and rides on top of the buyer pack.
  await page.getByRole('button', { name: 'Add-on topics', exact: true }).click();
  const topic = page.getByRole('button', { name: /^Quantum readiness/ });
  await expect(topic).toContainText('8 questions');
  await topic.click();

  await page.getByRole('button', { name: 'Preview questionnaire' }).click();
  await expect(
    page.getByText('Can you change the cryptographic algorithms in your products without a redesign (crypto-agility)?'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Continue to Send' }).click();

  // On a phone every field of the send step ends inside the screen.
  const laptop = page.viewportSize();
  await page.setViewportSize({ width: 360, height: 740 });
  for (const field of [page.getByLabel('Recipient email'), page.getByLabel(/^Due in/), page.getByRole('combobox', { name: 'Reminder schedule' })]) {
    const box = await field.boundingBox();
    expect(box.x + box.width).toBeLessThan(360.5);
  }
  await page.setViewportSize(laptop);

  const [created] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith('/api/org/assessment-create') && r.request().method() === 'POST',
    ),
    page.getByRole('button', { name: 'Send assessment', exact: true }).click(),
  ]);
  expect(created.status(), await created.text()).toBe(200);
  const assessmentId = String((await created.json()).assessmentId || '');
  expect(assessmentId).not.toBe('');
  await page.waitForURL(/\/assessments\?/);

  const assessment = await getDocFields(`assessments/${assessmentId}`);
  expect(assessment.organizationId).toBe(orgId);
  // getDocFields leaves arrays in Firestore's REST shape.
  const frameworks = (assessment.frameworks?.arrayValue?.values || []).map((v) => v.stringValue);
  expect(frameworks.sort()).toEqual(['hipaa', 'nist_csf_2', 'quantum_readiness', 'soc2']);
  // The topic's first and last question are both stored for the vendor, so the
  // question limit of the plan did not cut the topic.
  const texts = (assessment.questions?.arrayValue?.values || [])
    .map((v) => v.mapValue?.fields?.question?.stringValue || '');
  expect(texts.some((text) => text.startsWith('Do you keep an inventory of where your products and services use public-key cryptography'))).toBe(true);
  expect(texts.some((text) => text.startsWith('Do you plan to move the signing of your software updates and documents to post-quantum signatures'))).toBe(true);

  // #440 on the same assessment, the way the staging journey does it: a new due date
  // from the list, with the email to the vendor switched off.
  const newDay = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
  await page.getByPlaceholder('Search assessments...').fill(vendorName);
  await page.getByRole('button', { name: `Change due date for ${vendorName}` }).click();
  const dueDialog = page.getByTestId('change-due-date-dialog');
  await dueDialog.getByLabel('New due date').fill(newDay);
  await dueDialog.getByRole('checkbox', { name: /Email the new date and the link to the vendor/ }).uncheck();
  const [saved] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/org/assessment-due-date')),
    dueDialog.getByRole('button', { name: 'Save due date' }).click(),
  ]);
  expect(saved.status(), await saved.text()).toBe(200);
  await expect(dueDialog).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: 'No email was sent to the vendor.' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: vendorName })).toContainText(`Due ${newDay}`);

  const seconds = Math.round((Date.now() - startedAt) / 1000);
  console.log(`FIRST-ASSESSMENT signup to sent in ${seconds}s (scripted, emulator)`);
  // Ten minutes is the product target for a person; a script must be far inside it.
  expect(seconds).toBeLessThan(600);
});

test('F3 the PDF vendor report downloads as a real PDF, marked DRAFT before a decision', async ({ page }) => {
  expect(orgId, 'F1 must run first').not.toBe('');
  await signIn(page);
  await page.goto('/assessments');
  await page.getByPlaceholder('Search assessments...').fill(vendorName);
  await page.getByRole('row').filter({ hasText: vendorName }).click();

  const button = page.getByTestId('download-vendor-report');
  await expect(button).toHaveText('Download draft PDF report');
  await expect(page.getByTestId('draft-downloads-note')).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  expect(download.suggestedFilename()).toMatch(
    /^guardentra-vendor-report-first-vendor-[a-z0-9]+-\d{4}-\d{2}-\d{2}\.pdf$/,
  );
  const bytes = await readFile(await download.path());
  expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  expect(bytes.length).toBeGreaterThan(2_000);
  expect(bytes.subarray(-1024).toString('latin1')).toContain('%%EOF');
  await expect(page.getByText('PDF report downloaded.')).toBeVisible();
});

test('F4 the Free plan stops at five vendors, on the server and on screen', async ({ page }) => {
  expect(orgId, 'F1 must run first').not.toBe('');
  const { idToken } = await emulatorSignIn(email, PASSWORD);
  const create = (name) =>
    page.request.post('/api/org/vendor-create', {
      headers: { Authorization: `Bearer ${idToken}` },
      data: { name, category: 'SaaS', criticality: 'Medium', source: 'create' },
    });

  // The stored cap is still the sign-up shape the rules require; Free is applied by the server.
  expect((await getDocFields(`organizations/${orgId}`)).vendorCap).toBe(25);
  for (let n = 2; n <= 5; n += 1) {
    const ok = await create(`Free Plan Vendor ${run}-${n}`);
    expect(ok.status(), await ok.text()).toBe(200);
  }
  await expect.poll(async () => (await getDocFields(`organizations/${orgId}`))?.vendorCount).toBe(5);

  const refused = await create(`Free Plan Vendor ${run}-6`);
  expect(refused.status()).toBe(409);
  const body = await refused.json();
  expect(body.code).toBe('vendor_cap_reached');
  expect(body.error).toBe('Vendor limit reached (5 on Free). Upgrade your plan to add more vendors.');
  expect((await getDocFields(`organizations/${orgId}`)).vendorCount).toBe(5);

  await signIn(page);
  await page.goto('/vendors');
  await expect(page.getByText(/Free · 5 \/ 5 vendors on your plan — limit reached/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Upgrade plan' })).toBeVisible();
});
