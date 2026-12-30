import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { emulatorSignIn, getDocFields, markEmailVerified, putDocFields, setStringFields } from '../../lib/emulatorAdmin.mjs';
import { pdfMentions, pdfText } from '../../lib/pdfText.mjs';
import { signUpCompany } from '../../lib/switchOnRounds.mjs';
import { resolveTarget } from '../../lib/targets.mjs';

// A partner's brand on client reports (#537): every button of the section, the plan limits,
// the report a client downloads, and what happens when things go wrong. Emulators only.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'Synthetic-Pass-123!';
const run = Date.now().toString(36);
const client = { name: 'Cora Client', company: `Brand Client ${run}`, email: `brand-client-${run}@example.test`, password: PASSWORD };
const partner = { name: 'Pat Partner', company: `Brand Partner ${run}`, email: `brand-partner-${run}@example.test`, password: PASSWORD };
const second = { name: 'Sam Second', company: `Brand Second ${run}`, email: `brand-second-${run}@example.test`, password: PASSWORD };
const str = (stringValue) => ({ stringValue });

// /api/partner answers 30 requests a minute per address. With partner workspaces on, the other
// specs of this suite use that budget too, and waiting a minute each time it runs out made this
// spec slow. So it calls from addresses of its own (the local server takes the caller's address
// from one forwarding hop) and moves to the next one before a budget is spent.
let addressNo = 1;
const address = () => `10.99.0.${addressNo}`;
let spent = 0;
async function room(needed) {
  if (spent + needed <= 24) return;
  addressNo += 1;
  spent = 0;
}
const calls = { push: () => { spent += 1; } };
const watch = async (context) => {
  // The report style route has a limit of its own and is not counted here.
  context.on('request', (r) => r.url().includes('/api/partner/') && !r.url().includes('/report-branding') && calls.push(Date.now()));
  await context.route('**/api/partner/**', (route) =>
    route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': address() } }));
};

const ids = {};
const uids = {};
const tokens = {};
async function api(who, method, path, body) {
  if (!path.startsWith('/report-branding')) {
    await room(1);
    calls.push(Date.now());
  }
  const headers = { 'Content-Type': 'application/json', 'X-Forwarded-For': address() };
  if (who) headers.Authorization = `Bearer ${tokens[who]}`;
  const r = await fetch(`${target.baseURL}/api/partner${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const clientBrand = async () => (await api('client', 'GET', `/report-branding?organizationId=${ids.client}`)).body;
const setPlan = (orgId, planId, status = 'active') => putDocFields(`partner_plans/${orgId}`, { planId: str(planId), status: str(status) });

async function signIn(page, who) {
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(who.email);
  await page.getByPlaceholder('Password').fill(who.password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
}
async function openPartners(page) {
  await room(5);
  await page.goto('/settings?section=partners');
  await expect(page.getByTestId('partner-workspaces-card')).toBeVisible({ timeout: 45_000 });
}
const choice = (page, label) => page.getByTestId('report-branding-section').getByRole('radio', { name: new RegExp(`^${label}`) });

async function downloadReport(page) {
  await room(3);
  await page.goto('/executive-reports');
  const button = page.getByTestId('reports-download-pdf');
  await expect(button).toBeVisible({ timeout: 45_000 });
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), button.click()]);
  return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
}

let partnerPage;
let clientPage;

test.beforeAll(async ({ browser }) => {
  const open = async (who, key) => {
    const context = await browser.newContext({ baseURL: target.baseURL, acceptDownloads: true });
    await watch(context);
    await context.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
    const page = await context.newPage();
    await signUpCompany(page, who);
    await expect(page.getByRole('heading', { level: 1 }).filter({ hasText: who.name.split(' ')[0] })).toBeVisible({ timeout: 45_000 });
    const { idToken, uid } = await emulatorSignIn(who.email, who.password);
    tokens[key] = idToken;
    uids[key] = uid;
    ids[key] = (await getDocFields(`users/${uid}`)).organizationId;
    return page;
  };
  clientPage = await open(client, 'client');
  partnerPage = await open(partner, 'partner');
  // Reports come with the Business plan; one vendor gives the report something to say.
  await setStringFields(`organizations/${ids.client}`, { planId: 'business', subscriptionStatus: 'active' });
  await putDocFields(`vendors/brand_vendor_${run}`, {
    organizationId: str(ids.client), name: str(`Brand Vendor ${run}`), category: str('SaaS'), criticality: str('High'),
    status: str('Active'), residualRiskLevel: str('High'), createdAt: str(new Date().toISOString()),
  });
});

test('P1 the section appears only with a client, and a partner without a plan can pick nothing', async () => {
  await openPartners(partnerPage);
  await expect(partnerPage.getByText('No client is connected to your company yet.')).toBeVisible();
  await expect(partnerPage.getByTestId('report-branding-section')).toHaveCount(0);
  const code = (await partnerPage.getByTestId('own-partner-code').innerText()).trim();
  expect(code).toBe(ids.partner);

  await openPartners(clientPage);
  await clientPage.getByLabel('Partner code').fill(code);
  await clientPage.getByRole('button', { name: 'Ask this partner' }).click();
  await expect(clientPage.getByText('Waiting for the partner to confirm.')).toBeVisible();
  // Asking opens nothing: no brand before the partner confirms.
  expect(await clientBrand()).toEqual({ mode: 'none', partnerName: null, logoPath: null });

  await openPartners(partnerPage);
  await partnerPage.getByRole('button', { name: `Confirm ${client.company}` }).click();
  const section = partnerPage.getByTestId('report-branding-section');
  await expect(section).toBeVisible();
  await expect(choice(partnerPage, 'Guardentra only')).toBeChecked();
  await expect(choice(partnerPage, 'Your company with Guardentra')).toBeDisabled();
  await expect(choice(partnerPage, 'Your company only')).toBeDisabled();
  await expect(section).toContainText('Part of the Growth partner plan.');
  await expect(section).toContainText('Part of the Scale partner plan.');

  // The screen is not the lock: the server refuses too.
  const refused = await api('partner', 'POST', '/branding', { mode: 'cobranded' });
  expect(refused.status).toBe(403);
  expect(refused.body).toMatchObject({ code: 'plan_feature_required', requiredPlan: 'growth' });
  expect(await clientBrand()).toMatchObject({ mode: 'none' });
});

test('P2 Growth: the partner picks "with Guardentra" and the client report carries both names', async () => {
  await setPlan(ids.partner, 'growth');
  await openPartners(partnerPage);
  const section = partnerPage.getByTestId('report-branding-section');
  await expect(choice(partnerPage, 'Your company only')).toBeDisabled();
  await choice(partnerPage, 'Your company with Guardentra').check();
  await expect(section.getByRole('status')).toHaveText('Saved. New reports use this style.');
  await expect(section).toContainText('Your company has no logo yet');

  // It is still picked after the page is opened again.
  await openPartners(partnerPage);
  await expect(choice(partnerPage, 'Your company with Guardentra')).toBeChecked();

  expect(await clientBrand()).toEqual({ mode: 'cobranded', partnerName: partner.company, logoPath: null });
  const report = await downloadReport(clientPage);
  expect(report.name).toMatch(/^guardentra-vendor-risk-report-.+\.pdf$/);
  expect(pdfText(report.bytes)).toContain(`${partner.company} with Guardentra`);
  // The check used for the white-label file below does find the name where it is.
  expect(pdfMentions(report.bytes, 'Guardentra')).toBe(true);
  expect(pdfMentions(report.bytes, `${partner.company} with Guardentra`)).toBe(true);

  const refused = await api('partner', 'POST', '/branding', { mode: 'whitelabel' });
  expect(refused.status).toBe(403);
  expect(refused.body).toMatchObject({ code: 'plan_feature_required', requiredPlan: 'scale' });
});

test('P3 Scale: "your company only" leaves no Guardentra in the file, its name or its properties', async () => {
  await setPlan(ids.partner, 'scale');
  await openPartners(partnerPage);
  await choice(partnerPage, 'Your company only').check();
  await expect(partnerPage.getByTestId('report-branding-section').getByRole('status')).toHaveText('Saved. New reports use this style.');

  expect(await clientBrand()).toMatchObject({ mode: 'whitelabel', partnerName: partner.company });
  const report = await downloadReport(clientPage);
  expect(report.name).toMatch(/^vendor-risk-report-.+\.pdf$/);
  expect(report.name.toLowerCase()).not.toContain('guardentra');
  expect(pdfText(report.bytes)).toContain(partner.company);
  expect(pdfMentions(report.bytes, 'Guardentra')).toBe(false);

  // Back to plain and forth again: every choice works in both directions.
  await choice(partnerPage, 'Guardentra only').check();
  await expect(partnerPage.getByTestId('report-branding-section').getByRole('status')).toBeVisible();
  expect(await clientBrand()).toMatchObject({ mode: 'none', partnerName: null });
  await choice(partnerPage, 'Your company only').check();
  await expect(partnerPage.getByTestId('report-branding-section').getByRole('status')).toBeVisible();
  expect(await clientBrand()).toMatchObject({ mode: 'whitelabel' });
  // The partner has put none of its people on the client: the client's style is not its to read.
  expect((await api('partner', 'GET', `/report-branding?organizationId=${ids.client}`)).status).toBe(403);
});

test('P3b the per-vendor report: the client and the person of the partner both get the partner style', async () => {
  // The client sends one questionnaire, so there is an assessment with a report.
  const vendorName = `Brand Report Vendor ${run}`;
  await markEmailVerified(uids.client);
  await clientPage.goto('/vendors');
  await clientPage.getByRole('button', { name: 'Add vendor' }).first().click();
  const form = clientPage.locator('form').filter({ hasText: 'Add Vendor' });
  await form.locator('input[name="name"]').fill(vendorName);
  await form.locator('input[name="primaryContactName"]').fill('Synthetic Contact');
  await form.locator('input[name="primaryContactEmail"]').fill(`brand-contact-${run}@example.test`);
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden({ timeout: 30_000 });
  await clientPage.goto('/assessments/new');
  await clientPage.getByPlaceholder('Search vendors...').fill(vendorName);
  await clientPage.getByRole('button', { name: new RegExp(vendorName) }).click();
  await clientPage.getByRole('button', { name: 'Preview questionnaire' }).click();
  await clientPage.getByRole('button', { name: 'Continue to Send' }).click();
  const [created] = await Promise.all([
    clientPage.waitForResponse((r) => r.url().endsWith('/api/org/assessment-create') && r.request().method() === 'POST'),
    clientPage.getByRole('button', { name: 'Send assessment', exact: true }).click(),
  ]);
  expect(created.status()).toBe(200);
  await clientPage.waitForURL(/\/assessments\?/);

  const vendorReport = async (page) => {
    await room(3);
    await page.goto('/assessments');
    await page.getByPlaceholder('Search assessments...').fill(vendorName);
    await page.getByRole('row').filter({ hasText: vendorName }).click();
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 60_000 }),
      page.getByTestId('download-vendor-report').click(),
    ]);
    await expect(page.getByText('PDF report downloaded.')).toBeVisible();
    return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
  };
  const whiteLabel = (report) => {
    expect(report.name.toLowerCase()).not.toContain('guardentra');
    expect(report.name).toMatch(/\.pdf$/);
    expect(pdfText(report.bytes)).toContain(partner.company);
    expect(pdfMentions(report.bytes, 'Guardentra')).toBe(false);
  };
  // The client's own person.
  whiteLabel(await vendorReport(clientPage));

  // The partner puts its own person on the client and works there.
  await putDocFields('system/partner_access', { enabled: { booleanValue: true } });
  await openPartners(partnerPage);
  const list = partnerPage.getByTestId('client-list');
  await list.getByLabel(/^Team member for /).selectOption({ label: partner.name });
  await list.getByRole('button', { name: 'Give access' }).click();
  await expect(list.getByRole('button', { name: `End access for ${partner.name}` })).toBeVisible({ timeout: 30_000 });
  await room(6);
  await partnerPage.goto('/vendors');
  const bar = partnerPage.getByTestId('workspace-bar');
  await expect(bar).toBeVisible({ timeout: 45_000 });
  await bar.getByLabel('Work in').selectOption({ label: client.company });
  await bar.getByRole('button').click();
  await expect(bar).toContainText('as partner staff', { timeout: 30_000 });
  whiteLabel(await vendorReport(partnerPage));

  // Co-branded for the partner's person too, then back to how P4 expects it.
  expect((await api('partner', 'POST', '/branding', { mode: 'cobranded' })).status).toBe(200);
  const both = await vendorReport(partnerPage);
  expect(both.name.toLowerCase()).toContain('guardentra');
  expect(pdfText(both.bytes)).toContain(`${partner.company} with Guardentra`);
  expect((await api('partner', 'POST', '/branding', { mode: 'whitelabel' })).status).toBe(200);

  // Leaving the client workspace: the partner's own workspace is never branded by this setting.
  // (The open review covers the bar, as it covers the rest of the header, so leave from the list.)
  await room(4);
  await partnerPage.goto('/vendors');
  await expect(bar).toContainText('as partner staff', { timeout: 30_000 });
  await bar.getByRole('button').click();
  await expect(bar).not.toContainText('as partner staff', { timeout: 30_000 });
  expect((await api('partner', 'GET', '/report-branding')).body).toMatchObject({ mode: 'none', partnerName: null });
});

test('P4 breaking it: bad requests, a smaller plan, a failing check and a save that fails', async () => {
  // Requests the screens never send.
  expect((await api('partner', 'POST', '/branding', { mode: 'platform' })).status).toBe(400);
  expect((await api('partner', 'POST', '/branding', {})).status).toBe(400);
  expect((await api('partner', 'POST', '/branding', { mode: ['whitelabel'] })).status).toBe(400);
  expect((await api(null, 'GET', `/report-branding?organizationId=${ids.client}`)).status).toBe(401);
  expect((await api(null, 'POST', '/branding', { mode: 'none' })).status).toBe(401);
  // Another company's style is nobody else's to read.
  expect((await api('client', 'GET', `/report-branding?organizationId=${ids.partner}`)).status).toBe(403);
  expect((await api('client', 'GET', `/report-branding?organizationId=${ids.client}&organizationId=${ids.partner}`)).status).toBe(403);
  // Naming no workspace means the caller's own.
  expect((await api('client', 'GET', '/report-branding')).body).toMatchObject({ mode: 'whitelabel', partnerName: partner.company });
  // A client cannot set its partner's style, only its own (which no client report uses).
  expect(await clientBrand()).toMatchObject({ mode: 'whitelabel', partnerName: partner.company });

  // A smaller plan: the stored pick stays, the report falls back to what the plan covers.
  await setPlan(ids.partner, 'growth');
  expect(await clientBrand()).toMatchObject({ mode: 'cobranded', partnerName: partner.company });
  await openPartners(partnerPage);
  await expect(choice(partnerPage, 'Your company only')).toBeChecked();
  await expect(partnerPage.getByTestId('report-branding-section')).toContainText('Until then, reports use the plainer style your plan includes.');
  await setPlan(ids.partner, 'launch');
  expect(await clientBrand()).toMatchObject({ mode: 'none', partnerName: null });
  await setPlan(ids.partner, 'scale', 'cancelled');
  expect(await clientBrand()).toMatchObject({ mode: 'none', partnerName: null });
  await setPlan(ids.partner, 'scale');
  expect(await clientBrand()).toMatchObject({ mode: 'whitelabel' });

  // The style check fails twice: no report is made, so never a Guardentra report by accident.
  let failures = 2;
  await clientPage.route('**/api/partner/report-branding**', (route) =>
    failures-- > 0 ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' }) : route.fallback());
  await room(4);
  await clientPage.goto('/executive-reports');
  const button = clientPage.getByTestId('reports-download-pdf');
  await expect(button).toBeVisible({ timeout: 45_000 });
  let downloads = 0;
  const count = () => { downloads += 1; };
  clientPage.on('download', count);
  await button.click();
  await expect(clientPage.getByText('Could not create the report. Please try again.')).toBeVisible({ timeout: 30_000 });
  expect(downloads).toBe(0);
  await expect(button).toBeEnabled();
  // It fails once and then answers: the one retry gets the report, in the partner's style.
  failures = 1;
  const [download] = await Promise.all([clientPage.waitForEvent('download', { timeout: 60_000 }), button.click()]);
  expect(download.suggestedFilename().toLowerCase()).not.toContain('guardentra');
  clientPage.off('download', count);
  await clientPage.unroute('**/api/partner/report-branding**');

  // A save that fails puts the old choice back and says so.
  await openPartners(partnerPage);
  await partnerPage.route('**/api/partner/branding', (route) =>
    route.request().method() === 'POST' ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' }) : route.fallback());
  await choice(partnerPage, 'Guardentra only').click();
  await expect(partnerPage.getByTestId('report-branding-section').getByRole('alert')).toBeVisible();
  await expect(choice(partnerPage, 'Your company only')).toBeChecked();
  await partnerPage.unroute('**/api/partner/branding');
  expect(await clientBrand()).toMatchObject({ mode: 'whitelabel' });

  // Two quick clicks end on one answer that the server and the screen agree on.
  await choice(partnerPage, 'Your company with Guardentra').click();
  await choice(partnerPage, 'Guardentra only').click({ force: true }).catch(() => {});
  await expect(partnerPage.getByTestId('report-branding-section').getByRole('status')).toBeVisible();
  const shown = (await choice(partnerPage, 'Your company with Guardentra').isChecked()) ? 'cobranded' : 'none';
  expect((await clientBrand()).mode).toBe(shown);
});

test('P5 two branded partners mean a plain report, and removing the partner ends its brand', async ({ browser }) => {
  expect((await api('partner', 'POST', '/branding', { mode: 'whitelabel' })).status).toBe(200);
  const context = await browser.newContext({ baseURL: target.baseURL });
  await watch(context);
  const page = await context.newPage();
  await signUpCompany(page, second);
  await expect(page.getByRole('heading', { level: 1 }).filter({ hasText: 'Sam' })).toBeVisible({ timeout: 45_000 });
  const { idToken, uid } = await emulatorSignIn(second.email, second.password);
  tokens.second = idToken;
  ids.second = (await getDocFields(`users/${uid}`)).organizationId;
  await context.close();
  await setPlan(ids.second, 'elite');
  expect((await api('client', 'POST', '/links/accept', { partnerOrgId: ids.second })).status).toBe(200);
  // A partner that was only asked cannot brand anything yet.
  expect((await api('second', 'POST', '/branding', { mode: 'whitelabel' })).status).toBe(200);
  expect(await clientBrand()).toMatchObject({ mode: 'whitelabel', partnerName: partner.company });
  expect((await api('second', 'POST', '/links/confirm', { clientOrgId: ids.client })).status).toBe(200);
  // Two partners with a style on: nobody's brand, rather than a guess.
  expect(await clientBrand()).toEqual({ mode: 'none', partnerName: null, logoPath: null });
  expect((await api('second', 'POST', '/branding', { mode: 'none' })).status).toBe(200);
  expect(await clientBrand()).toMatchObject({ mode: 'whitelabel', partnerName: partner.company });

  // The client removes the first partner on the screen.
  await openPartners(clientPage);
  await clientPage.getByRole('button', { name: `Remove ${partner.company}` }).click();
  await Promise.all([
    clientPage.waitForResponse((r) => r.url().includes('/api/partner/links/remove') && r.ok()),
    clientPage.getByRole('button', { name: 'Yes, remove' }).click(),
  ]);
  await expect(clientPage.getByTestId('partner-list')).not.toContainText(partner.company);
  expect(await clientBrand()).toEqual({ mode: 'none', partnerName: null, logoPath: null });
  const report = await downloadReport(clientPage);
  expect(report.name).toMatch(/^guardentra-vendor-risk-report-/);
  expect(pdfText(report.bytes)).not.toContain(partner.company);

  // With no client left the section is gone again.
  await openPartners(partnerPage);
  await expect(partnerPage.getByTestId('report-branding-section')).toHaveCount(0);
});
