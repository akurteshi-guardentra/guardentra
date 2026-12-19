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

// Exactly the names the journey itself creates: "E2E Journey <run id>-<attempt>" or a timestamp.
const JOURNEY_VENDOR_NAME = /^E2E Journey \d[\d-]*$/;
const MENU_PREFIX = 'More actions for ';
const ACTION_TIMEOUT = 15_000;

function waitForArchivePost(page, baseURL) {
  const expected = new URL('/api/org/vendor-archive', baseURL).href;
  return page.waitForResponse(
    (response) => response.url() === expected && response.request().method() === 'POST',
    { timeout: 30_000 },
  );
}

function onVendorsPage(page) {
  try {
    return new URL(page.url()).pathname === '/vendors';
  } catch {
    return false;
  }
}

/**
 * @param {import('@playwright/test').Page} page signed-in admin page
 * @param {string} baseURL
 * @param {{ exactName?: string, max: number, budgetMs?: number }} options exactName archives
 *   that one vendor; without it, up to `max` vendors named "E2E Journey <digits>" are archived.
 *   No new row is started after `budgetMs`.
 */
export async function archiveJourneyVendors(page, baseURL, { exactName, max, budgetMs = 120_000, progress }) {
  if (exactName && !JOURNEY_VENDOR_NAME.test(exactName)) {
    throw new Error('Only synthetic journey vendors can be archived by the journey.');
  }
  const result = { archived: 0, kept: 0 };
  // Fixed stage labels only: where the housekeeping was when it stopped (public CI log).
  const at = (stage) => { if (progress) progress.stage = stage; };
  const deadline = Date.now() + budgetMs;
  // Accept only the confirm for the row that was just clicked.
  let confirming = '';
  const onDialog = (dialog) => {
    const ours = confirming !== '' && dialog.type() === 'confirm' && dialog.message().startsWith(`Archive "${confirming}"?`);
    (ours ? dialog.accept() : dialog.dismiss()).catch(() => {});
  };
  page.on('dialog', onDialog);
  try {
    at('open-register');
    const heading = page.getByRole('heading', { name: 'Vendors', exact: true });
    // Reuse a vendor register that is already loaded; a fresh load is one more thing that can fail.
    if (!(onVendorsPage(page) && (await heading.isVisible().catch(() => false)))) {
      await page.goto('/vendors');
    }
    await expect(heading).toBeVisible({ timeout: 45_000 });
    const totalVendors = page.getByText('Total Vendors', { exact: true }).locator('xpath=following-sibling::p[1]');
    await expect(totalVendors).toHaveText(/^\d+$/, { timeout: 30_000 });
    at('search');
    await page.getByPlaceholder('Search vendors...').fill(exactName || 'E2E Journey ', { timeout: ACTION_TIMEOUT });
    const menus = exactName
      ? page.getByRole('button', { name: `${MENU_PREFIX}${exactName}`, exact: true })
      : page.getByRole('button', { name: /^More actions for E2E Journey \d[\d-]*$/ });
    for (let i = 0; i < max && Date.now() < deadline; i += 1) {
      // Rows the server refused (open assessment) stay in the list; skip past them.
      at('find-row');
      if ((await menus.count()) <= result.kept) break;
      const label = await menus.nth(result.kept).getAttribute('aria-label', { timeout: ACTION_TIMEOUT });
      const name = String(label || '').slice(MENU_PREFIX.length);
      if (!String(label || '').startsWith(MENU_PREFIX) || !JOURNEY_VENDOR_NAME.test(name)) break;
      // Click by the label just read, so a live list update cannot shift the target row.
      const menu = page.getByRole('button', { name: label, exact: true });
      at('open-row-menu');
      await menu.click({ timeout: ACTION_TIMEOUT });
      confirming = name;
      at('archive-click');
      const [response] = await Promise.all([
        waitForArchivePost(page, baseURL),
        page.getByRole('button', { name: 'Archive vendor', exact: true }).click({ timeout: ACTION_TIMEOUT }),
      ]);
      confirming = '';
      if (response.ok()) {
        result.archived += 1;
        at('row-gone');
        await expect(menu).toHaveCount(0, { timeout: 30_000 });
      } else if (response.status() === 409) {
        result.kept += 1;
      } else {
        // Rate limit, sign-in or server trouble: stop instead of repeating it on every row.
        result.stopped = response.status();
        break;
      }
    }
    at('done');
  } finally {
    page.off('dialog', onDialog);
  }
  return result;
}

/** Best effort: housekeeping must never fail or pass the journey. Logs counts only, no names. */
export async function tidyJourneyVendors(page, baseURL, label, options) {
  const progress = { stage: 'start' };
  try {
    const result = await archiveJourneyVendors(page, baseURL, { ...options, progress });
    const stopped = result.stopped ? ` stopped=${result.stopped}` : '';
    console.log(`CLEANUP ${label}: archived=${result.archived} kept=${result.kept}${stopped}`);
    return result;
  } catch {
    console.log(`CLEANUP ${label}: not completed at=${progress.stage}`);
    return null;
  }
}
