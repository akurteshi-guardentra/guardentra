import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import { emulatorSignIn, getDocFields, markEmailVerified } from '../../lib/emulatorAdmin.mjs';
import {
  CORRECTED_NOTE, FIRST_NOTE, reviewerApprovesCorrection, reviewerSendsBack,
  vendorCorrection, vendorFirstSubmission, vendorLinkPath,
} from '../../lib/remediationRound.mjs';

// Issue #481: after a "Remediate" decision the vendor's corrected answers were
// neither saved nor recorded. The whole round, in a browser, with the real rules
// and server. Emulators only; never a cloud target.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');

const PASSWORD = 'Synthetic-Pass-123!';
const run = Date.now().toString(36);
const email = `remediation-${run}@example.test`;
const vendorName = `Remediation Vendor ${run}`;
const texts = (value) => Object.values(value?.mapValue?.fields || {}).map((v) => v.stringValue);

test('#481 a returned assessment is corrected, saved, submitted again and approved', async ({ page, browser }) => {
  test.setTimeout(240_000);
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
  await form.locator('input[name="primaryContactEmail"]').fill(`remediation-contact-${run}@example.test`);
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
  const link = await vendorLinkPath(page.request, assessmentId, (await created.request().allHeaders()).authorization || '');
  const record = () => getDocFields(`assessments/${assessmentId}`);
  await expect.poll(async () => (await record()).status, { timeout: 30_000 }).toBe('Sent');

  const vendorContext = await browser.newContext();
  const vendor = await vendorContext.newPage();
  await vendorFirstSubmission(vendor, link);
  await reviewerSendsBack(page, vendorName);
  // What the decision leaves behind, also on assessments returned before the fix.
  expect(await record()).toMatchObject({ status: 'Under Review', portalOpen: true, decisionOutcome: 'remediate' });

  await vendorCorrection(vendor, link);
  const resubmitted = await record();
  expect(resubmitted).toMatchObject({ status: 'Under Review', portalOpen: false });
  expect(texts(resubmitted.comments)).toEqual([CORRECTED_NOTE]);
  const snapshot = JSON.stringify(resubmitted.submittedSnapshot);
  expect(snapshot).toContain(CORRECTED_NOTE);
  // The returned submission stays on record beside the new one.
  expect(snapshot).toContain('earlierSubmissions');
  expect(snapshot).toContain(FIRST_NOTE);

  await reviewerApprovesCorrection(page, vendorName);
  expect(await record()).toMatchObject({ status: 'Completed', portalOpen: false, decisionOutcome: 'approved' });
  await vendorContext.close();
});
