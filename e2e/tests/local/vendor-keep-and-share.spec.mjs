import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import { emulatorSignIn, getDocFields, markEmailVerified } from '../../lib/emulatorAdmin.mjs';

// Issue #436 B8: a vendor passes the questionnaire to a colleague with their own
// link, both work on it in separate browsers without losing each other's
// answers, and the vendor saves a PDF copy. Emulators only; never a cloud target.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');

const PASSWORD = 'Synthetic-Pass-123!';
const run = Date.now().toString(36);
const email = `keep-share-${run}@example.test`;
const vendorName = `Colleague Vendor ${run}`;
// Set by hand to keep pictures of the run; unset in CI.
const shots = process.env.E2E_KEEP_SHARE_SHOTS || '';
const mapOf = (value) =>
  Object.fromEntries(Object.entries(value?.mapValue?.fields || {}).map(([k, v]) => [k, v.stringValue]));
const stored = async (id, field) => mapOf((await getDocFields(`assessments/${id}`))[field]);
/** Nothing on the vendor's page runs past the side of a phone screen. */
const expectFitsPhone = async (page, step) => {
  const laptop = page.viewportSize();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 740 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), {
        message: `${step} at ${width} px`,
      })
      .toBeLessThanOrEqual(1);
    // Buttons in a strip that scrolls sideways on purpose (the topic tabs) are left out.
    const cutOff = await page.evaluate((limit) => {
      const inScroller = (el) => {
        for (let p = el.parentElement; p; p = p.parentElement) {
          if (/auto|scroll/.test(getComputedStyle(p).overflowX) && p.scrollWidth > p.clientWidth) return true;
        }
        return false;
      };
      return [...document.querySelectorAll('button, a')]
        .filter((el) => el.getClientRects().length && el.getBoundingClientRect().right > limit + 1 && !inScroller(el))
        .map((el) => el.textContent.trim());
    }, width);
    expect(cutOff, `${step} at ${width} px`).toEqual([]);
  }
  await page.setViewportSize(laptop);
};
const shot = async (page, name) => {
  if (shots) await page.screenshot({ path: path.join(shots, name), fullPage: true });
};

