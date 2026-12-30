/**
 * Opens the two made-up staging companies that are kept on a paid plan (lib/paidCompanies.mjs).
 * Manual dispatch only. E2E_CREATE_COMPANIES = "yes" signs up a company that does not exist yet
 * (one account and one verification email to our own mailbox each); otherwise it only signs in.
 *
 * Public output is limited to fixed step names. Nothing is uploaded.
 */
import { test, expect } from '../../lib/fixtures.mjs';
import { assertJourneyRun } from '../../lib/journeyGuard.mjs';
import { PAID_COMPANIES, paidCompanyLogin } from '../../lib/paidCompanies.mjs';
import { NAME_UNREADABLE, NOT_THERE, WRONG_WORKSPACE, openPaidCompany } from '../../lib/paidCompaniesRound.mjs';

test('the made-up paid companies can be signed in to', async ({ browser, request, target }) => {
  const adminEmail = process.env.E2E_ADMIN_EMAIL;
  const { expectedSha } = assertJourneyRun({
    target: process.env.E2E_TARGET,
    sha: process.env.E2E_EXPECT_SHA,
    workflowSha: process.env.GITHUB_SHA,
    ref: process.env.GITHUB_REF,
    mailTo: adminEmail,
  });
  const wanted = process.env.E2E_CREATE_COMPANIES || 'no';
  if (wanted !== 'yes' && wanted !== 'no') throw new Error('create_companies must be yes or blank.');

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
  let failed = '';
  try {
    for (const which of Object.keys(PAID_COMPANIES)) {
      failed = which;
      const login = paidCompanyLogin(which, { adminEmail, adminPassword: process.env.E2E_ADMIN_PASSWORD });
      console.log(`PAID_COMPANY ${which} ${await openPaidCompany(newPage, login, target, { create: wanted === 'yes' })} PASS`);
    }
    failed = '';
  } catch (err) {
    // The raw error can carry a typed value, so only its kind is printed.
    const known = [NOT_THERE, WRONG_WORKSPACE, NAME_UNREADABLE].find((text) => err?.message === text);
    failed += ` (${known || (/timeout/i.test(`${err?.name} ${err?.message}`) ? 'a wait timed out' : 'a check failed')})`;
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
  }
  if (failed) throw new Error(`Paid companies stopped at: ${failed}`);
});
