import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import { findDocId, getDocFields, putDocFields } from '../../lib/emulatorAdmin.mjs';

// Issue #472: outside checks between two reviews. They are shown beside the
// rating and never change it. Emulators only; never a cloud target. The local
// server looks nothing up, so the results a check would bring are seeded here.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'Synthetic-Pass-123!';
const run = Date.now().toString(36);
const email = `outside-checks-${run}@example.test`;
const vendorName = `Watched Co ${run}`;
const shots = process.env.OUTSIDE_CHECKS_SHOTS || '';

async function shot(page, name) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}

/** Plain value to the Firestore REST shape. */
function encode(value) {
  if (value === null) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'number') return { integerValue: String(value) };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encode(v)])) } };
}

const row = (page, name) => page.getByRole('row').filter({ hasText: name });

test('O1 outside checks sit beside the rating: website, results, and what changed', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create one' }).click();
  await page.getByPlaceholder('Full Name').fill('Synthetic Buyer');
  await page.getByLabel('Company name').fill('Synthetic Company');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create Account' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });

  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Add vendor' }).click();
  const form = page.locator('form').filter({ hasText: 'Add Vendor' });
  await form.locator('input[name="name"]').fill(vendorName);
  await form.locator('input[name="primaryContactName"]').fill('Synthetic Contact');
  // A reserved test domain: no website can be taken from it.
  await form.locator('input[name="primaryContactEmail"]').fill(`contact-${run}@example.test`);
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden({ timeout: 30_000 });
  const vendorId = await findDocId('vendors', 'name', vendorName);
  expect(vendorId).toBeTruthy();
  const vendorBefore = await getDocFields(`vendors/${vendorId}`);

  // The list enrols the vendor; with no usable contact domain it says so.
  await page.goto('/vendors');
  const line = row(page, vendorName);
  await expect(line.getByText('Outside checks: no website')).toBeVisible({ timeout: 30_000 });
  // Cells: checkbox, name, contact, rating.
  const ratingBefore = await line.locator('td').nth(3).innerText();
  expect(ratingBefore.trim()).not.toBe('');

  // An administrator adds the website. An inside address is refused by the server.
  await line.getByRole('button', { name: /Outside checks: no website/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('do not change the vendor');
  await shot(page, '1-no-website');
  await dialog.getByRole('button', { name: 'Add website' }).click();
  await dialog.getByLabel('Vendor website').fill('http://169.254.169.254/');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('public website');
  await dialog.getByLabel('Vendor website').fill('https://www.watched-co.com/about');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByTestId('outside-domain')).toHaveText('www.watched-co.com');
  await expect(dialog).toContainText('The first check has not run yet');

  // "Check now" on the local server reaches nothing and must say so plainly.
  await dialog.getByRole('button', { name: 'Check now' }).click();
  await expect(dialog.getByRole('list', { name: 'Outside checks' })).toContainText('Not checked', { timeout: 30_000 });
  await expect(dialog.getByRole('list', { name: 'Outside checks' })).not.toContainText('Needs attention');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(row(page, vendorName).getByText('Outside checks: could not check')).toBeVisible();

  // What a real check would store.
  const stored = await getDocFields(`vendor_signals/${vendorId}`);
  expect(stored.organizationId).toBe(vendorBefore.organizationId);
  const now = new Date().toISOString();
  await putDocFields(`vendor_signals/${vendorId}`, encode({
    organizationId: stored.organizationId,
    vendorId,
    manualDomain: 'www.watched-co.com',
    domain: 'www.watched-co.com',
    domainSource: 'manual',
    checks: [
      { id: 'https', status: 'ok', code: 'valid' },
      { id: 'cert_expiry', status: 'warn', code: 'soon', facts: { daysLeft: 6 } },
      { id: 'hsts', status: 'ok', code: 'present' },
      { id: 'security_txt', status: 'note', code: 'missing' },
      { id: 'spf', status: 'ok', code: 'present' },
      { id: 'dmarc', status: 'note', code: 'monitor_only' },
      { id: 'breach', status: 'alert', code: 'recent', facts: { count: 1, latestTitle: 'Watched Co', latestMonth: 'October 2026' } },
    ],
    changes: [
      { id: 'breach', from: 'ok', to: 'alert', at: now },
      { id: 'cert_expiry', from: 'ok', to: 'warn', at: now },
    ],
    checkedAt: now,
    nextCheckAt: '2099-01-01T00:00:00.000Z',
    claimId: null,
    claimUntil: null,
    createdAt: now,
    updatedAt: now,
  }).mapValue.fields);

  await page.goto('/vendors');
  const chip = row(page, vendorName).getByRole('button', { name: /Outside checks: 2 to look at/ });
  await expect(chip).toBeVisible({ timeout: 30_000 });
  await chip.scrollIntoViewIfNeeded();
  await expect(chip).toBeInViewport();
  // The rating column shows what it showed before any outside check existed.
  expect(await row(page, vendorName).locator('td').nth(3).innerText()).toBe(ratingBefore);
  await shot(page, '2-vendor-list');

  await chip.click();
  const list = page.getByRole('dialog').getByRole('list', { name: 'Outside checks' });
  await expect(list.getByRole('listitem').first()).toContainText('Public breach list');
  await expect(list).toContainText('Watched Co, which happened in October 2026');
  await expect(list).toContainText('The certificate expires in 6 days');
  await expect(page.getByRole('dialog')).toContainText('Public breach list went from “Fine” to “Needs attention”');
  await expect(page.getByRole('dialog').getByRole('link', { name: 'Have I Been Pwned' })).toBeVisible();
  await shot(page, '3-checks');

  // Nothing above wrote to the vendor: rating, risk level and review dates are untouched.
  expect(await getDocFields(`vendors/${vendorId}`)).toEqual(vendorBefore);

  // The row menu offers the same dialog.
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await row(page, vendorName).getByRole('button', { name: `More actions for ${vendorName}` }).click();
  await page.getByRole('button', { name: 'Outside checks', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText(`Outside checks for ${vendorName}`);
});

test('O2 on a phone the state and the dialog fit without sideways scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
  await page.goto('/vendors');
  const chip = page.getByRole('button', { name: new RegExp(`Outside checks: 2 to look at for ${vendorName}`) }).first();
  await expect(chip).toBeVisible({ timeout: 30_000 });
  await chip.click();
  await expect(page.getByRole('dialog').getByRole('list', { name: 'Outside checks' })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await shot(page, '4-phone');
});
