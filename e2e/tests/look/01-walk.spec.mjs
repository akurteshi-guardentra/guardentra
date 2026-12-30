import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import { emulatorSignIn, markEmailVerified } from '../../lib/emulatorAdmin.mjs';
import { describeOpenPages, failOnHardFindings, lookAt, watchProblems } from '../../lib/lookCheck.mjs';
import { answer, openReview, saveDraft, sendBackOpenReview, vendorLinkPath } from '../../lib/remediationRound.mjs';

// Look check, part 1: public pages, sign-in, a new workspace (empty), the same
// workspace filled, and the vendor's questionnaire from link to receipt.
// Emulators only; made-up data.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'look-check runs only against E2E_TARGET=emulator');
test.describe.configure({ mode: 'serial' });
// The pictures are for a person. The faults a program can judge fail the run here.
// No trace is saved, so a failed test says here what its pages showed.
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus) console.log(`\n[look check] "${testInfo.title}" failed. Open pages:\n${await describeOpenPages()}\n`);
});
test.afterAll(() => failOnHardFindings());

const PASSWORD = 'Synthetic-Pass-123!';
const run = Date.now().toString(36);
const adminEmail = `look-admin-${run}@example.test`;
const LONG = 'Internationale Gesellschaft für Informationssicherheit und Datenschutzberatung mbH & Co. KG (Niederlassung Österreich)';
const vendors = ['Northwind Cloud Hosting', 'Acme Payroll Services', LONG];
let auth = '';
const links = {};

async function signIn(page, email) {
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
}
const h1 = (page) => expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 30_000 });

test('P public pages', async ({ page }) => {
  watchProblems(page);
  for (const [path, name] of [
    ['/', 'home'], ['/pricing', 'pricing'], ['/legal/privacy', 'legal-privacy'], ['/legal/terms', 'legal-terms'],
    ['/legal/security', 'legal-security'], ['/no-such-page', 'not-found'], ['/portal/not-a-real-link', 'vendor-wrong-link'],
  ]) {
    await page.goto(path);
    await page.waitForTimeout(1500);
    await lookAt(page, `public/${name}`, { who: 'visitor' });
  }
});

test('S sign-in pages', async ({ page }) => {
  watchProblems(page);
  await page.goto('/login');
  await lookAt(page, 'sign-in/01-sign-in', { who: 'visitor' });
  await page.getByPlaceholder('Email Address').fill('nobody@example.test');
  await page.getByPlaceholder('Password').fill('wrong-password-123');
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForTimeout(2500);
  await lookAt(page, 'sign-in/02-wrong-password', { who: 'visitor' });
  const forgot = page.getByRole('button', { name: /forgot/i }).or(page.getByRole('link', { name: /forgot/i }));
  if (await forgot.count()) {
    await forgot.first().click();
    await page.waitForTimeout(800);
    await lookAt(page, 'sign-in/03-forgot-password', { who: 'visitor' });
  }
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create one' }).click();
  await lookAt(page, 'sign-in/04-create-account', { who: 'visitor' });
  await page.getByPlaceholder('Full Name').fill('A');
  await page.getByLabel('Company name').fill('B');
  await page.getByPlaceholder('Email Address').fill('not-an-email');
  await page.getByPlaceholder('Password').fill('short');
  await page.getByRole('button', { name: 'Create Account' }).click();
  await page.waitForTimeout(1500);
  await lookAt(page, 'sign-in/05-create-account-errors', { who: 'visitor' });
});

const APP_PAGES = [
  ['/dashboard', 'dashboard'], ['/vendors', 'vendors'], ['/assessments', 'assessments'], ['/assessments/new', 'new-assessment'],
  ['/assessments/triage', 'risk-triage'], ['/audit-readiness', 'audit-lab'], ['/executive-reports', 'reports'], ['/settings', 'settings'], ['/pricing', 'pricing'],
  ['/docs', 'product-guide'], ['/no-such-page', 'not-found'], ['/risks', 'coming-later'],
];

