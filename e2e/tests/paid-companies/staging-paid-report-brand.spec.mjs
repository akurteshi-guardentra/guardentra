/**
 * A partner's brand on client reports follows the partner plan on staging (#537): the made-up
 * Elite partner connects to the made-up Enterprise company, picks "your company only" and then
 * "with Guardentra", and the report the client downloads carries that style. The regression
 * account, which has no partner plan, is refused both styles.
 * Runs with the paid-companies suite (manual dispatch only). The two companies are shared, so the
 * run ends by putting the style back to "Guardentra only" and removing the connection it made.
 *
 * Public output is limited to fixed step names. Nothing is uploaded; no token or address is printed.
 */
import { readFile } from 'node:fs/promises';
import { request as playwrightRequest } from '@playwright/test';
import { test, expect } from '../../lib/fixtures.mjs';
import { assertJourneyRun } from '../../lib/journeyGuard.mjs';
import { paidCompanyLogin } from '../../lib/paidCompanies.mjs';
import { signInPaidCompany } from '../../lib/paidCompaniesRound.mjs';
import { pdfMentions, pdfText } from '../../lib/pdfText.mjs';

// A run that creates the companies leaves them without a paid plan, so nothing can be proven in it.
test.skip(process.env.E2E_CREATE_COMPANIES === 'yes', 'A creating run cannot prove the report brand: the new company has no plan yet.');

/** The sign-in answer carries the token the app itself sends; it stays in memory. */
function tokenFrom(page) {
  return new Promise((resolve) => {
    page.on('response', async (r) => {
      if (!r.url().includes('accounts:signInWithPassword') || !r.ok()) return;
      resolve((await r.json().catch(() => ({}))).idToken || '');
    });
  });
}

// What the run changed on the two shared companies, for the tidy-up below.
const tokens = {};
const made = { baseURL: '', partnerCode: '', connected: false, styled: false };

/** /api/partner answers 30 requests a minute per address: one wait and one more try on "too many". */
async function partnerApi(request, token, method, path, data) {
  for (let attempt = 0; ; attempt += 1) {
    const r = await request.fetch(`/api/partner${path}`, { method, data, headers: { Authorization: `Bearer ${token}` } });
    if (r.status() !== 429 || attempt === 1) return { status: r.status(), body: await r.json().catch(() => ({})) };
    await new Promise((resolve) => setTimeout(resolve, 61_000));
  }
}

// The companies are shared: the style goes back and the connection this run made ends, also when
// the test above failed or ran out of time (its own request fixture is gone by then).
test.afterAll(async () => {
  if (!made.styled && !made.connected) return;
  const request = await playwrightRequest.newContext({ baseURL: made.baseURL });
  let tidy = true;
  try {
    if (made.styled) tidy = (await partnerApi(request, tokens.partner, 'POST', '/branding', { mode: 'none' }).catch(() => ({}))).status === 200 && tidy;
    if (made.connected) {
      tidy = (await partnerApi(request, tokens.client, 'POST', '/links/remove', { partnerOrgId: made.partnerCode }).catch(() => ({}))).status === 200 && tidy;
    }
  } finally {
    await request.dispose();
  }
  if (!tidy) throw new Error('Report brand on staging: the style or the connection was not put back.');
  console.log('REPORT-BRAND tidy up PASS');
});

