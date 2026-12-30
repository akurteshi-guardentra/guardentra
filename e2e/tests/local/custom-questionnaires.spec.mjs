import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import { clearChosenPacks } from '../../lib/wizardPacks.mjs';
import { emulatorSignIn, getDocFields, markEmailVerified, setStringFields, waitForProfile } from '../../lib/emulatorAdmin.mjs';

// Issue #528: an administrator writes the workspace's own questionnaire, a sender
// sends it to a vendor, the vendor answers it and the reviewer sees the answers.
// Emulators only; never a cloud target.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'Synthetic-Pass-123!';
const run = Date.now().toString(36);
const email = `custom-questionnaires-${run}@example.test`;
const vendorName = `Questionnaire Co ${run}`;
const shots = process.env.CUSTOM_QUESTIONNAIRES_SHOTS || '';
const NAME = 'Questions for cloud providers';
const Q1 = 'Do you tell us before you move our data to another country?';
const Q2 = 'Where do you store our data?';

let orgId = '';

/** A picture of the page, or of one part of it (a locator). */
async function shot(target, name) {
  if (!shots) return;
  if (typeof target.goto === 'function') await target.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
  else await target.screenshot({ path: `${shots}/${name}.png` });
}
const values = (field) => (field?.arrayValue?.values || []).map((v) => v.mapValue.fields);
const fitsWidth = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function signIn(page) {
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
}

test('C1 an administrator writes a questionnaire in Settings and it is stored', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create one' }).click();
  await page.getByPlaceholder('Full Name').fill('Synthetic Buyer');
  await page.getByLabel('Company name').fill('Synthetic Company');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create Account' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
  const { uid } = await emulatorSignIn(email, PASSWORD);
  orgId = (await waitForProfile(uid)).organizationId;
  // Guardentra only sends an invitation for a verified account.
  await markEmailVerified(uid);
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));

  // A new workspace is on the Free plan: it is told which plan has the feature and gets no editor.
  await page.goto('/settings');
  const card = page.getByTestId('custom-questionnaires-card');
  await expect(card.getByTestId('plan-feature-notice')).toContainText(
    'Custom questionnaires is part of the Professional plan.',
  );
  await expect(card.getByRole('button', { name: 'Add a questionnaire', exact: true })).toHaveCount(0);
  await shot(card, '0-settings-free-plan');
  const { idToken } = await emulatorSignIn(email, PASSWORD);
  const refused = await page.request.post('/api/org/questionnaires', {
    headers: { Authorization: `Bearer ${idToken}` },
    data: { questionnaires: [{ name: NAME, questions: [{ text: Q1 }] }], expectedVersion: 0 },
  });
  expect(refused.status()).toBe(403);
  expect((await refused.json()).code).toBe('plan_feature_required');

  // The workspace moves to the Professional plan (what an operator or the checkout does).
  await setStringFields(`organizations/${orgId}`, { planId: 'professional', subscriptionStatus: 'active' });
  await page.reload();
  await expect(card).toBeVisible();
  await expect(card.getByTestId('custom-questionnaires-empty')).toContainText('No questionnaires yet');
  await shot(card, '1-settings-empty');

  await card.getByRole('button', { name: 'Add a questionnaire', exact: true }).click();
  await card.getByLabel('Name').fill(NAME);
  await card.getByRole('textbox', { name: `Question 1 of ${NAME}`, exact: true }).fill('Short?');
  await card.getByRole('button', { name: 'Save questionnaires' }).click();
  await expect(card.getByRole('alert')).toContainText('is too short');
  await card.getByRole('textbox', { name: `Question 1 of ${NAME}`, exact: true }).fill(Q1);

  await card.getByRole('button', { name: 'Add a question', exact: true }).click();
  await card.getByRole('textbox', { name: `Question 2 of ${NAME}`, exact: true }).fill(Q2);
  await card.getByRole('combobox', { name: `Answer type of question 2 of ${NAME}` }).click();
  await page.getByRole('option', { name: 'Several of your own answers' }).click();
  await card.getByRole('combobox', { name: `Topic of question 2 of ${NAME}` }).click();
  await page.getByRole('option', { name: 'Data Protection' }).click();
  await card.getByRole('textbox', { name: `Answers of question 2 of ${NAME}` }).fill('In the EU\nIn the US\nElsewhere');
  await shot(card, '2-settings-editing');
  await card.getByRole('button', { name: 'Save questionnaires' }).click();
  await expect(card.getByRole('status')).toContainText('Saved.');
  await shot(card, '3-settings-saved');

  const stored = await getDocFields(`organizations/${orgId}/serverSettings/customQuestionnaires`);
  expect(stored.version).toBe(1);
  const list = values(stored.questionnaires);
  expect(list).toHaveLength(1);
  expect(list[0].name.stringValue).toBe(NAME);
  expect(values(list[0].questions).map((q) => q.text.stringValue)).toEqual([Q1, Q2]);
  expect(await getDocFields(`organizations/${orgId}/serverSettings/customQuestionnaires/versions/1`)).not.toBeNull();

  // Still there after a reload, read back through the server; nothing runs past a phone screen.
  await page.reload();
  const again = page.getByTestId('custom-questionnaires-card');
  await again.getByRole('button', { name: new RegExp(NAME) }).first().click();
  await expect(again.getByRole('textbox', { name: `Question 2 of ${NAME}`, exact: true })).toHaveValue(Q2);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 740 });
    await expect.poll(() => fitsWidth(page), { message: `settings at ${width} px` }).toBeLessThanOrEqual(1);
  }
});

