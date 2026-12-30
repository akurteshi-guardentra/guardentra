import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import { findDocId, getDocFields, putDocFields, setStringFields } from '../../lib/emulatorAdmin.mjs';

// Reports page: analytics and the executive report (PDF). The price list sells it
// from the Business plan up. Emulators only; never a cloud target.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'Synthetic-Pass-123!';
const run = Date.now().toString(36);
const email = `reports-${run}@example.test`;
const riskyVendor = `Risky Hosting ${run}`;
const quietVendor = `Quiet Payroll ${run}`;
const DAY = 86_400_000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const shots = process.env.REPORTS_SHOTS || '';
const str = (stringValue) => ({ stringValue });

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
  await page.getByRole('button', { name: 'Add vendor' }).first().click();
  const form = page.locator('form').filter({ hasText: 'Add Vendor' });
  await form.locator('input[name="name"]').fill(name);
  await form.locator('input[name="primaryContactName"]').fill('Synthetic Contact');
  await form.locator('input[name="primaryContactEmail"]').fill(`contact-${run}@example.test`);
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden({ timeout: 30_000 });
}

let orgId = '';

test('T1 a workspace on a smaller plan sees what reports are, not the numbers', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create one' }).click();
  await page.getByPlaceholder('Full Name').fill('Synthetic Buyer');
  await page.getByLabel('Company name').fill('Synthetic Company');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create Account' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });

  await addVendor(page, riskyVendor);
  await addVendor(page, quietVendor);
  const riskyId = await findDocId('vendors', 'name', riskyVendor);
  const quietId = await findDocId('vendors', 'name', quietVendor);
  expect(riskyId && quietId).toBeTruthy();
  orgId = (await getDocFields(`vendors/${riskyId}`)).organizationId;

  // What a finished review and a late questionnaire leave behind.
  await setStringFields(`vendors/${riskyId}`, { residualRiskLevel: 'High', criticality: 'Critical' });
  await putDocFields(`assessments/reports_done_${run}`, {
    organizationId: str(orgId), vendorId: str(riskyId), vendorName: str(riskyVendor), status: str('Completed'),
    frameworks: { arrayValue: { values: [str('soc2')] } },
    sentAt: str(ago(20)), dueAt: str(ago(6)), completedAt: str(ago(12)),
    submittedSnapshot: { mapValue: { fields: { submittedAt: str(ago(15)) } } },
    decisionOutcome: str('conditional'), decidedAt: str(ago(12)), portalOpen: { booleanValue: false },
  });
  await putDocFields(`assessments/reports_late_${run}`, {
    organizationId: str(orgId), vendorId: str(quietId), vendorName: str(quietVendor), status: str('Sent'),
    frameworks: { arrayValue: { values: [str('soc2')] } },
    sentAt: str(ago(30)), dueAt: str(ago(5)), portalOpen: { booleanValue: true },
  });

  await page.goto('/dashboard');
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Reports' }).click();
  await expect(page).toHaveURL(/\/executive-reports/);
  await expect(page.getByRole('heading', { level: 1, name: 'Reports' })).toBeVisible();
  await expect(page.getByTestId('reports-plan-notice')).toContainText('Reports come with the Business plan');
  await expect(page.getByTestId('reports-coverage')).toHaveCount(0);
  await expect(page.getByTestId('reports-download-pdf')).toHaveCount(0);
  await shot(page, '1-smaller-plan');
});

test('T2 a Business workspace sees the numbers and downloads the report and the data', async ({ page }) => {
  await setStringFields(`organizations/${orgId}`, { planId: 'business', subscriptionStatus: 'active' });
  await signIn(page);
  await page.goto('/executive-reports');

  await expect(page.getByTestId('reports-coverage')).toHaveText('50%');
  await expect(page.getByTestId('reports-high-risk')).toHaveText('1');
  await expect(page.getByTestId('reports-time-to-answer')).toHaveText('5 days');
  await expect(page.getByTestId('reports-time-to-decide')).toHaveText('3 days');
  await expect(page.getByTestId('reports-summary')).toContainText('1 of 2 active vendors have a recorded review result (50%).');
  await expect(page.getByTestId('reports-open')).toContainText(quietVendor);
  await expect(page.getByTestId('reports-open')).toContainText('5 days late');
  await expect(page.getByTestId('reports-high-risk-list')).toContainText(riskyVendor);
  await expect(page.getByTestId('reports-outcomes')).toContainText('Approved with conditions');
  await shot(page, '2-reports');

  await page.getByRole('button', { name: 'Last 12 months' }).click();
  await expect(page.getByTestId('reports-period')).toContainText('Compared with the 365 days before.');
  await page.getByText('Show the numbers as a table').click();
  await expect(page.getByTestId('reports-trend-table').getByRole('row')).toHaveCount(13);
  await shot(page, '3-twelve-months');

  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByTestId('reports-download-pdf').click()]);
  expect(pdf.suggestedFilename()).toMatch(/^guardentra-vendor-risk-report-12m-\d{4}-\d{2}-\d{2}\.pdf$/);
  const pdfBytes = await readFile(await pdf.path());
  expect(pdfBytes.subarray(0, 5).toString()).toBe('%PDF-');
  if (shots) await pdf.saveAs(`${shots}/executive-report.pdf`);
  await expect(page.getByText('Report downloaded.')).toBeVisible();

  const [csv] = await Promise.all([page.waitForEvent('download'), page.getByTestId('reports-download-csv').click()]);
  expect(csv.suggestedFilename()).toMatch(/^guardentra-vendor-data-\d{4}-\d{2}-\d{2}\.csv$/);
  const csvText = (await readFile(await csv.path())).toString();
  expect(csvText).toContain('Vendor,Category,Importance,Status,Review result');
  expect(csvText).toContain(riskyVendor);
});

test('T3 on a phone nothing sticks out sideways', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await signIn(page);
  await page.goto('/executive-reports');
  await expect(page.getByTestId('reports-coverage')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await shot(page, '4-phone');
});

test('T4 when the connection drops, the page says so instead of showing remembered numbers, and one "Try again" brings them back', async ({ page }) => {
  // The first-visit quick guide opens over the page after a moment; it is not what this test is about.
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  await signIn(page);
  await page.goto('/executive-reports');
  await expect(page.getByTestId('reports-coverage')).toBeVisible();
  // The numbers are now in the tab's memory. Leave the page, lose the database, come back.
  const menu = page.getByRole('navigation', { name: 'Main navigation' });
  await menu.getByRole('link', { name: 'Dashboard' }).click();
  await expect(page.getByTestId('reports-page')).toHaveCount(0);
  // The browser itself goes offline, as on a dropped connection: when it comes back the database
  // client is told at once, so the recovery below does not depend on the client's own retry timing.
  await page.context().setOffline(true);
  await menu.getByRole('link', { name: 'Reports' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'could not be loaded' })).toBeVisible({ timeout: 40_000 });
  await expect(page.getByTestId('reports-coverage')).toHaveCount(0);
  await expect(page.getByTestId('reports-download-pdf')).toHaveCount(0);
  await expect(page.getByTestId('reports-download-csv')).toHaveCount(0);

  await page.context().setOffline(false);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('reports-coverage')).toBeVisible({ timeout: 40_000 });
  await expect(page.getByRole('alert').filter({ hasText: 'could not be loaded' })).toHaveCount(0);
});
