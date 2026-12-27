import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import { emulatorSignIn, getDocFields, markEmailVerified, waitForProfile } from '../../lib/emulatorAdmin.mjs';
import { restoreStandard, vendorStandardRound } from '../../lib/vendorStandardRound.mjs';

// Issue #436 B11: an administrator writes the company's own vendor standard in plain
// words, and a reviewer judges a vendor against it. Emulators only; never a cloud target.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'Synthetic-Pass-123!';
const run = Date.now().toString(36);
const email = `vendor-standard-${run}@example.test`;
const vendorName = `Standard Co ${run}`;
const shots = process.env.VENDOR_STANDARD_SHOTS || '';
const DOCS = `http://${process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080'}/v1/projects/demo-guardentra-local/databases/(default)/documents`;

let orgId = '';
let assessmentId = '';

async function shot(page, name) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}

async function signIn(page) {
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
}

/** What the vendor would have saved in the portal: answers and comments on the first two questions. */
async function vendorAnswers(id, answers, comments) {
  const asMap = (o) => ({ mapValue: { fields: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { stringValue: v }])) } });
  const r = await fetch(
    `${DOCS}/assessments/${id}?updateMask.fieldPaths=answers&updateMask.fieldPaths=comments&updateMask.fieldPaths=status&updateMask.fieldPaths=progressPct`,
    {
      method: 'PATCH',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          answers: asMap(answers),
          comments: asMap(comments),
          status: { stringValue: 'Under Review' },
          progressPct: { integerValue: '100' },
        },
      }),
    },
  );
  if (!r.ok) throw new Error(`write answers: ${r.status}`);
}

test('S1 an administrator writes the standard in Settings and it is stored as version 1', async ({ page }) => {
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

  await page.goto('/settings');
  const card = page.getByTestId('vendor-standard-card');
  await expect(card).toBeVisible();
  await expect(card.getByTestId('vendor-standard-empty')).toContainText('No requirements yet');
  // The AI draft is off in the local demo, so nothing says that anything is sent to a provider.
  await expect(card.getByTestId('vendor-standard-ai-note')).toHaveCount(0);
  await shot(page, '1-settings-empty');

  await card.getByRole('button', { name: /two-step sign-in/ }).click();
  await card.getByRole('button', { name: 'Add a requirement' }).click();
  await card.getByRole('textbox', { name: 'Requirement 2', exact: true }).fill('We are told about a security incident that affects our data within 72 hours.');
  await card.getByRole('button', { name: 'Add a requirement' }).click();
  await card.getByRole('textbox', { name: 'Requirement 3', exact: true }).fill('no');
  await card.getByRole('button', { name: 'Save standard' }).click();
  await expect(card.getByRole('alert')).toContainText('Requirement 3 is too short');
  await card.getByRole('textbox', { name: 'Requirement 3', exact: true }).fill('An outside firm tests the service for weaknesses every year.');
  await card.getByRole('button', { name: 'Save standard' }).click();
  await expect(card.getByRole('status')).toContainText('Saved as version 1');
  await expect(card.getByTestId('vendor-standard-version')).toContainText('Version 1');
  await shot(page, '2-settings-saved');

  const stored = await getDocFields(`organizations/${orgId}/serverSettings/vendorStandard`);
  expect(stored.version).toBe(1);
  expect(stored.requirements.arrayValue.values).toHaveLength(3);
  expect(await getDocFields(`organizations/${orgId}/serverSettings/vendorStandard/versions/1`)).not.toBeNull();

  // It is still there after a reload, read back through the server.
  await page.reload();
  await expect(page.getByTestId('vendor-standard-card').getByRole('textbox', { name: 'Requirement 2', exact: true })).toHaveValue(
    'We are told about a security incident that affects our data within 72 hours.',
  );
});

