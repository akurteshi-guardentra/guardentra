/**
 * A custom questionnaire travels the whole way on staging (#528): the made-up Enterprise company
 * writes one, sends it on its own to a made-up vendor, the vendor answers and submits it through
 * the private link, and the company sees the questions and answers in the review.
 * Runs with the paid-companies suite (manual dispatch only).
 *
 * The run tidies up after itself: the assessment is decided (rejected, which stops its reminders),
 * the made-up vendor "E2E Journey <run>" is archived and the questionnaire is removed again. What
 * stays in `E2E Paid Enterprise`: one archived vendor with one decided assessment, and two more
 * versions of the questionnaire list. Emails, all to our own test mailbox (E2E_MAIL_TO): at most
 * one invitation, and the status emails the app sends about a submitted and a decided assessment.
 * Whether the invitation was queued is printed as a note and does not decide the result. The vendor's link comes from the recorded
 * administrator route, as in the #124 journey.
 *
 * Public output is limited to fixed step names. Nothing is uploaded.
 */
import { test, expect } from '../../lib/fixtures.mjs';
import { assertJourneyRun } from '../../lib/journeyGuard.mjs';
import { archiveJourneyVendors, tidyJourneyVendors } from '../../lib/journeyVendorCleanup.mjs';
import { closeQuestionnaires } from '../../lib/switchOnRounds.mjs';
import { paidCompanyLogin } from '../../lib/paidCompanies.mjs';
import { signInPaidCompany } from '../../lib/paidCompaniesRound.mjs';
import { clearChosenPacks } from '../../lib/wizardPacks.mjs';

test.skip(process.env.E2E_CREATE_COMPANIES === 'yes', 'A creating run cannot prove this: the new company has no paid plan yet.');

const NAME = 'Staging send check questionnaire';
const Q1 = 'Do you tell us before you move our data to another country?';
const Q2 = 'Where do you store our data?';
const CHOICES = ['In the EU', 'In the US', 'Elsewhere'];

