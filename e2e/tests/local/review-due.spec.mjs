import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import { findDocId, getDocFields, putDocFields, setStringFields } from '../../lib/emulatorAdmin.mjs';

// Issue #431: when a vendor's next review date has arrived, the customer sees it
// and starts the reassessment in one press. Emulators only; never a cloud target.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'Synthetic-Pass-123!';
const run = Date.now().toString(36);
const email = `review-due-${run}@example.test`;
const dueVendor = `Recheck Co ${run}`;
const laterVendor = `Later Co ${run}`;
const DAY = 86_400_000;
const shots = process.env.REVIEW_DUE_SHOTS || '';

async function shot(page, name) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}

async function signIn(page) {
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
}

async function addVendor(page, name) {
  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Add vendor' }).click();
  const form = page.locator('form').filter({ hasText: 'Add Vendor' });
  await form.locator('input[name="name"]').fill(name);
  await form.locator('input[name="primaryContactName"]').fill('Synthetic Contact');
  await form.locator('input[name="primaryContactEmail"]').fill(`contact-${run}@example.test`);
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden({ timeout: 30_000 });
}

const row = (page, name) => page.getByRole('row').filter({ hasText: name });

test('R1 a vendor whose review date has arrived is marked, filtered and listed on the overview', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create one' }).click();
  await page.getByPlaceholder('Full Name').fill('Synthetic Buyer');
  await page.getByLabel('Company name').fill('Synthetic Company');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create Account' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });

  await addVendor(page, dueVendor);
  await addVendor(page, laterVendor);
  const dueId = await findDocId('vendors', 'name', dueVendor);
  const laterId = await findDocId('vendors', 'name', laterVendor);
  expect(dueId && laterId).toBeTruthy();
  await setStringFields(`vendors/${dueId}`, { nextReviewAt: new Date(Date.now() - 3 * DAY).toISOString() });
  await setStringFields(`vendors/${laterId}`, { nextReviewAt: new Date(Date.now() + 200 * DAY).toISOString() });

  await page.goto('/vendors');
  const due = row(page, dueVendor);
  await expect(due).toHaveAttribute('data-review-state', 'due');
  await expect(due).toContainText('Review due');
  // The mark and the action sit in columns that stay on screen without sideways scrolling.
  await due.getByRole('button', { name: dueVendor, exact: true }).scrollIntoViewIfNeeded();
  await expect(due.getByText('Review due')).toBeInViewport();
  await expect(due.getByRole('link', { name: `Start the review of ${dueVendor}` })).toBeInViewport();
  await expect(row(page, laterVendor)).toHaveAttribute('data-review-state', 'none');
  await expect(row(page, laterVendor).getByRole('link', { name: `Assess ${laterVendor}` })).toBeVisible();
  await shot(page, '1-vendor-list');

  await page.getByRole('button', { name: 'Review due', exact: true }).click();
  await expect(page).toHaveURL(/review=due/);
  await expect(row(page, dueVendor)).toBeVisible();
  await expect(row(page, laterVendor)).toHaveCount(0);
  await shot(page, '2-quick-view');

  // The address alone gives the same list: this is where the reminder email links.
  await page.goto('/vendors?review=due');
  await expect(row(page, dueVendor)).toBeVisible();
  await expect(row(page, laterVendor)).toHaveCount(0);

  await page.goto('/dashboard');
  const item = page.getByTestId('dashboard-attention').getByRole('link').filter({ hasText: dueVendor });
  await expect(item).toContainText('Review due. The review date was');
  await expect(item).toHaveAttribute('href', `/assessments/new?vendorId=${dueId}`);
  await shot(page, '3-overview');
});

test('R2 "Start review" opens the new assessment with the vendor chosen; once sent, the vendor is no longer due', async ({ page }) => {
  // The choices stored at the last triage: the new review must start from them.
  const dueId = await findDocId('vendors', 'name', dueVendor);
  const vendor = await getDocFields(`vendors/${dueId}`);
  const str = (stringValue) => ({ stringValue });
  await putDocFields(`vendor_triage/${dueId}`, {
    organizationId: str(vendor.organizationId),
    vendorId: str(dueId),
    tier: str('Standard'),
    reviewCadence: str('annual'),
    frameworks: { arrayValue: { values: [str('iso27001')] } },
    completedAt: str(new Date(Date.now() - 400 * DAY).toISOString()),
  });

  await signIn(page);
  await page.goto('/vendors');
  await row(page, dueVendor).getByRole('link', { name: `Start the review of ${dueVendor}` }).click();
  await page.waitForURL(/\/assessments\/new\?vendorId=/);
  await expect(page.getByText('Selected vendor')).toBeVisible();
  await expect(page.getByText(dueVendor).first()).toBeVisible();
  await shot(page, '4-start-review');

  await page.getByRole('button', { name: 'Preview questionnaire' }).click();
  await page.getByRole('button', { name: 'Continue to Send' }).click();
  const [created] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/org/assessment-create') && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Send assessment', exact: true }).click(),
  ]);
  expect(created.status(), await created.text()).toBe(200);
  await page.waitForURL(/\/assessments\?/);
  const assessment = await getDocFields(`assessments/${(await created.json()).assessmentId}`);
  const sent = (assessment.frameworks?.arrayValue?.values || []).map((v) => v.stringValue);
  expect(sent, 'the stored triage frameworks, not the form defaults').toEqual(['iso27001']);

  await page.goto('/vendors');
  await expect(row(page, dueVendor)).toHaveAttribute('data-review-state', 'none');
  await expect(row(page, dueVendor)).not.toContainText('Review due');
  await page.goto('/vendors?review=due');
  await expect(row(page, dueVendor)).toHaveCount(0);
  await page.goto('/dashboard');
  await expect(page.getByTestId('dashboard-attention').getByRole('link').filter({ hasText: 'Review due.' })).toHaveCount(0);
  await shot(page, '5-after-sending');
});