test('S2 a reviewer judges the vendor against the standard and the result goes into the decision notes', async ({ page }) => {
  expect(orgId, 'S1 must run first').not.toBe('');
  await signIn(page);
  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Add vendor' }).click();
  const form = page.locator('form').filter({ hasText: 'Add Vendor' });
  await form.locator('input[name="name"]').fill(vendorName);
  await form.locator('input[name="primaryContactName"]').fill('Synthetic Contact');
  await form.locator('input[name="primaryContactEmail"]').fill(`contact-${run}@example.test`);
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden({ timeout: 30_000 });

  await page.goto('/assessments/new');
  await page.getByPlaceholder('Search vendors...').fill(vendorName);
  await page.getByRole('button', { name: new RegExp(vendorName) }).click();
  await page.getByRole('button', { name: 'Preview questionnaire' }).click();
  await page.getByRole('button', { name: 'Continue to Send' }).click();
  const [created] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/org/assessment-create') && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Send assessment', exact: true }).click(),
  ]);
  expect(created.status(), await created.text()).toBe(200);
  assessmentId = String((await created.json()).assessmentId || '');
  await page.waitForURL(/\/assessments\?/);

  const assessment = await getDocFields(`assessments/${assessmentId}`);
  const questionIds = (assessment.questions?.arrayValue?.values || []).map((v) => v.mapValue.fields.id.stringValue);
  expect(questionIds.length).toBeGreaterThan(1);
  await vendorAnswers(
    assessmentId,
    { [questionIds[0]]: 'Partially', [questionIds[1]]: 'Yes' },
    {
      [questionIds[0]]: 'Employees use two-step sign-in. Contractors sign in with a password only.',
      [questionIds[1]]: 'We notify affected customers within five business days.',
    },
  );

  await page.goto('/assessments');
  await page.getByRole('row').filter({ hasText: vendorName }).getByRole('button', { name: 'Review' }).click();
  const check = page.getByTestId('standard-check');
  await expect(check).toBeVisible({ timeout: 30_000 });
  await expect(check.getByTestId('standard-check-summary')).toHaveText('None of the 3 requirements judged yet.');
  // No AI in the local demo: no button and no line about a provider.
  await expect(check.getByRole('button', { name: /Ask the AI/ })).toHaveCount(0);
  await expect(check.getByTestId('standard-check-ai-notice')).toHaveCount(0);
  await shot(page, '3-review-not-judged');

  const items = check.getByTestId('standard-check-item');
  await items.nth(0).getByRole('button', { name: 'Not met', exact: true }).click();
  await expect(items.nth(0).getByRole('button', { name: 'Not met', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await items.nth(0).getByRole('button', { name: 'Add a reason' }).click();
  await items.nth(0).getByLabel('Reason for requirement 1').fill('Contractors are not covered.');
  await items.nth(0).getByRole('button', { name: 'Save reason' }).click();
  await expect(items.nth(0)).toContainText('Contractors are not covered.');
  await items.nth(1).getByRole('button', { name: 'Not met', exact: true }).click();
  await items.nth(2).getByRole('button', { name: 'Not applicable', exact: true }).click();
  await expect(check.getByTestId('standard-check-summary')).toHaveText(
    '3 of 3 requirements judged: 0 met, 2 not met, 1 not applicable.',
  );
  // A change of mind is one press.
  await items.nth(1).getByRole('button', { name: 'Met', exact: true }).click();
  await expect(check.getByTestId('standard-check-summary')).toHaveText(
    '3 of 3 requirements judged: 1 met, 1 not met, 1 not applicable.',
  );
  await shot(page, '4-review-judged');

  const stored = await getDocFields(`assessment_standard_checks/${assessmentId}`);
  expect(stored.organizationId).toBe(orgId);
  expect(Object.keys(stored.verdicts.mapValue.fields)).toHaveLength(3);

  await check.getByRole('button', { name: 'Add the result to the decision notes' }).click();
  const notes = page.getByPlaceholder('Optional notes for the audit trail…');
  await expect(notes).toHaveValue(
    'Our vendor standard (version 1): 3 of 3 requirements judged: 1 met, 1 not met, 1 not applicable.\n' +
      '- Not met: All staff with access to our data use two-step sign-in. (Contractors are not covered.)',
  );

  // The verdicts are the server's: still there after a reload.
  await page.reload();
  await page.getByRole('row').filter({ hasText: vendorName }).getByRole('button', { name: 'Review' }).click();
  await expect(page.getByTestId('standard-check').getByTestId('standard-check-summary')).toHaveText(
    '3 of 3 requirements judged: 1 met, 1 not met, 1 not applicable.',
  );
});

test('S3 rewording a requirement asks for that verdict again; the others stay', async ({ page }) => {
  expect(assessmentId, 'S2 must run first').not.toBe('');
  await signIn(page);
  await page.goto('/settings');
  const card = page.getByTestId('vendor-standard-card');
  await card.getByRole('textbox', { name: 'Requirement 2', exact: true }).fill('We are told about a security incident that affects our data within 24 hours.');
  await card.getByRole('button', { name: 'Save standard' }).click();
  await expect(card.getByRole('status')).toContainText('Saved as version 2');

  await page.goto('/assessments');
  await page.getByRole('row').filter({ hasText: vendorName }).getByRole('button', { name: 'Review' }).click();
  const check = page.getByTestId('standard-check');
  await expect(check.getByTestId('standard-check-summary')).toHaveText(
    '2 of 3 requirements judged: 0 met, 1 not met, 1 not applicable, 1 not judged yet.',
  );
  await expect(check.getByTestId('standard-check-item').nth(1)).toContainText('reworded after it was judged');
  await shot(page, '5-review-after-rewording');

  // Phone width, loaded as a phone would load it: the card stays inside the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/assessments');
  await page.getByRole('button', { name: 'Review' }).first().click();
  const phone = page.getByTestId('standard-check');
  await expect(phone).toBeVisible({ timeout: 30_000 });
  await phone.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const box = await phone.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  for (const name of ['Met', 'Not met', 'Not applicable']) {
    await expect(phone.getByTestId('standard-check-item').first().getByRole('button', { name, exact: true })).toBeInViewport();
  }
  await shot(page, '6-review-phone');
});

test('S4 the round Post-release QA runs on staging, with the earlier standard put back', async ({ page, browser }) => {
  test.setTimeout(240_000);
  expect(orgId, 'S1 must run first').not.toBe('');
  const texts = async () => (await getDocFields(`organizations/${orgId}/serverSettings/vendorStandard`))
    .requirements.arrayValue.values.map((v) => v.mapValue.fields.text.stringValue);
  const earlier = await texts();
  // Only a verified account sends an invitation, and a vendor can only answer a sent questionnaire.
  const { uid } = await emulatorSignIn(email, PASSWORD);
  await markEmailVerified(uid);
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  const signedIn = page.waitForResponse((r) => r.url().includes('accounts:signInWithPassword') && r.request().method() === 'POST');
  await signIn(page);
  const authorization = `Bearer ${(await (await signedIn).json()).idToken}`;
  let before = null;
  const vendorContext = await browser.newContext();
  await vendorStandardRound({
    step: (_name, work) => work(),
    reviewer: page,
    authorization,
    newVendorPage: () => vendorContext.newPage(),
    vendorName: `Round Co ${run}`,
    contact: `round-${run}@example.test`,
    stamp: run,
    onBefore: (requirements) => { before = requirements; },
    onSent: () => {},
  });
  expect(await texts()).not.toEqual(earlier);
  const wait = (ms) => page.waitForTimeout(ms);
  expect(await restoreStandard(page.request, authorization, before, wait)).toBe('restored');
  expect(await texts()).toEqual(earlier);
  // A standard that is not the run's own is never overwritten.
  expect(await restoreStandard(page.request, authorization, [], wait)).toBe('changed since');
  expect(await texts()).toEqual(earlier);
  await vendorContext.close();
});
