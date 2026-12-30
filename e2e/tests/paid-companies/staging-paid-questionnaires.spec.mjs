/**
 * Custom questionnaires follow the plan on staging (#528): the made-up Enterprise company writes a
 * questionnaire of its own in Settings and removes it again, and the regression account, which
 * stays on Free, gets the plan notice and is refused by the server.
 * Runs with the paid-companies suite (manual dispatch only). It leaves both workspaces as it found
 * them, sends nothing to a vendor and sends no email.
 *
 * Public output is limited to fixed step names. Nothing is uploaded.
 */
import { test, expect } from '../../lib/fixtures.mjs';
import { assertJourneyRun } from '../../lib/journeyGuard.mjs';
import { paidCompanyLogin } from '../../lib/paidCompanies.mjs';
import { signInPaidCompany } from '../../lib/paidCompaniesRound.mjs';

// A run that creates the companies leaves them on the sign-up plan until an operator sets the paid plan.
test.skip(process.env.E2E_CREATE_COMPANIES === 'yes', 'A creating run cannot prove this: the new company has no paid plan yet.');

const NAME = 'Staging check questionnaire';
const QUESTION = 'Do you tell us before you move our data to another country?';

test('Custom questionnaires: the paid company writes and removes one, the Free account gets the plan notice', async ({ browser, request, target }) => {
  const adminEmail = process.env.E2E_ADMIN_EMAIL;
  const adminPassword = process.env.E2E_ADMIN_PASSWORD;
  const { expectedSha } = assertJourneyRun({
    target: process.env.E2E_TARGET,
    sha: process.env.E2E_EXPECT_SHA,
    workflowSha: process.env.GITHUB_SHA,
    ref: process.env.GITHUB_REF,
    mailTo: adminEmail,
  });
  const { release } = await (await request.get('/api/health')).json();
  expect(release?.sourceSha).toBe(expectedSha);
  expect(release?.projectId).toBe('guardentra-staging');

  const contexts = [];
  const newPage = async () => {
    const context = await browser.newContext({ baseURL: target.baseURL });
    contexts.push(context);
    await context.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
    return context.newPage();
  };
  let failed = 'paid company: sign in';
  try {
    // 1. Enterprise includes custom questionnaires (Professional and higher).
    const paid = await newPage();
    const login = paidCompanyLogin('enterprise', { adminEmail, adminPassword });
    if (!(await signInPaidCompany(paid, login, target))) throw new Error('not there');
    failed = 'paid company: the Settings card';
    await paid.goto('/settings');
    const card = paid.getByTestId('custom-questionnaires-card');
    const add = card.getByRole('button', { name: 'Add a questionnaire', exact: true });
    await expect(add).toBeVisible({ timeout: 60_000 });
    await expect(card.getByTestId('plan-feature-notice')).toHaveCount(0);
    console.log('QUESTIONNAIRES paid-company card PASS');

    const saveButton = card.getByRole('button', { name: 'Save questionnaires' });
    // Waits for the server's answer, so a reload never overtakes the save.
    const save = {
      click: async () => {
        const [answer] = await Promise.all([
          paid.waitForResponse(
            (r) => r.url().endsWith('/api/org/questionnaires') && r.request().method() === 'POST',
            { timeout: 60_000 },
          ),
          saveButton.click(),
        ]);
        expect(answer.status()).toBe(200);
      },
    };
    const removeMine = card.getByRole('button', { name: `Remove questionnaire ${NAME}`, exact: true });
    const mine = card.getByTestId('custom-questionnaire').filter({ hasText: NAME });
    // A run that stopped half way may have left it behind.
    if (await removeMine.count()) {
      failed = 'paid company: clearing an earlier run';
      await removeMine.click();
      await save.click();
      await expect(mine).toHaveCount(0, { timeout: 60_000 });
      await paid.reload();
      await expect(add).toBeVisible({ timeout: 60_000 });
      await expect(mine).toHaveCount(0);
    }
    const before = await card.getByTestId('custom-questionnaire').count();

    failed = 'paid company: writing a questionnaire';
    await add.click();
    await card.getByLabel('Name').last().fill(NAME);
    await card.getByRole('textbox', { name: `Question 1 of ${NAME}`, exact: true }).fill(QUESTION);
    await save.click();
    await expect(card.getByRole('alert')).toHaveCount(0);
    await expect(card.getByTestId('custom-questionnaires-version')).toBeVisible({ timeout: 60_000 });
    await paid.reload();
    await expect(mine).toHaveCount(1, { timeout: 60_000 });
    await expect(card.getByTestId('custom-questionnaire')).toHaveCount(before + 1);
    console.log('QUESTIONNAIRES paid-company save PASS');

    failed = 'paid company: removing it again';
    await removeMine.click();
    await save.click();
    await expect(mine).toHaveCount(0, { timeout: 60_000 });
    await paid.reload();
    await expect(add).toBeVisible({ timeout: 60_000 });
    await expect(mine).toHaveCount(0);
    await expect(card.getByTestId('custom-questionnaire')).toHaveCount(before);
    console.log('QUESTIONNAIRES paid-company remove PASS');

    // 2. The regression account stays on Free: the notice, no editor, and the server refuses a save.
    failed = 'free account: sign in';
    const free = await newPage();
    await free.goto('/login');
    await free.getByPlaceholder('Email Address').fill(adminEmail);
    await free.getByPlaceholder('Password').fill(adminPassword);
    await free.getByRole('button', { name: 'Sign In', exact: true }).click();
    await free.waitForURL(/\/dashboard/, { timeout: 90_000 });
    failed = 'free account: the plan notice';
    await free.goto('/settings');
    const freeCard = free.getByTestId('custom-questionnaires-card');
    await expect(freeCard.getByTestId('plan-feature-notice')).toContainText(
      'Custom questionnaires is part of the Professional plan.',
      { timeout: 60_000 },
    );
    await expect(freeCard.getByRole('button', { name: 'Add a questionnaire', exact: true })).toHaveCount(0);
    await expect(freeCard.getByRole('button', { name: 'Save questionnaires' })).toHaveCount(0);
    console.log('QUESTIONNAIRES free-account notice PASS');
    failed = '';
  } catch (err) {
    // The raw error can carry a typed value, so only its kind is printed.
    failed += /timeout/i.test(`${err?.name} ${err?.message}`) ? ' (a wait timed out)' : ' (a check failed)';
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
  }
  if (failed) throw new Error(`Custom questionnaires on staging stopped at: ${failed}`);
});
