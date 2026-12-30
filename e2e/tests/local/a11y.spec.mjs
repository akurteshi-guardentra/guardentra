import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';

// Automated accessibility gate for the live screens (WCAG 2.1 A/AA rules that axe
// can decide on its own). Runs only against the app on the Firebase emulators.
// It does not replace a keyboard and screen-reader pass; it stops regressions of
// the machine-checkable basics: page language, names on controls, labels on fields.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');
test.describe.configure({ mode: 'serial' });

const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const PASSWORD = 'Synthetic-Pass-123!';
const email = `a11y-${Date.now().toString(36)}@example.test`;

async function blockingViolations(page) {
  await page.evaluate(axeSource);
  const violations = await page.evaluate(async () => {
    const result = await window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
    });
    return result.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id} (${v.impact}) x${v.nodes.length}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
  });
  return violations;
}

async function expectAccessible(page, label) {
  // Let entrance animations and first data loads settle so axe sees final colors.
  // (Firestore keeps a stream open, so the network never goes idle.)
  await page.waitForTimeout(1200);
  expect(await blockingViolations(page), `${label}: serious or critical accessibility violations`).toEqual([]);
}

test('A1 public pages have no serious accessibility violations', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page).toHaveTitle(/Guardentra/);
  await expectAccessible(page, 'landing');

  // Pricing is public: a signed-out visitor sees prices without being sent to sign in.
  await page.goto('/pricing');
  await expect(page.getByRole('heading', { level: 1, name: 'Published prices. No sales call to see them.' })).toBeVisible();
  await expect(page).toHaveTitle('Pricing | Guardentra');
  await expect(page.getByText('$499', { exact: true })).toBeVisible();
  await expectAccessible(page, 'public pricing');

  // An address with no page says so, instead of showing a sign-in form for it.
  await page.goto('/security');
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  await expect(page).toHaveTitle('Page not found | Guardentra');
  await expect(page).toHaveURL(/\/security$/);
  await expectAccessible(page, 'public page not found');
  // A real page still leads a signed-out visitor to sign in.
  await page.goto('/vendors');
  await expect(page).toHaveURL(/\/login$/);

  await page.goto('/login');
  await expect(page).toHaveTitle('Sign in | Guardentra');
  await expectAccessible(page, 'login');
});

test('A2 signed-in pages have no serious accessibility violations and distinct titles', async ({ page }) => {
  // Signup, nine page scans and two dialogs: give slow machines headroom.
  test.setTimeout(240_000);
  // Keep the first-visit quick guide closed; it has its own check below.
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create one' }).click();
  await page.getByPlaceholder('Full Name').fill('Synthetic Accessibility');
  await page.getByLabel('Company name').fill('Synthetic Company');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create Account' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });

  const pages = [
    ['/dashboard', 'Dashboard'],
    ['/vendors', 'Vendors'],
    ['/assessments', 'Assessments'],
    ['/assessments/new', 'New assessment'],
    ['/assessments/triage', 'Risk triage'],
    ['/audit-readiness', 'Audit Lab'],
    ['/settings', 'Settings'],
    ['/pricing', 'Pricing'],
    ['/docs', 'Product guide'],
  ];
  for (const [path, title] of pages) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page, `${path} tab title`).toHaveTitle(`${title} | Guardentra`);
    await expectAccessible(page, path);
  }

  // Settings has a section menu that moves focus to the chosen section.
  await page.goto('/settings');
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: 'Team members' }).click();
  await expect(page.locator('#team')).toBeFocused();
  await expect(page.getByLabel('NIST CSF', { exact: true })).toBeVisible();

  // An unknown address says so instead of silently showing the dashboard.
  await page.goto('/no-such-page');
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  await page.goto('/settings/no-such-page');
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  await expect(page).not.toHaveTitle(/Settings/);
  await expectAccessible(page, 'page not found');

  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Add vendor' }).first().click();
  await expect(page.getByLabel('Name', { exact: true })).toBeVisible();
  await expectAccessible(page, 'add vendor dialog');
  // The dialog is a real modal: named, focus inside it, Escape closes it.
  const addDialog = page.getByRole('dialog', { name: 'Add Vendor' });
  await expect(addDialog).toBeVisible();
  await expect(page.getByLabel('Name', { exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(addDialog).toBeHidden();

  await page.getByRole('button', { name: 'Open quick guide' }).click();
  await expect(page.getByRole('dialog', { name: 'Quick guide' })).toBeVisible();
  await expectAccessible(page, 'quick guide');
});

test('A3 phone navigation drawer keeps hidden content out of reach', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });

  // "inert" takes a subtree out of the tab order and the accessibility tree.
  const nav = page.getByRole('navigation', { name: 'Main navigation', includeHidden: true });
  await expect(nav).toBeAttached();
  const inert = (selector) => page.evaluate((sel) => Boolean(document.querySelector(sel)?.closest('[inert]')), selector);
  const NAV = 'nav[aria-label="Main navigation"]';

  // Closed drawer: its links are not reachable; the page is.
  await expect.poll(() => inert(NAV)).toBe(true);
  expect(await inert('main')).toBe(false);

  // Open drawer: focus moves into it and the page behind is inert.
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await expect(page.getByRole('button', { name: 'Close navigation' })).toBeFocused();
  expect(await inert(NAV)).toBe(false);
  expect(await inert('main')).toBe(true);
  await expectAccessible(page, 'phone drawer');

  // Escape closes it and returns focus to the menu button.
  await page.keyboard.press('Escape');
  await expect.poll(() => inert(NAV)).toBe(true);
  expect(await inert('main')).toBe(false);
  await expect(page.getByRole('button', { name: 'Open navigation' })).toBeFocused();
  await context.close();
});