test('Report brand: the Elite partner brands the client report, an account without a partner plan cannot', async ({ browser, request, target }) => {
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

  made.baseURL = target.baseURL;
  const api = (token, method, path, data) => partnerApi(request, token, method, path, data);
  const contexts = [];
  const newPage = async () => {
    const context = await browser.newContext({ baseURL: target.baseURL, acceptDownloads: true });
    contexts.push(context);
    await context.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
    return context.newPage();
  };
  let partnerCode = '';
  let failed = 'partner: sign in';
  try {
    // 1. Both companies sign in.
    const partner = await newPage();
    const partnerToken = tokenFrom(partner);
    if (!(await signInPaidCompany(partner, paidCompanyLogin('partner', { adminEmail, adminPassword }), target))) throw new Error('not there');
    tokens.partner = await partnerToken;
    failed = 'client: sign in';
    const client = await newPage();
    const clientToken = tokenFrom(client);
    if (!(await signInPaidCompany(client, paidCompanyLogin('enterprise', { adminEmail, adminPassword }), target))) throw new Error('not there');
    tokens.client = await clientToken;
    expect(tokens.partner && tokens.client).toBeTruthy();

    // 2. The client asks for the partner by its code and the partner confirms.
    failed = 'connect: the partner code';
    const before = await api(tokens.partner, 'GET', '/overview');
    expect(before.status).toBe(200);
    made.partnerCode = partnerCode = String(before.body.partnerCode || '');
    expect(partnerCode).not.toBe('');
    failed = 'connect: the client asks';
    expect((await api(tokens.client, 'POST', '/links/accept', { partnerOrgId: partnerCode })).status).toBe(200);
    made.connected = true;
    failed = 'connect: the partner confirms';
    const asked = await api(tokens.partner, 'GET', '/overview');
    const named = (rows) => (Array.isArray(rows) ? rows : []).find((row) => row?.clientName === 'E2E Paid Enterprise');
    const waiting = named(asked.body.requests);
    const clientOrgId = String((waiting || named(asked.body.clients))?.clientOrgId || '');
    expect(clientOrgId).not.toBe('');
    if (waiting) expect((await api(tokens.partner, 'POST', '/links/confirm', { clientOrgId })).status).toBe(200);
    // A run that was cut off may have left a style on.
    expect((await api(tokens.partner, 'POST', '/branding', { mode: 'none' })).status).toBe(200);
    made.styled = true;
    console.log('REPORT-BRAND connect PASS');

    // 3. The partner picks "your company only" on the screen; the client's report names no Guardentra.
    failed = 'partner: the choice on the Partners page';
    await partner.goto('/settings?section=partners');
    const section = partner.getByTestId('report-branding-section');
    await expect(section).toBeVisible({ timeout: 60_000 });
    await section.getByRole('radio', { name: /^Your company only/ }).check();
    await expect(section.getByRole('status')).toHaveText('Saved. New reports use this style.', { timeout: 60_000 });
    failed = 'client: the style the server gives';
    const white = await api(tokens.client, 'GET', `/report-branding?organizationId=${encodeURIComponent(clientOrgId)}`);
    expect(white.body).toMatchObject({ mode: 'whitelabel', partnerName: 'E2E Paid Partner' });
    failed = 'client: the white-label report';
    await client.goto('/executive-reports');
    const pdfButton = client.getByTestId('reports-download-pdf');
    await expect(pdfButton).toBeVisible({ timeout: 60_000 });
    const [whiteFile] = await Promise.all([client.waitForEvent('download', { timeout: 90_000 }), pdfButton.click()]);
    expect(whiteFile.suggestedFilename()).toMatch(/^vendor-risk-report-.+\.pdf$/);
    const whiteBytes = await readFile(await whiteFile.path());
    expect(whiteBytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pdfText(whiteBytes)).toContain('E2E Paid Partner');
    expect(pdfMentions(whiteBytes, 'Guardentra')).toBe(false);
    console.log('REPORT-BRAND white-label report PASS');

    // 4. "With Guardentra": both names, the usual file name.
    failed = 'partner: the co-branded choice';
    await section.getByRole('radio', { name: /^Your company with Guardentra/ }).check();
    await expect(section.getByRole('status')).toHaveText('Saved. New reports use this style.', { timeout: 60_000 });
    failed = 'client: the co-branded report';
    await expect(client.getByText('Report downloaded.')).toBeVisible({ timeout: 60_000 });
    const [bothFile] = await Promise.all([client.waitForEvent('download', { timeout: 90_000 }), pdfButton.click()]);
    expect(bothFile.suggestedFilename()).toMatch(/^guardentra-vendor-risk-report-.+\.pdf$/);
    expect(pdfText(await readFile(await bothFile.path()))).toContain('E2E Paid Partner with Guardentra');
    console.log('REPORT-BRAND co-branded report PASS');

    // 5. The regression account has no partner plan: the server refuses both styles.
    failed = 'account without a partner plan: sign in';
    const free = await newPage();
    const freeToken = tokenFrom(free);
    await free.goto('/login');
    await free.getByPlaceholder('Email Address').fill(adminEmail);
    await free.getByPlaceholder('Password').fill(adminPassword);
    await free.getByRole('button', { name: 'Sign In', exact: true }).click();
    await free.waitForURL(/\/dashboard/, { timeout: 90_000 });
    tokens.free = await freeToken;
    failed = 'account without a partner plan: both styles refused';
    for (const mode of ['cobranded', 'whitelabel']) {
      const refused = await api(tokens.free, 'POST', '/branding', { mode });
      expect(refused.status).toBe(403);
      expect(refused.body?.code).toBe('plan_feature_required');
    }
    expect((await api(tokens.free, 'GET', '/report-branding')).body).toMatchObject({ mode: 'none', partnerName: null });
    console.log('REPORT-BRAND no-plan refusal PASS');
    failed = '';
  } catch (err) {
    // The raw error can carry a typed value, so only its kind is printed.
    failed += /timeout/i.test(`${err?.name} ${err?.message}`) ? ' (a wait timed out)' : ' (a check failed)';
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
  }
  if (failed) throw new Error(`Report brand on staging stopped at: ${failed}`);
});