test('Custom questionnaires: sent to a made-up vendor, answered, and seen in the review', async ({ browser, request, target }) => {
  const adminEmail = process.env.E2E_ADMIN_EMAIL;
  const adminPassword = process.env.E2E_ADMIN_PASSWORD;
  const mailTo = process.env.E2E_MAIL_TO;
  const { expectedSha } = assertJourneyRun({
    target: process.env.E2E_TARGET,
    sha: process.env.E2E_EXPECT_SHA,
    workflowSha: process.env.GITHUB_SHA,
    ref: process.env.GITHUB_REF,
    mailTo,
  });
  const { release } = await (await request.get('/api/health')).json();
  expect(release?.sourceSha).toBe(expectedSha);
  expect(release?.projectId).toBe('guardentra-staging');

  const run = `${process.env.GITHUB_RUN_ID || Date.now()}-${process.env.GITHUB_RUN_ATTEMPT || 1}`;
  // A name the shared clean-up may archive (journeyVendorCleanup.mjs).
  const vendorName = `E2E Journey ${run}`;
  const post = (page, path) =>
    page.waitForResponse(
      (r) => r.url() === new URL(path, target.baseURL).href && r.request().method() === 'POST',
      { timeout: 60_000 },
    );

  const contexts = [];
  const newPage = async () => {
    const context = await browser.newContext({ baseURL: target.baseURL });
    contexts.push(context);
    await context.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
    return context.newPage();
  };
  let failed = 'company: sign in';
  let card;
  let saveList;
  let written = false;
  let admin;
  const sent = [];
  try {
    const page = await newPage();
    const login = paidCompanyLogin('enterprise', { adminEmail, adminPassword });
    if (!(await signInPaidCompany(page, login, target))) throw new Error('not there');
    admin = page;

    // 1. The questionnaire, written in Settings.
    failed = 'company: the Settings card';
    await page.goto('/settings');
    card = page.getByTestId('custom-questionnaires-card');
    const add = card.getByRole('button', { name: 'Add a questionnaire', exact: true });
    await expect(add).toBeVisible({ timeout: 60_000 });
    const mine = card.getByTestId('custom-questionnaire').filter({ hasText: NAME });
    const removeMine = card.getByRole('button', { name: `Remove questionnaire ${NAME}`, exact: true });
    saveList = async () => {
      const [answer] = await Promise.all([
        post(page, '/api/org/questionnaires'),
        card.getByRole('button', { name: 'Save questionnaires' }).click(),
      ]);
      expect(answer.status()).toBe(200);
    };
    if (await removeMine.count()) {
      failed = 'company: clearing an earlier run';
      await removeMine.click();
      await saveList();
      await page.reload();
      await expect(add).toBeVisible({ timeout: 60_000 });
      await expect(mine).toHaveCount(0);
    }
    failed = 'company: room for one more questionnaire';
    await expect(add).toBeEnabled();
    failed = 'company: writing the questionnaire';
    await add.click();
    await card.getByTestId('custom-questionnaire').last().getByLabel('Name', { exact: true }).fill(NAME);
    await card.getByRole('textbox', { name: `Question 1 of ${NAME}`, exact: true }).fill(Q1);
    await card.getByRole('button', { name: 'Add a question', exact: true }).click();
    await card.getByRole('textbox', { name: `Question 2 of ${NAME}`, exact: true }).fill(Q2);
    await card.getByRole('combobox', { name: `Answer type of question 2 of ${NAME}` }).click();
    await page.getByRole('option', { name: 'Several of your own answers' }).click();
    await card.getByRole('textbox', { name: `Answers of question 2 of ${NAME}` }).fill(CHOICES.join('\n'));
    await saveList();
    written = true;
    console.log('QUESTIONNAIRE-SEND questionnaire written PASS');

    // 2. A made-up vendor; its contact address is our own test mailbox.
    failed = 'company: adding the made-up vendor';
    await page.goto('/vendors');
    await expect(page.getByRole('heading', { name: 'Vendors', exact: true })).toBeVisible({ timeout: 60_000 });
    await page.getByRole('button', { name: 'Add vendor' }).click();
    const form = page.locator('form').filter({ hasText: 'Add Vendor' });
    await form.locator('input[name="name"]').fill(vendorName);
    await form.locator('input[name="primaryContactName"]').fill('E2E Questionnaire');
    await form.locator('input[name="primaryContactEmail"]').fill(mailTo);
    const [vendorCreated] = await Promise.all([
      post(page, '/api/org/vendor-create'),
      form.getByRole('button', { name: 'Create', exact: true }).click(),
    ]);
    expect(vendorCreated.status()).toBe(200);
    await expect(form).toBeHidden({ timeout: 30_000 });

    // 3. Sent on its own: no Guardentra pack, only the company's two questions.
    failed = 'company: choosing the questionnaire in "New assessment"';
    await page.goto('/assessments/new');
    await page.getByPlaceholder('Search vendors...').fill(vendorName);
    await page.getByRole('button', { name: new RegExp(vendorName) }).click();
    await clearChosenPacks(page);
    await page.getByRole('button', { name: 'Custom', exact: true }).click();
    const tab = page.getByTestId('wizard-custom-questionnaires');
    await expect(tab).toBeVisible({ timeout: 60_000 });
    const tile = tab.getByRole('button', { name: new RegExp(NAME) });
    await tile.click();
    await expect(tile).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('The vendor gets 2 questions.')).toBeVisible();
    await page.getByRole('button', { name: 'Preview questionnaire' }).click();
    await expect(page.getByText(Q1)).toBeVisible();
    await page.getByRole('button', { name: 'Continue to Send' }).click();
    failed = 'company: sending';
    let mailAnswer = null;
    const onMail = (r) => {
      if (r.url() === new URL('/api/notify/mail', target.baseURL).href && r.request().method() === 'POST') mailAnswer = r;
    };
    page.on('response', onMail);
    const [created] = await Promise.all([
      post(page, '/api/org/assessment-create'),
      page.getByRole('button', { name: 'Send assessment', exact: true }).click(),
    ]);
    expect(created.status()).toBe(200);
    const sentBody = created.request().postDataJSON() || {};
    expect(sentBody.frameworks).toEqual(['custom']);
    expect(sentBody.customQuestionnaireIds).toHaveLength(1);
    const assessmentId = String((await created.json()).assessmentId || '');
    expect(assessmentId).not.toBe('');
    await page.waitForURL(/\/assessments(\?|$)/, { timeout: 60_000 });
    page.off('response', onMail);
    const queued = mailAnswer && mailAnswer.status() === 200 && (await mailAnswer.json().catch(() => ({}))).queued === true;
    console.log(`QUESTIONNAIRE-SEND note: invitation email ${queued ? 'queued' : 'not queued'}`);
    console.log('QUESTIONNAIRE-SEND sent PASS');

    // 4. The vendor, in a clean browser, through the private link.
    failed = 'vendor: opening the link';
    const authorization = (await created.request().allHeaders()).authorization || '';
    sent.push({ assessmentId, authorization });
    const issued = await page.request.post('/api/org/portal-link', { data: { assessmentId }, headers: { Authorization: authorization } });
    expect(issued.status()).toBe(200);
    const link = new URL(String((await issued.json()).url || ''));
    // The clean-up needs the link to start an untouched questionnaire before it can decide it.
    sent[0].link = link.pathname + link.hash;
    const vendor = await newPage();
    await vendor.goto(link.pathname + link.hash);
    const intro = vendor.getByRole('button', { name: 'Start Questionnaire', exact: true });
    const question = vendor.locator('#portal-question');
    await expect(intro.or(question).first()).toBeVisible({ timeout: 60_000 });
    if (await intro.isVisible()) await intro.click();
    failed = 'vendor: answering the two questions';
    await expect(question).toHaveText(Q1);
    await vendor.getByRole('button', { name: 'Yes', exact: true }).click();
    await vendor.getByRole('button', { name: 'Next Question' }).click();
    await expect(question).toHaveText(Q2);
    await vendor.getByRole('button', { name: CHOICES[0], exact: true }).click();
    await vendor.getByRole('button', { name: CHOICES[2], exact: true }).click();
    await expect(vendor.getByRole('button', { name: CHOICES[2], exact: true })).toHaveAttribute('aria-pressed', 'true');
    failed = 'vendor: submitting';
    await vendor.getByRole('main').getByRole('button', { name: 'Review and submit', exact: true }).click();
    await expect(vendor.getByTestId('portal-review-status')).toContainText('Every required question has an answer', { timeout: 60_000 });
    await vendor.getByRole('checkbox', { name: /answers and evidence provided are accurate/i }).check();
    await vendor.getByRole('checkbox', { name: /authorized to respond/i }).check();
    await vendor.getByPlaceholder('Your name').fill('E2E Questionnaire');
    const [submitted] = await Promise.all([
      post(vendor, '/api/portal/submit'),
      vendor.getByRole('button', { name: 'Submit', exact: true }).click(),
    ]);
    expect(submitted.status()).toBe(200);
    console.log('QUESTIONNAIRE-SEND vendor answered and submitted PASS');

    // 5. The company sees its own questions with the vendor's answers.
    failed = 'company: the review';
    await page.goto('/assessments');
    await page.getByPlaceholder('Search assessments...').fill(vendorName);
    const row = page.getByRole('row').filter({ hasText: vendorName });
    await expect(row).toContainText(NAME, { timeout: 60_000 });
    await row.getByRole('button', { name: 'Review' }).click();
    const review = page.getByRole('dialog', { name: vendorName });
    await review.getByRole('tab', { name: /All answers/ }).click();
    await expect(review.getByText(Q1).first()).toBeVisible({ timeout: 60_000 });
    await expect(review.getByText(Q2).first()).toBeVisible();
    await expect(review.getByText(new RegExp(CHOICES[0])).first()).toBeVisible();
    await expect(review.getByText(new RegExp(CHOICES[2])).first()).toBeVisible();
    console.log('QUESTIONNAIRE-SEND review shows questions and answers PASS');

    // 6. The assessment is decided and the vendor archived, so nothing open piles up.
    failed = 'company: deciding the assessment and archiving the vendor';
    await review.press('Escape').catch(() => {});
    expect(await closeQuestionnaires(page.request, sent, newPage)).toBe(0);
    const { archived } = await archiveJourneyVendors(page, target.baseURL, { exactName: vendorName, max: 1 });
    expect(archived).toBe(1);
    console.log('QUESTIONNAIRE-SEND decided and vendor archived PASS');

    // 7. The questionnaire is removed again; the decided assessment keeps its own copy.
    failed = 'company: removing the questionnaire again';
    await page.goto('/settings');
    await expect(add).toBeVisible({ timeout: 60_000 });
    await removeMine.click();
    await saveList();
    written = false;
    await page.reload();
    await expect(add).toBeVisible({ timeout: 60_000 });
    await expect(mine).toHaveCount(0);
    console.log('QUESTIONNAIRE-SEND questionnaire removed PASS');
    failed = '';
  } catch (err) {
    // The raw error can carry a typed value, so only its kind is printed.
    failed += /timeout/i.test(`${err?.name} ${err?.message}`) ? ' (a wait timed out)' : ' (a check failed)';
    // Best effort after a failure: close what was sent, archive the vendor, remove the questionnaire.
    if (admin && sent.length) {
      const open = await closeQuestionnaires(admin.request, sent, newPage).catch(() => -1);
      if (open === 0) await tidyJourneyVendors(admin, target.baseURL, 'after a failed run', { exactName: vendorName, max: 1 });
      else console.log('QUESTIONNAIRE-SEND note: the test assessment could not be closed');
    }
    if (written) {
      const removed = await (async () => {
        await admin.goto('/settings');
        await admin.getByRole('button', { name: `Remove questionnaire ${NAME}`, exact: true }).click({ timeout: 30_000 });
        await saveList();
        return true;
      })().catch(() => false);
      console.log(`QUESTIONNAIRE-SEND note: the questionnaire was ${removed ? 'removed after the failure' : 'left behind; the next run clears it'}`);
    }
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
  }
  if (failed) throw new Error(`Custom questionnaire send on staging stopped at: ${failed}`);
});