test('E a new workspace, empty, before the email is confirmed', async ({ page }) => {
  watchProblems(page);
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create one' }).click();
  await page.getByPlaceholder('Full Name').fill('Synthetic Admin');
  await page.getByLabel('Company name').fill('Synthetic Customer');
  await page.getByPlaceholder('Email Address').fill(adminEmail);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create Account' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
  await page.waitForTimeout(1500);
  await lookAt(page, 'empty/00-first-visit-guide', { who: 'new admin, email not confirmed' });
  await page.evaluate(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  for (const [i, [path, name]] of APP_PAGES.entries()) {
    await page.goto(path);
    await h1(page);
    await page.waitForTimeout(1200);
    await lookAt(page, `empty/${String(i + 1).padStart(2, '0')}-${name}`, { who: 'new admin, email not confirmed' });
  }
});

test('F fill the workspace: vendors, sent questionnaires, vendor pages', async ({ page, browser }) => {
  watchProblems(page);
  const { uid } = await emulatorSignIn(adminEmail, PASSWORD);
  await markEmailVerified(uid);
  await signIn(page, adminEmail);

  // Add-vendor dialog, empty and with errors.
  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Add vendor' }).first().click();
  await expect(page.getByRole('dialog', { name: 'Add Vendor' })).toBeVisible();
  await lookAt(page, 'dialogs/01-add-vendor', { who: 'admin' });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Add Vendor' })).toBeHidden();

  for (const [i, name] of vendors.entries()) {
    await page.waitForTimeout(1500);
    await page.getByRole('button', { name: 'Add vendor' }).first().click();
    const form = page.locator('form').filter({ hasText: 'Add Vendor' });
    await form.locator('input[name="name"]').fill(name);
    await form.locator('input[name="primaryContactName"]').fill(i === 2 ? 'Dr. Maximiliane-Alexandra von Hohenlohe-Schillingsfürst' : 'Synthetic Contact');
    await form.locator('input[name="primaryContactEmail"]').fill(i === 2 ? `maximiliane.alexandra.von.hohenlohe-schillingsfuerst.${run}@a-very-long-company-domain-name.example.test` : `contact-${i}-${run}@example.test`);
    await form.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(form).toBeHidden({ timeout: 30_000 });
    // A new vendor leads straight to its risk triage.
    await page.waitForURL(/triage/, { timeout: 15_000 }).catch(() => {});
    if (i === 2 && /triage/.test(page.url())) {
      await page.waitForTimeout(800);
      await lookAt(page, 'triage/01-first-question', { who: 'admin' });
      const advance = page.getByRole('button', { name: /^(Next question|Generate recommendation)$/ });
      for (let q = 0; q < 12 && (await advance.count()); q += 1) {
        await page.locator('button.rounded-xl.text-left').last().click();
        const last = (await advance.innerText()).includes('Generate');
        await advance.click();
        await page.waitForTimeout(500);
        if (last) break;
      }
      await page.waitForTimeout(800);
      await lookAt(page, 'triage/02-recommendation', { who: 'admin' });
    }
    await page.goto('/vendors');
    await h1(page);
  }

  // New assessment: every step.
  for (const [i, name] of vendors.entries()) {
    await page.goto('/assessments/new');
    await page.getByPlaceholder('Search vendors...').fill(name.slice(0, 20));
    await page.getByRole('button', { name: new RegExp(name.slice(0, 20)) }).first().click();
    await expect(page.getByText('Selected vendor')).toBeVisible();
    if (i === 2) await lookAt(page, 'new-assessment/01-vendor-chosen', { who: 'admin' });
    await page.getByRole('button', { name: 'Preview questionnaire' }).click();
    await page.waitForTimeout(600);
    if (i === 2) await lookAt(page, 'new-assessment/02-preview', { who: 'admin' });
    await page.getByRole('button', { name: 'Continue to Send' }).click();
    await page.waitForTimeout(600);
    if (i === 2) await lookAt(page, 'new-assessment/03-send', { who: 'admin' });
    const [created] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/org/assessment-create') && r.request().method() === 'POST'),
      page.getByRole('button', { name: 'Send assessment', exact: true }).click(),
    ]);
    expect(created.status(), await created.text()).toBe(200);
    auth = (await created.request().allHeaders()).authorization || '';
    links[name] = await vendorLinkPath(page.request, String((await created.json()).assessmentId), auth);
    await page.waitForTimeout(1500);
    if (i === 2) await lookAt(page, 'new-assessment/04-sent', { who: 'admin' });
  }

  // The vendor's pages, first vendor: every step up to the receipt.
  const vctx = await browser.newContext();
  const v = await vctx.newPage();
  watchProblems(v);
  await v.goto(links[vendors[2]]);
  await expect(v.getByRole('button', { name: 'Start Questionnaire' })).toBeVisible({ timeout: 30_000 });
  await lookAt(v, 'vendor/01-welcome', { who: 'vendor' });
  await v.getByRole('button', { name: 'Start Questionnaire' }).click();
  await v.waitForTimeout(600);
  await lookAt(v, 'vendor/02-question-unanswered', { who: 'vendor' });
  await answer(v, 'No');
  await v.locator('textarea').first().fill(`${'This control is planned for the next quarter and is tracked in our risk register. '.repeat(6)}https://a-very-long-link.example.test/policies/information-security/access-control/version-2026-12-final-approved.pdf`);
  await v.waitForTimeout(800);
  await lookAt(v, 'vendor/03-question-answered-no-with-long-note', { who: 'vendor' });
  if (await v.getByTestId('portal-ask-colleague').count()) {
    await v.getByTestId('portal-ask-colleague').click();
    await v.waitForTimeout(500);
    await lookAt(v, 'vendor/04-ask-a-colleague', { who: 'vendor' });
    await v.keyboard.press('Escape');
    await v.getByTestId('portal-ask-colleague').click().catch(() => {});
  }
  const next = v.getByRole('button', { name: 'Next Question' });
  for (let i = 0; i < 200 && (await next.isVisible()); i += 1) {
    const title = v.getByRole('main').locator('h2').first();
    const previous = await title.innerText();
    await next.click();
    await expect(title).not.toHaveText(previous);
    await answer(v, 'Yes');
  }
  await saveDraft(v);
  await lookAt(v, 'vendor/05-last-question-saved', { who: 'vendor' });
  if (!(await v.getByTestId('portal-review-step').isVisible())) await v.getByTestId('portal-review-step-link').click();
  await v.waitForTimeout(600);
  await lookAt(v, 'vendor/06-review-before-submit', { who: 'vendor' });
  await v.getByRole('checkbox', { name: /answers and evidence provided are accurate/i }).check();
  await v.getByRole('checkbox', { name: /authorized to respond/i }).check();
  await v.getByPlaceholder('Your name').fill('Dr. Maximiliane-Alexandra von Hohenlohe-Schillingsfürst');
  await lookAt(v, 'vendor/07-ready-to-submit', { who: 'vendor' });
  await v.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(v.getByText('Submission received', { exact: true })).toBeVisible({ timeout: 30_000 });
  await lookAt(v, 'vendor/08-submission-received', { who: 'vendor' });
  await v.reload();
  await v.waitForTimeout(2500);
  await lookAt(v, 'vendor/09-link-opened-again-after-submit', { who: 'vendor' });

  // Second vendor: partly answered and left (stays "In progress").
  await v.goto('about:blank');
  await v.goto(links[vendors[1]]);
  await v.getByRole('button', { name: 'Start Questionnaire' }).click();
  await answer(v, 'Yes');
  await saveDraft(v);
  await v.reload();
  await v.waitForTimeout(2500);
  await lookAt(v, 'vendor/10-coming-back-to-a-draft', { who: 'vendor' });
  await vctx.close();

  // Reviewer: open the submitted one.
  const openReviewOf = async (name) => {
    await page.goto('/assessments');
    await page.getByPlaceholder('Search assessments...').fill(name.slice(0, 20));
    await page.getByRole('row').filter({ hasText: name.slice(0, 20) }).getByRole('button', { name: 'Review', exact: true }).click();
    await expect(page.getByText('Your decision', { exact: true })).toBeVisible({ timeout: 45_000 });
  };
  await openReviewOf(vendors[2]);
  await page.waitForTimeout(1200);
  await lookAt(page, 'review/01-review-panel', { who: 'admin' });
  // The "Decision" tab exists only below 1024 px. Safari's engine reports the size set
  // back by lookAt a moment later, so the tabs are listed after a pause and by id, and
  // one that is gone at this size is passed over.
  await page.waitForTimeout(800);
  const tabIds = await page.locator('[id^="review-tab-"]').evaluateAll((tabs) => tabs.map((t) => t.id));
  for (const id of tabIds) {
    const tab = page.locator(`#${id}`);
    if (!(await tab.count())) continue;
    await tab.click();
    await page.waitForTimeout(700);
    await lookAt(page, `review/02-${id}`, { who: 'admin' });
  }
  await page.getByRole('button', { name: 'Remediate', exact: true }).click();
  await page.waitForTimeout(500);
  await lookAt(page, 'review/03-decision-remediate-form', { who: 'admin' });
  await sendBackOpenReview(page);
  await page.waitForTimeout(1500);
  await lookAt(page, 'review/04-after-sending-back', { who: 'admin' });

  // The vendor sees the returned questionnaire.
  const vctx2 = await browser.newContext();
  const v2 = await vctx2.newPage();
  watchProblems(v2);
  await v2.goto(links[vendors[2]]);
  await v2.waitForTimeout(3000);
  await lookAt(v2, 'vendor/11-sent-back-for-corrections', { who: 'vendor' });
  await vctx2.close();

  // A questionnaire that was sent but not yet submitted, opened by the reviewer.
  await page.goto('/assessments');
  await page.getByPlaceholder('Search assessments...').fill(vendors[0]);
  await page.getByRole('row').filter({ hasText: vendors[0] }).getByRole('button', { name: 'Review', exact: true }).click();
  await page.waitForTimeout(2500);
  await lookAt(page, 'review/05-not-yet-submitted', { who: 'admin' });

  // The vendor's impact page.
  await page.goto('/assessments');
  await page.getByPlaceholder('Search assessments...').fill(vendors[2].slice(0, 20));
  await page.getByRole('row').filter({ hasText: vendors[2].slice(0, 20) }).getByRole('link').first().click();
  await h1(page);
  await page.waitForTimeout(1500);
  await lookAt(page, 'filled/00-vendor-impact', { who: 'admin' });

  for (const [i, [path, name]] of APP_PAGES.entries()) {
    await page.goto(path);
    await h1(page);
    await page.waitForTimeout(1500);
    await lookAt(page, `filled/${String(i + 1).padStart(2, '0')}-${name}`, { who: 'admin' });
  }
});
