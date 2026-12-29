import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import { putDocFields } from '../../lib/emulatorAdmin.mjs';

// Every page a vendor can land on keeps its text and buttons inside their boxes,
// from a small phone to a laptop. The receipt once had buttons wider than its card
// on a laptop, which a check for the page width alone does not see.
// Emulators only; never a cloud target.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');

const run = Date.now().toString(36);
const org = `org-layout-${run}`;
const KEY = 'L'.repeat(43);
const NOW = '2026-12-28T14:20:00.000Z';
const str = (stringValue) => ({ stringValue });
const bool = (booleanValue) => ({ booleanValue });
const map = (fields) => ({ mapValue: { fields } });
const list = (values) => ({ arrayValue: { values } });
const question = (id, category, text) =>
  map({
    id: str(id), controlKey: str(id), category: str(category), question: str(text), type: str('yesno'),
    options: list(['Yes', 'No', 'Partially', 'Not Applicable'].map(str)), required: bool(true),
  });
const base = {
  organizationId: str(org),
  requesterOrgName: str('Donaudampfschifffahrtsgesellschaft International'),
  vendorId: str('v1'),
  vendorName: str('Harbor Logistics Worldwide'),
  status: str('Sent'),
  portalOpen: bool(true),
  createdAt: str(NOW),
  dueAt: str('2027-01-15'),
  questions: list([
    question('q1', 'Company Profile', 'Is there a written security policy that is reviewed every year?'),
    question('q2', 'Access Control', 'Are administrator accounts protected with a second sign-in step?'),
  ]),
  answers: map({}),
};
const answered = map({ q1: str('Yes'), q2: str('Yes') });
const submitted = {
  progressPct: { integerValue: '100' },
  answers: answered,
  completedAt: str(NOW),
  attestations: map({ accuracy: bool(true), authority: bool(true), attestedAt: str(NOW), attestedByName: str('Dana') }),
};
const TOPICS = ['Company Profile', 'Access Control', 'Data Protection', 'Incident Response', 'Business Continuity'];
const PAGES = {
  start: { ready: (page) => page.getByRole('button', { name: 'Start Questionnaire' }), fields: {} },
  question: {
    ready: (page) => page.locator('#portal-question'),
    fields: { status: str('In Progress'), progressPct: { integerValue: '50' }, answers: map({ q1: str('Yes') }) },
  },
  corrections: {
    ready: (page) => page.getByTestId('portal-corrections-asked'),
    fields: { ...submitted, status: str('Under Review'), decisionOutcome: str('remediate') },
  },
  receipt: {
    ready: (page) => page.getByText('Submission received', { exact: true }),
    fields: { ...submitted, status: str('Under Review'), portalOpen: bool(false) },
  },
  closed: {
    ready: (page) => page.getByText('This questionnaire is closed'),
    fields: { status: str('Completed'), portalOpen: bool(false) },
  },
  unavailable: { ready: (page) => page.getByTestId('portal-link-unavailable'), fields: null },
};

/** Text and controls that reach past the side of the page or of the box they stand in. */
const stickingOut = (page) =>
  page.evaluate(() => {
    const found = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth + 1) found.push(`page is ${root.scrollWidth} px wide`);
    const inScroller = (el) => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (p.matches('[class*="overflow-x-auto"]') && p.scrollWidth > p.clientWidth) return true;
      }
      return false;
    };
    for (const el of document.querySelectorAll('button, a, h1, h2, p, li, dt, dd')) {
      if (!el.getClientRects().length || el.closest('.sr-only') || inScroller(el)) continue;
      const box = el.getBoundingClientRect();
      if (box.width <= 1) continue; // there for screen readers only
      const around = el.parentElement.getBoundingClientRect();
      if (box.right > around.right + 1 || box.left < around.left - 1 || el.scrollWidth > el.clientWidth + 1) {
        if (getComputedStyle(el).display !== 'inline') found.push(el.textContent.trim().slice(0, 60));
      }
    }
    return found;
  });

async function openPage(page, id, fields, address) {
  if (fields) {
    await putDocFields(`assessments/${id}`, { ...base, ...fields });
    await putDocFields(`assessment_portal_links/${id}`, {
      organizationId: str(org), key: str(KEY), createdAt: str(NOW), version: { integerValue: '0' },
    });
  }
  // Opening links is limited per address (20 a minute). Each page here comes from its own
  // made-up address, so this spec takes nothing from the other vendor specs' allowance.
  await page.route('**/api/**', (route) =>
    route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': address } }));
  await page.goto(`/portal/${id}#k=${KEY}`);
}

for (const [index, [name, { ready, fields }]] of Object.entries(PAGES).entries()) {
  test(`vendor page "${name}" keeps everything inside its box`, async ({ page }) => {
    await openPage(page, `layout-${name}-${run}`, fields, `10.9.0.${index + 1}`);
    await expect(ready(page)).toBeVisible({ timeout: 45_000 });
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await expect.poll(() => stickingOut(page), { message: `${name} at ${width} px` }).toEqual([]);
    }
  });
}

test('on a phone the row of topics shows the current topic', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  // Everything but the last topic is answered, so the vendor lands on the last one.
  await openPage(page, `layout-topics-${run}`, {
    status: str('In Progress'),
    progressPct: { integerValue: '80' },
    questions: list(TOPICS.map((topic, i) => question(`t${i}`, topic, `Is ${topic} covered?`))),
    answers: map(Object.fromEntries(TOPICS.slice(0, -1).map((_, i) => [`t${i}`, str('Yes')]))),
  }, '10.9.0.20');
  const topics = page.getByLabel('Question topics');
  const current = topics.locator('[aria-current="true"]');
  await expect(current).toContainText('Business Continuity', { timeout: 45_000 });
  await expect(current).toBeInViewport({ ratio: 1 });
  // Going back to the first topic moves the row too ("dispatchEvent" does not scroll by itself, a click would).
  await topics.getByRole('button', { name: /Company Profile/ }).dispatchEvent('click');
  await expect(current).toContainText('Company Profile');
  await expect(current).toBeInViewport({ ratio: 1 });
});

test('the link under the receipt opens the homepage without the address of the private page', async ({ page }) => {
  await openPage(page, `layout-home-${run}`, PAGES.receipt.fields, '10.9.0.21');
  const link = page.getByRole('link', { name: 'Check your own vendors with Guardentra' });
  await expect(link).toBeVisible({ timeout: 45_000 });
  const home = page.waitForRequest((request) => request.isNavigationRequest() && new URL(request.url()).pathname === '/');
  await link.click();
  expect((await (await home).allHeaders()).referer).toBeUndefined();
  await expect(page).toHaveURL(/\/$/);
  expect(await page.evaluate(() => document.referrer)).toBe('');
});
