import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import { emulatorSignIn, markEmailVerified, waitForProfile } from '../../lib/emulatorAdmin.mjs';
import { describeOpenPages, failOnHardFindings, lookAt, ownAddress, watchProblems } from '../../lib/lookCheck.mjs';
import { answer, approveOpenReview, saveDraft, vendorLinkPath } from '../../lib/remediationRound.mjs';

// Look check, part 2: realistic names, every dialog, filled settings cards, Audit Lab
// with a report, a member, partner staff, queued emails and the PDF report.
// Each step stands alone: one that cannot be reached is written down and the walk goes on.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'look-check runs only against E2E_TARGET=emulator');

const PASSWORD = 'Synthetic-Pass-123!';
const run = Date.now().toString(36);
const out = process.env.LOOK_OUT || path.resolve('look-out');
const adminEmail = `look2-admin-${run}@example.test`;
const memberEmail = `look2-member-${run}@example.test`;
const partnerEmail = `look2-partner-${run}@example.test`;
const V = ['Alpenland Telekom Business Solutions GmbH', 'Northwind Cloud Hosting', 'Acme Payroll Services', 'Brightline HR'];
const PAGES = [
  ['/dashboard', 'dashboard'], ['/vendors', 'vendors'], ['/assessments', 'assessments'], ['/assessments/new', 'new-assessment'],
  ['/assessments/triage', 'risk-triage'], ['/audit-readiness', 'audit-lab'], ['/executive-reports', 'reports'], ['/settings', 'settings'], ['/pricing', 'pricing'], ['/docs', 'product-guide'],
];

// A step that cannot be reached must not stop the pictures of the later steps, but it
// must not pass unseen either: the names are collected and fail the run at the end.
const notReached = [];
async function step(name, fn) {
  try {
    await fn();
  } catch (e) {
    const line = `${name}: ${String(e.message).split('\n')[0].slice(0, 300)}`;
    notReached.push(line);
    mkdirSync(out, { recursive: true });
    appendFileSync(path.join(out, 'not-reached.txt'), `${line}\n`);
    // No trace is saved, so say here what the pages showed at that moment.
    console.log(`\n[look check] step not reached: ${line}\n${await describeOpenPages()}\n`);
  }
}
function failOnStepsNotReached() {
  if (notReached.length) throw new Error(`The look check could not reach ${notReached.length} step(s):\n${notReached.join('\n')}`);
}
async function signUp(browser, name, company, email) {
  const ctx = await browser.newContext();
  await ownAddress(ctx);
  const p = await ctx.newPage();
  await p.goto('/login');
  await p.getByRole('button', { name: 'Create one' }).click();
  await p.getByPlaceholder('Full Name').fill(name);
  await p.getByLabel('Company name').fill(company);
  await p.getByPlaceholder('Email Address').fill(email);
  await p.getByPlaceholder('Password').fill(PASSWORD);
  await p.getByRole('button', { name: 'Create Account' }).click();
  await p.waitForURL(/\/dashboard/, { timeout: 45_000 });
  await ctx.close();
  const { uid } = await emulatorSignIn(email, PASSWORD);
  await markEmailVerified(uid);
  return uid;
}
async function signedIn(browser, email) {
  const ctx = await browser.newContext({ acceptDownloads: true });
  await ownAddress(ctx);
  const p = await ctx.newPage();
  watchProblems(p);
  await p.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  await p.goto('/login');
  await p.getByPlaceholder('Email Address').fill(email);
  await p.getByPlaceholder('Password').fill(PASSWORD);
  await p.getByRole('button', { name: 'Sign In', exact: true }).click();
  await p.waitForURL(/\/dashboard/, { timeout: 45_000 });
  return p;
}
const h1 = (page) => expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 30_000 });
const dialogShot = async (page, name, who = 'admin') => {
  await page.waitForTimeout(700);
  await lookAt(page, name, { who });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
};

const OFFICE_LAPTOPS = [
  // 1180 and 1279 sit right at the widths where the lists change from cards to a table.
  { name: 'laptop-1180', width: 1180, height: 720 },
  { name: 'laptop-1366', width: 1366, height: 768 },
  { name: 'laptop-1280', width: 1280, height: 720 },
  { name: 'laptop-1536', width: 1536, height: 864 },
];

