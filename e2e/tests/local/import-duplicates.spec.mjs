import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import { findDocId } from '../../lib/emulatorAdmin.mjs';

// Issue #436 B10: importing a file warns about rows that look like vendors already
// on the list (or repeat inside the file) and leaves them out by default. Emulators only.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');

const PASSWORD = 'Synthetic-Pass-123!';
const run = Date.now().toString(36);
const shots = process.env.IMPORT_DUP_SHOTS || '';

test('D1 a row that looks like an existing vendor is named and left out; new rows are imported', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create one' }).click();
  await page.getByPlaceholder('Full Name').fill('Synthetic Buyer');
  await page.getByLabel('Company name').fill('Synthetic Company');
  await page.getByPlaceholder('Email Address').fill(`import-dup-${run}@example.test`);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create Account' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });

  const existing = `Orbit Data ${run} Inc.`;
  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Add vendor' }).click();
  const form = page.locator('form').filter({ hasText: 'Add Vendor' });
  await form.locator('input[name="name"]').fill(existing);
  await form.locator('input[name="primaryContactName"]').fill('Synthetic Contact');
  await form.locator('input[name="primaryContactEmail"]').fill(`security-${run}@orbit.example.test`);
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden({ timeout: 30_000 });

  const lookAlike = `ORBIT DATA ${run} LLC`;
  const sameContact = `Orbit Billing ${run}`;
  const fresh = `Fresh Supplier ${run}`;
  const csv = [
    'name,category,criticality,primaryContactName,primaryContactEmail',
    `${lookAlike},Cloud Services,High,,`,
    `${sameContact},Cloud Services,Low,Sam,Security-${run}@orbit.example.test`,
    `${fresh},Data Processing,Medium,Ana,ana-${run}@fresh.example.test`,
    `${fresh},Data Processing,Medium,Ana,ana-${run}@fresh.example.test`,
  ].join('\n');

  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Bulk', exact: true }).click();
  await page.locator('input[type="file"]').setInputFiles({ name: 'vendors.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  const warning = page.getByTestId('bulk-import-duplicates');
  await expect(warning).toContainText('3 rows look like vendors you already have');
  await expect(warning).toContainText(`${lookAlike}: almost the same name as ${existing}, already on your list`);
  await expect(warning).toContainText(`${sameContact}: same contact email as ${existing}, already on your list`);
  await expect(warning).toContainText(`${fresh}: same name as ${fresh}, an earlier row of this file`);
  if (shots) await page.screenshot({ path: `${shots}/1-import-duplicates.png` });

  await page.getByRole('button', { name: 'Import 1 new, skip 3' }).click();
  await expect(page.getByText('Imported 1 vendor(s), skipped 3 possible duplicate(s).')).toBeVisible({ timeout: 30_000 });
  expect(await findDocId('vendors', 'name', fresh)).toBeTruthy();
  expect(await findDocId('vendors', 'name', lookAlike)).toBeNull();
  expect(await findDocId('vendors', 'name', sameContact)).toBeNull();
});