test('A3b phone bar opens the main pages and vendor filters stay closed until asked for', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 640 } });
  const page = await context.newPage();
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });

  const bar = page.getByRole('navigation', { name: 'Main pages' });
  const links = bar.getByRole('link');
  await expect(links).toHaveText(['Dashboard', 'Vendors', 'Assessments', 'Audit Lab', 'Settings']);
  await expect(bar.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');
  for (const link of await links.all()) {
    const box = await link.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeGreaterThanOrEqual(0);
    // Browsers place boxes in 1/64 px steps, so the last one can end at 320.02.
    expect(box.x + box.width).toBeLessThan(320.5);
  }

  await bar.getByRole('link', { name: 'Vendors' }).click();
  await page.waitForURL(/\/vendors/);
  await expect(bar.getByRole('link', { name: 'Vendors' })).toHaveAttribute('aria-current', 'page');

  const toggle = page.getByTestId('vendor-filters-toggle');
  const risk = page.locator('#vendor-filters').getByRole('combobox').first();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(risk).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(risk).toBeVisible();
  await expectAccessible(page, 'phone vendors with filters open');

  // The end of the page scrolls clear of the bar.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const gap = await page.evaluate(() => {
    const last = document.querySelector('main').lastElementChild.getBoundingClientRect().bottom;
    return document.querySelector('[data-testid="phone-tab-bar"]').getBoundingClientRect().top - last;
  });
  expect(gap).toBeGreaterThan(-0.5);
  await context.close();
});

test('A4 phone Assessments shows cards and does not scroll sideways', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });

  for (const path of ['/assessments', '/vendors', '/dashboard', '/settings']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForTimeout(800);
    // Page content scrolls inside <main>, so measure it as well as the document.
    const overflow = await page.evaluate(() => {
      const doc = document.documentElement;
      const main = document.querySelector('main');
      return Math.max(doc.scrollWidth - doc.clientWidth, main ? main.scrollWidth - main.clientWidth : 0);
    });
    expect(overflow, `${path} sideways overflow in px`).toBeLessThanOrEqual(1);
  }
  await page.goto('/assessments');
  await expect(page.getByTestId('assessment-cards')).toBeVisible();
  await expect(page.locator('table')).toHaveCount(0);
  await expectAccessible(page, 'phone assessments');
  await context.close();
});

test('A5 the first-visit guide waits while another dialog is open', async ({ browser }) => {
  // No guardentra_guide_seen flag: this is a first visit.
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });

  // Stand-in for a form the person opened straight away (Add vendor, Invite, ...).
  await page.evaluate(() => {
    const el = document.createElement('div');
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Stand-in dialog');
    el.id = 'stand-in-dialog';
    document.body.appendChild(el);
  });
  const guide = page.getByRole('dialog', { name: 'Quick guide' });
  await page.waitForTimeout(4_000);
  await expect(guide).toHaveCount(0);

  // Once that dialog closes, the guide opens, and only once.
  await page.evaluate(() => document.getElementById('stand-in-dialog')?.remove());
  await expect(guide).toBeVisible({ timeout: 5_000 });
  await page.keyboard.press('Escape');
  await expect(guide).toHaveCount(0);
  await page.waitForTimeout(2_500);
  await expect(guide).toHaveCount(0);
  await context.close();
});

test('A6 the vendor list sorts by column and keeps the view in the address', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });

  await page.goto('/vendors?sort=risk&dir=desc');
  const riskHeader = page.getByRole('columnheader', { name: 'Risk' });
  await expect(riskHeader).toHaveAttribute('aria-sort', 'descending');

  // First press on another column sorts it ascending and the address follows.
  await page.getByRole('button', { name: 'Vendor', exact: true }).click();
  await expect(page.getByRole('columnheader', { name: 'Vendor', exact: true })).toHaveAttribute('aria-sort', 'ascending');
  await expect(page).toHaveURL(/\/vendors\?sort=name$/);
  await expect(riskHeader).not.toHaveAttribute('aria-sort', /.+/);

  // The view survives a reload.
  await page.reload();
  await expect(page.getByRole('columnheader', { name: 'Vendor', exact: true })).toHaveAttribute('aria-sort', 'ascending');
  await expectAccessible(page, 'sorted vendor list');

  // A quick view is a pressed chip, sets its filter in the address, and a
  // second press clears it again while the sort stays.
  const highRisk = page.getByRole('button', { name: 'High risk' });
  await expect(highRisk).toHaveAttribute('aria-pressed', 'false');
  await highRisk.click();
  await expect(highRisk).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/risk=High/);
  await expect(page).toHaveURL(/sort=name/);
  await highRisk.click();
  await expect(highRisk).toHaveAttribute('aria-pressed', 'false');
  await expect(page).toHaveURL(/\/vendors\?sort=name$/);
  await expectAccessible(page, 'vendor list quick views');

  // The filter dropdown is a styled list that works from the keyboard.
  const category = page.getByRole('combobox', { name: 'Category' });
  await category.focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('listbox', { name: 'Category' })).toBeVisible();
  await expectAccessible(page, 'open filter dropdown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(category).toHaveAttribute('data-value', 'Cloud Services');
  await expect(page).toHaveURL(/category=Cloud\+Services/);
});
