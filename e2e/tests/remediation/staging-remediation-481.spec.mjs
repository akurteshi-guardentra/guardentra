/**
 * #481: the round after a "Remediate" decision, on staging. Manual dispatch only.
 * One synthetic vendor and one assessment invite to E2E_MAIL_TO (@guardentra.com).
 * Public output is limited to fixed step names, the synthetic record id and run number.
 */
import { test, expect } from '../../lib/fixtures.mjs';
import { assertJourneyRun, remediationRoundMode } from '../../lib/journeyGuard.mjs';
import { tidyJourneyVendors } from '../../lib/journeyVendorCleanup.mjs';
import {
  reviewerApprovesCorrection, reviewerSendsBack, vendorCorrection, vendorFirstSubmission, vendorLinkPath,
} from '../../lib/remediationRound.mjs';

async function signIn(page) {
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(process.env.E2E_ADMIN_EMAIL || '');
  await page.getByPlaceholder('Password').fill(process.env.E2E_ADMIN_PASSWORD || '');
  const [answer] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('accounts:signInWithPassword') && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Sign In', exact: true }).click(),
  ]);
  await page.waitForURL(/\/dashboard/, { timeout: 90_000 });
  return `Bearer ${(await answer.json()).idToken}`;
}

async function sendAssessment(page, vendorName) {
  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Add vendor' }).click();
  const form = page.locator('form').filter({ hasText: 'Add Vendor' });
  await form.locator('input[name="name"]').fill(vendorName);
  await form.locator('input[name="primaryContactName"]').fill('E2E Journey');
  await form.locator('input[name="primaryContactEmail"]').fill(process.env.E2E_MAIL_TO);
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden({ timeout: 45_000 });
  await page.goto('/assessments/new');
  await page.getByPlaceholder('Search vendors...').fill(vendorName);
  await page.getByRole('button', { name: new RegExp(vendorName) }).click();
  await expect(page.getByText('Selected vendor')).toBeVisible();
  await page.getByRole('button', { name: 'Preview questionnaire' }).click();
  await page.getByRole('button', { name: 'Continue to Send' }).click();
  const to = (path) => page.waitForResponse(
    (r) => new URL(r.url()).pathname === path && r.request().method() === 'POST', { timeout: 45_000 },
  );
  // The invitation has to be queued as well: only a sent assessment can be answered.
  const [created, notified] = await Promise.all([
    to('/api/org/assessment-create'),
    to('/api/notify/mail'),
    page.getByRole('button', { name: 'Send assessment', exact: true }).click(),
  ]);
  expect(created.status()).toBe(200);
  expect(notified.status()).toBe(200);
  return String((await created.json()).assessmentId);
}

test('#481 remediation round on the commit staging serves', async ({ page, browser, target }) => {
  const { expectedSha } = assertJourneyRun({
    target: process.env.E2E_TARGET,
    sha: process.env.E2E_EXPECT_SHA,
    workflowSha: process.env.GITHUB_SHA,
    ref: process.env.GITHUB_REF,
    mailTo: process.env.E2E_MAIL_TO,
  });
  const round = remediationRoundMode(process.env.E2E_REMEDIATION_ROUND);
  const stamp = round.stamp || `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`;
  const vendorName = `E2E Journey ${stamp}`;
  const vendorContext = await browser.newContext({ baseURL: target.baseURL });
  let current = '';
  const step = async (name, run) => {
    current = name;
    const result = await run();
    console.log(`REMEDIATION ${name} PASS`);
    return result;
  };
  let failed = '';
  try {
    await step('staging serves the pinned commit', async () => {
      const health = await (await page.request.get('/api/health')).json();
      expect(health.release?.sourceSha).toBe(expectedSha);
      expect(health.release?.projectId).toBe('guardentra-staging');
    });
    await page.addInitScript(() => {
      try { localStorage.setItem('guardentra_guide_seen', 'true'); } catch { /* the guide may appear */ }
    });
    const authorization = await step('administrator signs in', () => signIn(page));
    const vendor = await vendorContext.newPage();
    let assessmentId = round.assessmentId || '';
    if (round.mode !== 'finish') {
      // Leftovers of earlier runs can fill the test workspace's vendor limit.
      await tidyJourneyVendors(page, target.baseURL, 'leftovers', { max: 12, budgetMs: 120_000 });
      assessmentId = await step('assessment sent', () => sendAssessment(page, vendorName));
      const link = await step('vendor link issued', () => vendorLinkPath(page.request, assessmentId, authorization));
      await step('vendor submits', () => vendorFirstSubmission(vendor, link));
      await step('reviewer sends it back', () => reviewerSendsBack(page, vendorName));
    }
    if (round.mode === 'leave') {
      console.log(`REMEDIATION left for later: ${assessmentId}:${stamp}`);
    } else {
      const link = await step('vendor link issued again', () => vendorLinkPath(page.request, assessmentId, authorization));
      await step('vendor corrects, saves, reloads and submits again', () => vendorCorrection(vendor, link));
      await step('reviewer sees the correction and approves', () => reviewerApprovesCorrection(page, vendorName));
      await tidyJourneyVendors(page, target.baseURL, 'own vendor', { exactName: vendorName, max: 1, budgetMs: 60_000 });
    }
  } catch (err) {
    // The raw error can carry the vendor's private link, so only its kind is printed.
    failed = `${current} (${/timeout/i.test(`${err?.name} ${err?.message}`) ? 'a wait timed out' : 'a check failed'})`;
  } finally {
    await vendorContext.close().catch(() => {});
  }
  if (failed) throw new Error(`Remediation round stopped at: ${failed}`);
});
