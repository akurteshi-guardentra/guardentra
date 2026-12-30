/**
 * Reports follow the plan on staging (#535): the made-up Enterprise company gets the page and the
 * PDF report, and the regression account, which stays on Free, gets the plan notice and nothing else.
 * Runs with the paid-companies suite (manual dispatch only). It reads and downloads; it adds,
 * changes and deletes nothing in either workspace.
 *
 * Public output is limited to fixed step names. Nothing is uploaded.
 */
import { readFile } from 'node:fs/promises';
import { test, expect } from '../../lib/fixtures.mjs';
import { assertJourneyRun } from '../../lib/journeyGuard.mjs';
import { paidCompanyLogin } from '../../lib/paidCompanies.mjs';
import { signInPaidCompany } from '../../lib/paidCompaniesRound.mjs';

// A run that creates the companies leaves them on the sign-up plan until an operator sets the paid
// plan, so Reports cannot be proven in that same run.
test.skip(process.env.E2E_CREATE_COMPANIES === 'yes', 'A creating run cannot prove Reports: the new company has no paid plan yet.');

test('Reports: the paid company gets the page and the PDF, the Free account gets the plan notice', async ({ browser, request, target }) => {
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
    const context = await browser.newContext({ baseURL: target.baseURL, acceptDownloads: true });
    contexts.push(context);
    await context.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
    return context.newPage();
  };
  let failed = 'paid company: sign in';
  try {
    // 1. Enterprise includes Reports.
    const paid = await newPage();
    const login = paidCompanyLogin('enterprise', { adminEmail, adminPassword });
    if (!(await signInPaidCompany(paid, login, target))) throw new Error('not there');
    failed = 'paid company: the Reports page';
    await paid.goto('/executive-reports');
    await expect(paid.getByRole('heading', { level: 1, name: 'Reports' })).toBeVisible({ timeout: 60_000 });
    const pdfButton = paid.getByTestId('reports-download-pdf');
    await expect(pdfButton).toBeVisible({ timeout: 60_000 });
    await expect(paid.getByTestId('reports-download-csv')).toBeVisible();
    await expect(paid.getByTestId('reports-plan-notice')).toHaveCount(0);
    console.log('REPORTS paid-company page PASS');

    failed = 'paid company: the PDF report';
    const [download] = await Promise.all([paid.waitForEvent('download', { timeout: 90_000 }), pdfButton.click()]);
    expect(download.suggestedFilename()).toMatch(/^guardentra-vendor-risk-report-.+\.pdf$/);
    const bytes = await readFile(await download.path());
    expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(bytes.length).toBeGreaterThan(1500);
    console.log('REPORTS paid-company pdf PASS');

    // 2. The regression account stays on Free: the notice, no numbers, no download.
    failed = 'free account: sign in';
    const free = await newPage();
    await free.goto('/login');
    await free.getByPlaceholder('Email Address').fill(adminEmail);
    await free.getByPlaceholder('Password').fill(adminPassword);
    await free.getByRole('button', { name: 'Sign In', exact: true }).click();
    await free.waitForURL(/\/dashboard/, { timeout: 90_000 });
    failed = 'free account: the plan notice';
    await free.goto('/executive-reports');
    await expect(free.getByTestId('reports-plan-notice')).toContainText('Reports come with the Business plan', { timeout: 60_000 });
    await expect(free.getByTestId('reports-download-pdf')).toHaveCount(0);
    await expect(free.getByTestId('reports-download-csv')).toHaveCount(0);
    await expect(free.getByTestId('reports-coverage')).toHaveCount(0);
    console.log('REPORTS free-account notice PASS');
    failed = '';
  } catch (err) {
    // The raw error can carry a typed value, so only its kind is printed.
    failed += /timeout/i.test(`${err?.name} ${err?.message}`) ? ' (a wait timed out)' : ' (a check failed)';
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
  }
  if (failed) throw new Error(`Reports on staging stopped at: ${failed}`);
});