test('roles and states', async ({ browser }) => {
  test.setTimeout(40 * 60 * 1000);
  await signUp(browser, 'Alex Morgan', 'Harbor Health Systems', adminEmail);
  const page = await signedIn(browser, adminEmail);
  let auth = '';
  const links = {};

  for (const [i, name] of V.entries()) {
    await step(`add vendor ${name}`, async () => {
      await page.goto('/vendors');
      await h1(page);
      await page.waitForTimeout(800);
      await page.getByRole('button', { name: 'Add vendor' }).first().click();
      const form = page.locator('form').filter({ hasText: 'Add Vendor' });
      await form.locator('input[name="name"]').fill(name);
      await form.locator('input[name="primaryContactName"]').fill(['Katharina Schneider-Lehmann', 'Dana Whitfield', 'Marcus Reed', 'Priya Nair'][i]);
      await form.locator('input[name="primaryContactEmail"]').fill(`${['katharina.schneider-lehmann', 'dana', 'marcus', 'priya'][i]}.${run}@${['telekom-business-solutions', 'northwind', 'acme', 'brightline'][i]}.example.test`);
      await form.getByRole('button', { name: 'Create', exact: true }).click();
      await expect(form).toBeHidden({ timeout: 30_000 });
      await page.waitForTimeout(1200);
    });
  }
  for (const name of V.slice(0, 3)) {
    await step(`send to ${name}`, async () => {
      await page.goto('/assessments/new');
      await page.getByPlaceholder('Search vendors...').fill(name);
      await page.getByRole('button', { name: new RegExp(name) }).first().click();
      await expect(page.getByText('Selected vendor')).toBeVisible();
      await page.getByRole('button', { name: 'Preview questionnaire' }).click();
      await page.getByRole('button', { name: 'Continue to Send' }).click();
      const [created] = await Promise.all([
        page.waitForResponse((r) => r.url().endsWith('/api/org/assessment-create') && r.request().method() === 'POST'),
        page.getByRole('button', { name: 'Send assessment', exact: true }).click(),
      ]);
      auth = (await created.request().allHeaders()).authorization || '';
      links[name] = await vendorLinkPath(page.request, String((await created.json()).assessmentId), auth);
      await page.waitForTimeout(1200);
    });
  }
  // Vendor 1 submits everything; the reviewer approves it. Vendor 2 submits and waits for review.
  for (const name of V.slice(0, 2)) {
    await step(`vendor submits ${name}`, async () => {
      const ctx = await browser.newContext();
      await ownAddress(ctx);
      const v = await ctx.newPage();
      await v.goto(links[name]);
      await v.getByRole('button', { name: 'Start Questionnaire', exact: true }).click();
      await answer(v, 'Yes');
      const next = v.getByRole('button', { name: 'Next Question' });
      for (let i = 0; i < 200 && (await next.isVisible()); i += 1) {
        const title = v.getByRole('main').locator('h2').first();
        const previous = await title.innerText();
        await next.click();
        await expect(title).not.toHaveText(previous);
        await answer(v, i % 9 === 3 ? 'No' : 'Yes');
        if (i % 9 === 3) await v.locator('textarea').first().fill('Planned for the second quarter; tracked in our risk register.');
      }
      await saveDraft(v);
      if (!(await v.getByTestId('portal-review-step').isVisible())) await v.getByTestId('portal-review-step-link').click();
      await v.getByRole('checkbox', { name: /answers and evidence provided are accurate/i }).check();
      await v.getByRole('checkbox', { name: /authorized to respond/i }).check();
      await v.getByPlaceholder('Your name').fill('Katharina Schneider-Lehmann');
      await v.getByRole('button', { name: 'Submit', exact: true }).click();
      await expect(v.getByText('Submission received', { exact: true })).toBeVisible({ timeout: 30_000 });
      await ctx.close();
    });
  }
  const openReview = async (p, name) => {
    await p.goto('/assessments');
    await p.getByPlaceholder('Search assessments...').fill(name);
    await p.getByRole('row').filter({ hasText: name }).getByRole('button', { name: 'Review', exact: true }).click();
    await expect(p.getByText('Your decision', { exact: true })).toBeVisible({ timeout: 45_000 });
  };
  await step('review: scroll through the panel', async () => {
    await openReview(page, V[0]);
    const scroller = page.getByRole('dialog').locator('*').filter({ has: page.getByText('Your decision', { exact: true }) }).last();
    for (const [i, name] of ['Approve', 'Conditional', 'Reject'].entries()) {
      await page.getByRole('button', { name, exact: true }).click();
      await page.getByText('Residual risk').first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      await lookAt(page, `review2/0${i + 1}-decision-${name.toLowerCase()}`, { who: 'admin' });
    }
    await scroller.count();
    await approveOpenReview(page);
    await page.waitForTimeout(1500);
    await lookAt(page, 'review2/04-after-approve', { who: 'admin' });
    await openReview(page, V[0]).catch(() => {});
    await page.waitForTimeout(1500);
    await lookAt(page, 'review2/05-decision-recorded', { who: 'admin' });
    await page.keyboard.press('Escape');
  });
  await step('pdf report', async () => {
    await page.goto('/assessments');
    await page.getByPlaceholder('Search assessments...').fill(V[0]);
    await page.getByRole('row').filter({ hasText: V[0] }).getByRole('button', { name: 'Review', exact: true }).click();
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.getByTestId('download-vendor-report').click()]);
    const dir = path.join(out, 'pictures', 'pdf');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'vendor-report.pdf');
    await download.saveAs(file);
    execFileSync('pdftoppm', ['-png', '-r', '70', file, path.join(dir, 'vendor-report')]);
    await page.keyboard.press('Escape');
  });

  await step('realistic names: lists', async () => {
    for (const [p, n] of PAGES.slice(0, 3)) {
      await page.goto(p);
      await h1(page);
      await page.waitForTimeout(1500);
      await lookAt(page, `realistic/${n}`, { who: 'admin' });
      // The widths most office laptops have. Lists with many columns break here first.
      await lookAt(page, `realistic/${n}`, { who: 'admin', sizes: OFFICE_LAPTOPS });
    }
  });
  if (process.env.LOOK_ONLY_LISTS) {
    failOnStepsNotReached();
    return failOnHardFindings();
  }

  // Vendors page dialogs.
  const vendorsPage = async () => {
    await page.goto('/vendors');
    await h1(page);
    await page.waitForTimeout(1000);
  };
  for (const [name, open] of [
    ['bulk-import', (p) => p.getByRole('button', { name: 'Bulk', exact: true }).click()],
    ['invite-vendor', (p) => p.getByRole('button', { name: 'Invite', exact: true }).click()],
    ['more-filters', (p) => p.getByRole('button', { name: 'More Filters' }).click()],
    ['row-more-actions', (p) => p.getByRole('button', { name: `More actions for ${V[0]}` }).click()],
    ['change-contact', async (p) => {
      await p.getByRole('button', { name: `More actions for ${V[0]}` }).click();
      await p.getByRole('button', { name: 'Change contact', exact: true }).click();
    }],
    ['outside-checks', (p) => p.getByRole('button', { name: new RegExp(`for ${V[0]}\\. Open the outside checks`) }).click()],
    // "Archive vendor" asks with the browser's own confirm box, which has no page to photograph.
    ['selected-vendors-bar', async (p) => {
      await p.getByRole('checkbox', { name: 'Select all vendors on this page' }).check();
    }],
    ['bulk-send', async (p) => {
      await p.getByRole('checkbox', { name: 'Select all vendors on this page' }).check();
      await p.getByTestId('vendor-selection-bar').getByRole('button').first().click();
    }],
  ]) {
    await step(`dialog ${name}`, async () => {
      await vendorsPage();
      await open(page);
      await dialogShot(page, `dialogs/vendors-${name}`);
    });
  }
  await step('dialog change due date', async () => {
    await page.goto('/assessments');
    await page.getByRole('button', { name: `Change due date for ${V[2]}` }).first().click();
    await dialogShot(page, 'dialogs/assessments-change-due-date');
  });
  await step('reminder sent', async () => {
    await page.goto('/assessments');
    await page.getByRole('button', { name: `Send reminder to ${V[2]}` }).first().click();
    await page.waitForTimeout(1500);
    await lookAt(page, 'dialogs/assessments-after-reminder', { who: 'admin' });
  });

  // Settings: filled cards.
  await step('settings: vendor standard', async () => {
    await page.goto('/settings');
    const card = page.getByTestId('vendor-standard-card');
    await card.getByRole('button', { name: /two-step sign-in/ }).click();
    await card.getByRole('button', { name: 'Add a requirement' }).click();
    await card.getByRole('textbox', { name: 'Requirement 2', exact: true }).fill('We are told about a security incident that affects our data within 72 hours, in writing, with the cause and the steps taken.');
    await card.getByRole('button', { name: 'Add a requirement' }).click();
    await card.getByRole('textbox', { name: 'Requirement 3', exact: true }).fill('no');
    await card.getByRole('button', { name: 'Save standard' }).click();
    await page.waitForTimeout(800);
    await card.scrollIntoViewIfNeeded();
    await lookAt(page, 'settings/01-vendor-standard-error', { who: 'admin' });
    await card.getByRole('textbox', { name: 'Requirement 3', exact: true }).fill('An outside firm tests the service for weaknesses every year.');
    await card.getByRole('button', { name: 'Save standard' }).click();
    await page.waitForTimeout(1500);
    await lookAt(page, 'settings/02-vendor-standard-saved', { who: 'admin' });
  });
  await step('settings: two-step setup', async () => {
    await page.goto('/settings');
    await page.getByRole('button', { name: 'Set up an authenticator app' }).click();
    await page.waitForTimeout(2500);
    await lookAt(page, 'settings/03-two-step-setup', { who: 'admin' });
  });
  await step('settings: invite a teammate', async () => {
    await page.goto('/settings');
    await page.getByPlaceholder('teammate@company.com').fill(memberEmail);
    await page.getByRole('button', { name: 'Send Invite' }).click();
    await page.waitForTimeout(2000);
    await lookAt(page, 'settings/04-invite-sent', { who: 'admin' });
  });

  await step('audit lab report', async () => {
    await page.goto('/audit-readiness');
    await page.getByTestId('run-readiness-scan').click();
    await page.waitForTimeout(8000);
    await lookAt(page, 'audit-lab/01-report', { who: 'admin' });
    await lookAt(page, 'audit-lab/01-report', { who: 'admin', sizes: OFFICE_LAPTOPS });
    const tab = page.getByRole('tab', { name: /remediation/i }).or(page.getByRole('button', { name: /^remediation$/i }));
    if (await tab.count()) {
      await tab.first().click();
      await page.waitForTimeout(1000);
      await lookAt(page, 'audit-lab/02-remediation', { who: 'admin' });
    }
  });

  // Member.
  await step('member pages', async () => {
    const ctx = await browser.newContext();
    await ownAddress(ctx);
    const p = await ctx.newPage();
    await p.goto('/login');
    await p.getByRole('button', { name: 'Create one' }).click();
    await p.getByPlaceholder('Full Name').fill('Jordan Lee');
    await p.getByLabel('Company name').fill('Harbor Health Systems');
    await p.getByPlaceholder('Email Address').fill(memberEmail);
    await p.getByPlaceholder('Password').fill(PASSWORD);
    await p.getByRole('button', { name: 'Create Account' }).click();
    await expect(p.getByRole('heading', { name: 'Verify your email to join your team' })).toBeVisible({ timeout: 30_000 });
    watchProblems(p);
    await lookAt(p, 'member/00-verify-email-to-join', { who: 'invited member, email not confirmed' });
    const { uid } = await emulatorSignIn(memberEmail, PASSWORD);
    await markEmailVerified(uid);
    await p.getByRole('button', { name: 'Retry' }).click();
    await waitForProfile(uid);
    await p.waitForURL(/\/dashboard/, { timeout: 45_000 });
    await p.evaluate(() => localStorage.setItem('guardentra_guide_seen', 'true'));
    for (const [i, [pp, n]] of PAGES.entries()) {
      await p.goto(pp);
      await h1(p);
      await p.waitForTimeout(1500);
      await lookAt(p, `member/${String(i + 1).padStart(2, '0')}-${n}`, { who: 'member' });
    }
    await ctx.close();
  });
  await step('settings: team with two people', async () => {
    await page.goto('/settings');
    await page.locator('#team').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    await lookAt(page, 'settings/05-team-two-people', { who: 'admin' });
  });

  // Partner company.
  let partner;
  // Partner staff read a client's lists only when this server-written switch is on, as in production.
  await step('partner: switch on partner access in the emulator', async () => {
    const host = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
    const r = await fetch(`http://${host}/v1/projects/demo-guardentra-local/databases/(default)/documents/system/partner_access`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { enabled: { booleanValue: true } } }),
    });
    expect(r.ok).toBe(true);
  });
  await step('partner: request, confirm, work in the client', async () => {
    await signUp(browser, 'Sam Rivera', 'Rivera Managed Security Services LLC', partnerEmail);
    partner = await signedIn(browser, partnerEmail);
    await partner.goto('/settings');
    const code = (await partner.getByTestId('own-partner-code').innerText()).trim();
    await page.goto('/settings');
    await page.getByLabel('Partner code').fill(code);
    await page.getByRole('button', { name: 'Ask this partner' }).click();
    await page.waitForTimeout(2000);
    await lookAt(page, 'partner/01-client-waiting-for-partner', { who: 'admin' });
    await partner.goto('/settings');
    await expect(partner.getByTestId('partner-request-list')).toBeVisible({ timeout: 30_000 });
    await lookAt(partner, 'partner/02-partner-sees-request', { who: 'partner admin' });
    await partner.getByTestId('partner-request-list').getByRole('button', { name: /^Confirm / }).click();
    const list = partner.getByTestId('client-list');
    await list.getByLabel(/^Team member for /).selectOption({ label: 'Sam Rivera' });
    await list.getByRole('button', { name: 'Give access' }).click();
    await expect(list.getByRole('button', { name: 'End access for Sam Rivera' })).toBeVisible({ timeout: 30_000 });
    await lookAt(partner, 'partner/03-partner-settings-after-confirm', { who: 'partner admin' });
    await page.goto('/settings');
    await page.waitForTimeout(2000);
    await lookAt(page, 'partner/04-client-settings-partner-connected', { who: 'admin' });
    await partner.goto('/dashboard');
    await partner.waitForTimeout(2500);
    await lookAt(partner, 'partner/05-partner-dashboard-your-clients', { who: 'partner staff' });
    await partner.goto('/vendors');
    const bar = partner.getByTestId('workspace-bar');
    await bar.getByLabel('Work in').selectOption({ index: 1 });
    await bar.getByRole('button').click();
    await partner.waitForTimeout(3000);
    for (const [i, [pp, n]] of PAGES.entries()) {
      await partner.goto(pp);
      await partner.waitForTimeout(2500);
      await lookAt(partner, `partner/1${i}-in-client-${n}`, { who: 'partner staff in a client workspace' });
    }
  });
  await step('partner: review in the client', async () => {
    await openReview(partner, V[1]);
    await partner.waitForTimeout(1000);
    await lookAt(partner, 'partner/20-in-client-review', { who: 'partner staff in a client workspace' });
  });

  // Emails that the app queued during this walk.
  await step('emails', async () => {
    const host = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
    const r = await fetch(`http://${host}/v1/projects/demo-guardentra-local/databases/(default)/documents/mail?pageSize=100`, { headers: { Authorization: 'Bearer owner' } });
    const docs = (await r.json()).documents || [];
    const seen = new Set();
    const ctx = await browser.newContext();
    await ownAddress(ctx);
    const p = await ctx.newPage();
    const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
    for (const d of docs) {
      const m = d.fields?.message?.mapValue?.fields || d.fields || {};
      const subject = m.subject?.stringValue || '';
      const kind = (d.fields?.kind?.stringValue || d.fields?.type?.stringValue || subject).replace(/[^a-z0-9]+/gi, '-').toLowerCase().slice(0, 50);
      if (seen.has(kind)) continue;
      seen.add(kind);
      const html = m.html?.stringValue;
      const text = m.text?.stringValue || '';
      const body = html || `<pre style="font:14px/1.5 Arial,sans-serif;white-space:pre-wrap;word-break:break-word">${esc(text)}</pre>`;
      const file = path.join(out, `mail-${kind}.html`);
      writeFileSync(file, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;background:#fff;color:#111"><div style="padding:12px;border-bottom:1px solid #ccc;font:600 15px Arial">${esc(subject)}<div style="font:12px Arial;color:#555">${html ? 'HTML email' : 'Plain text email'}</div></div><div style="padding:12px">${body}</div></body>`);
      await p.goto(`file://${file}`);
      await lookAt(p, `emails/${kind}`, { who: 'email recipient', sizes: [{ name: 'computer', width: 1440, height: 900 }, { name: 'phone', width: 390, height: 844 }] });
    }
    appendFileSync(path.join(out, 'not-reached.txt'), `emails found in the queue: ${docs.length}, kinds: ${[...seen].join(', ')}\n`);
    await ctx.close();
  });
  failOnStepsNotReached();
  failOnHardFindings();
});
