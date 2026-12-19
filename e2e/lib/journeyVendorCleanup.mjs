/**
 * Housekeeping for the #124 staging journey. Not a journey step and never part of the
 * evidence.
 *
 * Every journey run creates one synthetic vendor named "E2E Journey <run>". The staging
 * test organisation is on the Starter plan (25 vendors), so after enough runs the register
 * is full and step 3 ("Synthetic vendor created") is refused with vendor_cap_reached.
 *
 * These helpers archive synthetic journey vendors through the same Archive action an admin
 * uses in the vendor table. Archiving is reversible and keeps invites, assessments and audit
 * history. The server refuses a vendor that still has an open assessment; those rows are
 * left alone and counted as kept.
 */
import { expect } from '@playwright/test';

const JOURNEY_VENDOR_PREFIX = 'E2E Journey ';

function waitForArchivePost(page, baseURL) {
  const expected = new URL('/api/org/vendor-archive', baseURL).href;
  return page.waitForResponse(
    (response) => response.url() === expected && response.request().method() === 'POST',
    { timeout: 45_000 },
  );
}

/**
 * @param {import('@playwright/test').Page} page signed-in admin page
 * @param {string} baseURL
 * @param {{ exactName?: string, max: number }} options exactName archives that one vendor;
 *   without it, up to `max` vendors named "E2E Journey <digits>" are archived.
 */
export async function archiveJourneyVendors(page, baseURL, { exactName, max }) {
  if (exactName && !exactName.startsWith(JOURNEY_VENDOR_PREFIX)) {
    throw new Error('Only synthetic journey vendors can be archived by the journey.');
  }
  const result = { archived: 0, kept: 0 };
  const onDialog = (dialog) => {
    const ours = dialog.type() === 'confirm' && dialog.message().startsWith(`Archive "${JOURNEY_VENDOR_PREFIX}`);
    (ours ? dialog.accept() : dialog.dismiss()).catch(() => {});
  };
  page.on('dialog', onDialog);
  try {
    await page.goto('/vendors');
    await expect(page.getByRole('heading', { name: 'Vendors', exact: true })).toBeVisible({ timeout: 45_000 });
    const totalVendors = page.getByText('Total Vendors', { exact: true }).locator('xpath=following-sibling::p[1]');
    await expect(totalVendors).toHaveText(/^\d+$/, { timeout: 30_000 });
    await page.getByPlaceholder('Search vendors...').fill(exactName || JOURNEY_VENDOR_PREFIX);
    const menus = exactName
      ? page.getByRole('button', { name: `More actions for ${exactName}`, exact: true })
      : page.getByRole('button', { name: /^More actions for E2E Journey \d[\d-]*$/ });
    for (let i = 0; i < max; i += 1) {
      // Rows the server refused stay in the list; skip past them.
      if ((await menus.count()) <= result.kept) break;
      const menu = menus.nth(result.kept);
      const label = await menu.getAttribute('aria-label');
      await menu.click();
      const [response] = await Promise.all([
        waitForArchivePost(page, baseURL),
        page.getByRole('button', { name: 'Archive vendor', exact: true }).click(),
      ]);
      if (response.ok()) {
        result.archived += 1;
        await expect(page.getByRole('button', { name: label, exact: true })).toHaveCount(0, { timeout: 30_000 });
      } else {
        result.kept += 1;
      }
    }
  } finally {
    page.off('dialog', onDialog);
  }
  return result;
}

/** Best effort: housekeeping must never fail or pass the journey. Logs counts only, no names. */
export async function tidyJourneyVendors(page, baseURL, label, options) {
  try {
    const result = await archiveJourneyVendors(page, baseURL, options);
    console.log(`CLEANUP ${label}: archived=${result.archived} kept=${result.kept}`);
    return result;
  } catch {
    console.log(`CLEANUP ${label}: not completed`);
    return null;
  }
}