test('B8 a colleague answers on the same link and nobody loses answers; the vendor keeps a PDF copy', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const signup = await browser.newContext();
  const signupPage = await signup.newPage();
  await signupPage.goto('/login');
  await signupPage.getByRole('button', { name: 'Create one' }).click();
  await signupPage.getByPlaceholder('Full Name').fill('Synthetic Admin');
  await signupPage.getByLabel('Company name').fill('Synthetic Customer');
  await signupPage.getByPlaceholder('Email Address').fill(email);
  await signupPage.getByPlaceholder('Password').fill(PASSWORD);
  await signupPage.getByRole('button', { name: 'Create Account' }).click();
  await signupPage.waitForURL(/\/dashboard/, { timeout: 45_000 });
  await signup.close();
  // Guardentra only sends an invitation for a verified account, and a vendor can
  // only answer a questionnaire that was sent: verify, then sign in afresh.
  const { uid } = await emulatorSignIn(email, PASSWORD);
  await markEmailVerified(uid);
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });

  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Add vendor' }).click();
  const form = page.locator('form').filter({ hasText: 'Add Vendor' });
  await form.locator('input[name="name"]').fill(vendorName);
  await form.locator('input[name="primaryContactName"]').fill('Synthetic Contact');
  await form.locator('input[name="primaryContactEmail"]').fill(`keep-share-contact-${run}@example.test`);
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden({ timeout: 30_000 });

  await page.goto('/assessments/new');
  await page.getByPlaceholder('Search vendors...').fill(vendorName);
  await page.getByRole('button', { name: new RegExp(vendorName) }).click();
  await expect(page.getByText('Selected vendor')).toBeVisible();
  await page.getByRole('button', { name: 'Preview questionnaire' }).click();
  await page.getByRole('button', { name: 'Continue to Send' }).click();
  const [created] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith('/api/org/assessment-create') && r.request().method() === 'POST',
    ),
    page.getByRole('button', { name: 'Send assessment', exact: true }).click(),
  ]);
  expect(created.status(), await created.text()).toBe(200);
  const assessmentId = String((await created.json()).assessmentId || '');
  expect(assessmentId).not.toBe('');
  const issued = await page.request.post('/api/org/portal-link', {
    data: { assessmentId },
    headers: { Authorization: (await created.request().allHeaders()).authorization || '' },
  });
  expect(issued.status()).toBe(200);
  const vendorLink = new URL(String((await issued.json()).url));
  expect(vendorLink.hash).toMatch(/^#k=/);
  await expect.poll(async () => (await getDocFields(`assessments/${assessmentId}`)).status, { timeout: 30_000 }).toBe('Sent');

  // The vendor, in a clean browser, answers the first question.
  const vendorContext = await browser.newContext({ acceptDownloads: true });
  const vendor = await vendorContext.newPage();
  await vendor.goto(vendorLink.pathname + vendorLink.hash);
  await expect(vendor.getByRole('button', { name: 'Start Questionnaire' })).toBeVisible();
  await expectFitsPhone(vendor, 'welcome');
  await vendor.getByRole('button', { name: 'Start Questionnaire' }).click();
  const firstQuestion = (await vendor.locator('#portal-question').innerText()).trim();
  await expectFitsPhone(vendor, 'question');
  await vendor.getByRole('button', { name: 'Yes', exact: true }).click();
  await expect
    .poll(async () => Object.keys(await stored(assessmentId, 'answers')).length, { timeout: 15_000 })
    .toBe(1);
  await vendor.getByRole('button', { name: 'Next Question' }).click();
  const secondQuestion = (await vendor.locator('#portal-question').innerText()).trim();
  expect(secondQuestion).not.toBe(firstQuestion);

  // "Ask a colleague": the warning comes with the link, and the link names this question.
  await vendor.getByTestId('portal-ask-colleague').click();
  await expect(vendor.getByTestId('portal-colleague-warning')).toContainText('read and change every answer');
  const colleagueLink = new URL(await vendor.getByLabel('Your private link').inputValue());
  expect(colleagueLink.origin).toBe(new URL(vendor.url()).origin);
  expect(colleagueLink.pathname).toBe(vendorLink.pathname);
  expect(colleagueLink.search).toBe('');
  expect(new URLSearchParams(colleagueLink.hash.slice(1)).get('k')).toBe(
    new URLSearchParams(vendorLink.hash.slice(1)).get('k'),
  );
  expect(await vendor.getByTestId('portal-colleague-email').getAttribute('href')).toMatch(/^mailto:\?subject=/);
  await shot(vendor, '1-ask-a-colleague.png');

  // The colleague, in another clean browser, lands on that question and answers it.
  const colleagueContext = await browser.newContext();
  const colleague = await colleagueContext.newPage();
  await colleague.goto(colleagueLink.pathname + colleagueLink.hash);
  await expect(colleague.locator('#portal-question')).toHaveText(secondQuestion);
  await shot(colleague, '2-colleague-lands-on-the-question.png');
  await colleague.getByRole('button', { name: 'No', exact: true }).click();
  // A "No" needs a short explanation; the note box is the only text area on the question.
  await colleague.locator('textarea').first().fill('Answered by a colleague');
  await expect
    .poll(async () => Object.keys(await stored(assessmentId, 'comments')).length, { timeout: 15_000 })
    .toBe(1);

  // Meanwhile the vendor, whose page still shows the second question unanswered,
  // moves on and answers a third. Before this change that save erased the colleague's answer.
  await vendor.getByRole('button', { name: 'Next Question' }).click();
  await vendor.getByRole('button', { name: 'Yes', exact: true }).click();
  await expect
    .poll(async () => Object.keys(await stored(assessmentId, 'answers')).length, { timeout: 15_000 })
    .toBe(3);
  expect(Object.values(await stored(assessmentId, 'answers')).sort()).toEqual(['No', 'Yes', 'Yes']);
  expect(Object.values(await stored(assessmentId, 'comments'))).toEqual(['Answered by a colleague']);

  // Back on the vendor's tab the colleague's answer appears, and the page says so.
  await vendor.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(vendor.getByTestId('portal-answers-from-elsewhere')).toContainText('1 question was updated');
  // The notice names the question, so the vendor can open it before submitting.
  await expect(vendor.getByTestId('portal-answers-from-elsewhere')).toContainText(secondQuestion);
  await vendor.getByTestId('portal-review-step-link').click();
  await expect(vendor.getByTestId('portal-review-step')).toBeVisible();
  await expectFitsPhone(vendor, 'review');
  await shot(vendor, '3-vendor-sees-the-colleagues-answer.png');

  // The vendor's copy is a real PDF with a plain name.
  const [download] = await Promise.all([
    vendor.waitForEvent('download'),
    vendor.getByTestId('portal-download-copy').click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^my-answers-synthetic-customer-\d{4}-\d{2}-\d{2}\.pdf$/);
  const pdf = await readFile(await download.path());
  expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  if (shots) await download.saveAs(path.join(shots, '4-my-answers-example.pdf'));

  await colleagueContext.close();
  await vendorContext.close();
});