test('C2 the questionnaire is sent on its own, the vendor answers it and the reviewer sees the answers', async ({ page, browser }) => {
  expect(orgId, 'C1 must run first').not.toBe('');
  await signIn(page);
  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Add vendor' }).click();
  const form = page.locator('form').filter({ hasText: 'Add Vendor' });
  await form.locator('input[name="name"]').fill(vendorName);
  await form.locator('input[name="primaryContactName"]').fill('Synthetic Contact');
  await form.locator('input[name="primaryContactEmail"]').fill(`cq-contact-${run}@example.test`);
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden({ timeout: 30_000 });

  await page.goto('/assessments/new');
  await page.getByPlaceholder('Search vendors...').fill(vendorName);
  await page.getByRole('button', { name: new RegExp(vendorName) }).click();
  await expect(page.getByText('Selected vendor')).toBeVisible();
  // Clear the two packs picked by default, so only the workspace's own questions go out.
  // Whatever was preselected, as the staging check does it (lib/wizardPacks.mjs).
  expect(await clearChosenPacks(page)).toBe(2);
  await page.getByRole('button', { name: 'Custom', exact: true }).click();
  const tab = page.getByTestId('wizard-custom-questionnaires');
  await expect(tab).toBeVisible();
  await tab.getByRole('button', { name: new RegExp(NAME) }).click();
  await expect(tab.getByRole('button', { name: new RegExp(NAME) })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('The vendor gets 2 questions.')).toBeVisible();
  await shot(page, '4-new-assessment-custom-tab');

  await page.getByRole('button', { name: 'Preview questionnaire' }).click();
  await expect(page.getByText('2 questions across')).toBeVisible();
  await expect(page.getByText(Q1)).toBeVisible();
  await expect(page.getByText('Several choices · In the EU / In the US / Elsewhere')).toBeVisible();
  await shot(page, '5-new-assessment-preview');
  await page.getByRole('button', { name: 'Continue to Send' }).click();
  const [created] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/org/assessment-create') && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Send assessment', exact: true }).click(),
  ]);
  expect(created.status(), await created.text()).toBe(200);
  const assessmentId = String((await created.json()).assessmentId || '');
  await page.waitForURL(/\/assessments\?/);

  const assessment = await getDocFields(`assessments/${assessmentId}`);
  const questions = values(assessment.questions);
  expect(questions.map((q) => q.question.stringValue)).toEqual([Q1, Q2]);
  expect(assessment.frameworkName).toBe(NAME);
  const [q1Id, q2Id] = questions.map((q) => q.id.stringValue);

  const issued = await page.request.post('/api/org/portal-link', {
    data: { assessmentId },
    headers: { Authorization: (await created.request().allHeaders()).authorization || '' },
  });
  expect(issued.status()).toBe(200);
  const vendorLink = new URL(String((await issued.json()).url));
  await expect.poll(async () => (await getDocFields(`assessments/${assessmentId}`)).status, { timeout: 30_000 }).toBe('Sent');

  // The vendor, in a clean browser.
  const vendorContext = await browser.newContext();
  const vendor = await vendorContext.newPage();
  await vendor.goto(vendorLink.pathname + vendorLink.hash);
  await vendor.getByRole('button', { name: 'Start Questionnaire' }).click();
  await expect(vendor.locator('#portal-question')).toHaveText(Q1);
  await vendor.getByRole('button', { name: 'Yes', exact: true }).click();
  await shot(vendor, '6-vendor-own-question');
  await vendor.getByRole('button', { name: 'Next Question' }).click();
  await expect(vendor.locator('#portal-question')).toHaveText(Q2);
  await vendor.getByRole('button', { name: 'In the EU', exact: true }).click();
  await vendor.getByRole('button', { name: 'Elsewhere', exact: true }).click();
  await expect(vendor.getByRole('button', { name: 'Elsewhere', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await shot(vendor, '7-vendor-own-choices');
  for (const width of [390, 320]) {
    await vendor.setViewportSize({ width, height: 740 });
    await expect.poll(() => fitsWidth(vendor), { message: `vendor question at ${width} px` }).toBeLessThanOrEqual(1);
  }
  await expect
    .poll(
      async () => {
        const answers = (await getDocFields(`assessments/${assessmentId}`)).answers?.mapValue?.fields || {};
        return [
          answers[q1Id]?.stringValue,
          (answers[q2Id]?.arrayValue?.values || []).map((v) => v.stringValue).sort().join('|'),
        ];
      },
      { timeout: 20_000 },
    )
    .toEqual(['Yes', 'Elsewhere|In the EU']);
  // The vendor submits; the staging check walks the same steps.
  await vendor.setViewportSize({ width: 1280, height: 800 });
  await vendor.getByRole('main').getByRole('button', { name: 'Review and submit', exact: true }).click();
  await expect(vendor.getByTestId('portal-review-status')).toContainText('Every required question has an answer');
  await vendor.getByRole('checkbox', { name: /answers and evidence provided are accurate/i }).check();
  await vendor.getByRole('checkbox', { name: /authorized to respond/i }).check();
  await vendor.getByPlaceholder('Your name').fill('Synthetic Contact');
  const [submitted] = await Promise.all([
    vendor.waitForResponse((r) => r.url().endsWith('/api/portal/submit') && r.request().method() === 'POST'),
    vendor.getByRole('button', { name: 'Submit', exact: true }).click(),
  ]);
  expect(submitted.status()).toBe(200);
  await expect.poll(async () => (await getDocFields(`assessments/${assessmentId}`)).status, { timeout: 30_000 }).toBe('Under Review');
  await vendorContext.close();

  // The reviewer sees the workspace's own questions with the vendor's answers.
  await page.goto('/assessments');
  await page.getByPlaceholder('Search assessments...').fill(vendorName);
  const row = page.getByRole('row').filter({ hasText: vendorName });
  await expect(row).toContainText(NAME);
  await row.getByRole('button', { name: 'Review' }).click();
  const review = page.getByRole('dialog', { name: vendorName });
  await review.getByRole('tab', { name: /All answers/ }).click();
  await expect(review.getByText(Q1).first()).toBeVisible({ timeout: 30_000 });
  await expect(review.getByText(Q2).first()).toBeVisible();
  await expect(review.getByText(/In the EU/).first()).toBeVisible();
  await expect(review.getByText(/Elsewhere/).first()).toBeVisible();
  await shot(page, '8-review');
});
