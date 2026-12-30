import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import { emulatorSignIn, markEmailVerified } from '../../lib/emulatorAdmin.mjs';
import { ownAddress } from '../../lib/lookCheck.mjs';
import { answer, saveDraft, vendorLinkPath } from '../../lib/remediationRound.mjs';

// Every-button check: on each page, as one kind of user, every button, link, tab, tick box
// and menu entry is pressed once from a freshly loaded page, and what happened is written
// down: went to another page, opened a window or menu, changed the page, called the server,
// started a download, or nothing at all. A control that opens a window or menu is followed
// one level down. Emulators and made-up data only.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'button-check runs only against E2E_TARGET=emulator');

const PASSWORD = 'Synthetic-Pass-123!';
const run = Date.now().toString(36);
const out = process.env.LOOK_OUT || path.resolve('look-out');
const WHO = process.env.BUTTON_WHO || 'admin'; // admin | member | visitor | vendor
const ONLY = (process.env.BUTTON_PAGES || '').split(',').map((s) => s.trim()).filter(Boolean);
const adminEmail = `btn-admin-${run}@example.test`;
const memberEmail = `btn-member-${run}@example.test`;
const V = ['Northwind Cloud Hosting', 'Acme Payroll Services', 'Brightline HR'];

const APP_PAGES = ['/dashboard', '/vendors', '/assessments', '/assessments/new', '/assessments/triage', '/audit-readiness', '/executive-reports', '/settings', '/pricing', '/docs'];
const PUBLIC_PAGES = ['/', '/pricing', '/login', '/legal/privacy', '/legal/terms', '/legal/security', '/no-such-page'];

// Pressed last on a page, because they change what the later controls would find.
const CHANGES_THINGS = /\b(delete|remove|archive|log ?out|sign ?out|send|submit|approve|reject|decline|confirm|revoke|reset|leave|end |cancel plan|turn off|disable)\b/i;
const SELECTOR = 'button, a[href], [role="button"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="switch"], [role="checkbox"], input[type="checkbox"], input[type="radio"], select, summary';

const rows = [];
function record(row) {
  rows.push(row);
  mkdirSync(out, { recursive: true });
  appendFileSync(path.join(out, `buttons-${WHO}.jsonl`), `${JSON.stringify(row)}\n`);
}

/** The controls a person can see and press right now, inside `scope` (the page or an open window). */
async function controls(page, scopeSelector) {
  return page.evaluate(
    ({ selector, scopeSelector }) => {
      const scope = scopeSelector ? document.querySelector(scopeSelector) : document;
      if (!scope) return [];
      for (const old of document.querySelectorAll('[data-button-check]')) old.removeAttribute('data-button-check');
      const seen = new Map();
      const list = [];
      for (const el of scope.querySelectorAll(selector)) {
        const box = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        if (box.width < 2 || box.height < 2 || style.visibility === 'hidden' || style.display === 'none') continue;
        if (el.closest('[aria-hidden="true"], [inert]')) continue;
        if (!scopeSelector && el.closest('[role="dialog"], [role="menu"], [role="listbox"]')) continue;
        // A link wrapped around a button (or the other way round) is one control.
        if (el.parentElement?.closest(selector) && el.tagName !== 'INPUT') continue;
        const name = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('title') || el.getAttribute('name') || el.getAttribute('placeholder') || el.value || '')
          .replace(/\s+/g, ' ').trim().slice(0, 70) || `(no name: ${el.tagName.toLowerCase()})`;
        const kind = el.getAttribute('role') || (el.tagName === 'A' ? 'link' : el.tagName === 'INPUT' ? el.type : el.tagName.toLowerCase());
        const key = `${kind}|${name}`;
        const nth = seen.get(key) || 0;
        seen.set(key, nth + 1);
        const id = `btn-${list.length}`;
        el.setAttribute('data-button-check', id);
        list.push({
          id, kind, name, nth,
          disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
          chosen: ['aria-selected', 'aria-pressed', 'aria-current', 'aria-checked'].some((a) => { const v = el.getAttribute(a); return v && v !== 'false'; }) || /\b(border-primary|bg-primary|ring-primary)|bg-white\/10 text-white/.test(String(el.className || '')),
          href: el.tagName === 'A' ? el.getAttribute('href') : null,
          newTab: el.tagName === 'A' && el.getAttribute('target') === '_blank',
        });
      }
      return list;
    },
    { selector: SELECTOR, scopeSelector },
  );
}

const state = (page) =>
  page.evaluate(() => ({
    url: location.pathname + location.search + location.hash,
    layers: document.querySelectorAll('[role="dialog"], [role="menu"], [role="listbox"], [role="alertdialog"], [data-state="open"]').length,
    text: document.body.innerText.replace(/\s+/g, ' '),
    checked: [...document.querySelectorAll('input[type="checkbox"], input[type="radio"], [role="switch"], [role="checkbox"], [aria-selected], [aria-pressed], [aria-expanded], details')]
      .map((e) => `${e.checked ?? ''}${e.getAttribute('aria-checked') ?? ''}${e.getAttribute('aria-selected') ?? ''}${e.getAttribute('aria-pressed') ?? ''}${e.getAttribute('aria-expanded') ?? ''}${e.open ?? ''}`).join(','),
    focus: document.activeElement ? `${document.activeElement.tagName}#${document.activeElement.id}` : '',
    scroll: Math.round(window.scrollY),
  }));

/** Presses one control and says what happened. */
async function press(page, control, events) {
  const before = await state(page);
  events.length = 0;
  const el = page.locator(`[data-button-check="${control.id}"]`);
  if (control.kind === 'select') {
    const options = await el.locator('option').count();
    if (options < 2) return { result: 'nothing', detail: 'a list with one choice' };
    const was = await el.inputValue();
    await el.selectOption({ index: (await el.evaluate((s) => s.selectedIndex)) === 0 ? 1 : 0 });
    await page.waitForTimeout(700);
    const after = await state(page);
    return (await el.inputValue().catch(() => '')) !== was || after.text !== before.text || after.url !== before.url
      ? { result: 'works', detail: 'the choice changed' }
      : { result: 'nothing', detail: 'choosing another entry changed nothing' };
  }
  try {
    await el.scrollIntoViewIfNeeded({ timeout: 3000 });
    await el.click({ timeout: 5000 });
  } catch (e) {
    return { result: 'cannot press', detail: String(e.message).split('\n')[0].slice(0, 140) };
  }
  await page.waitForTimeout(1300);
  let after;
  try {
    after = await state(page);
  } catch {
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    after = await state(page).catch(() => ({ url: 'elsewhere', layers: 0, text: '', checked: '', focus: '', scroll: 0 }));
  }
  const what = [];
  if (after.url !== before.url) what.push(`goes to ${after.url.replace(/#k=.*/, '#k=…').slice(0, 70)}`);
  if (after.layers > before.layers) what.push('opens a window or menu');
  if (after.layers < before.layers) what.push('closes the window or menu');
  for (const e of events) if (!what.includes(e)) what.push(e);
  if (!what.length && after.checked !== before.checked) what.push('switches a setting or tab on the page');
  if (!what.length && after.text !== before.text) what.push('changes the page');
  if (!what.length && Math.abs(after.scroll - before.scroll) > 40) what.push('scrolls to a section');
  if (!what.length && after.focus !== before.focus && /INPUT|TEXTAREA|SELECT/.test(after.focus)) what.push('puts the cursor in a field');
  const errors = events.filter((e) => /^error|^server 5/.test(e));
  if (!what.length && control.href && new URL(control.href, 'http://x').pathname === before.url.split(/[?#]/)[0]) {
    return { result: 'works', detail: 'link to the page it is on' };
  }
  if (!what.length) {
    // An empty form: the browser's own "fill in this field" hint, which leaves no trace in the page.
    const missing = await page.evaluate(() => {
      const f = document.querySelector('form :invalid, input:invalid, textarea:invalid, select:invalid');
      return f ? f.getAttribute('aria-label') || f.getAttribute('name') || f.getAttribute('placeholder') || 'a field' : '';
    });
    if (missing) return { result: 'works', detail: `asks to fill in "${missing.slice(0, 40)}" first` };
  }
  if (!what.length && control.chosen) return { result: 'works', detail: 'already chosen; pressing it again keeps it' };
  if (!what.length) return { result: 'nothing', detail: 'nothing visible happened' };
  return { result: errors.length ? 'error' : 'works', detail: what.join('; ').slice(0, 300), opened: after.layers > before.layers };
}

function listen(page, events) {
  page.on('dialog', async (d) => {
    events.push(`browser's own ${d.type()} box: "${d.message().slice(0, 80)}"`);
    await d.dismiss().catch(() => {});
  });
  page.on('filechooser', () => events.push('opens the file picker'));
  page.on('download', (d) => events.push(`starts a download (${d.suggestedFilename().slice(0, 50)})`));
  page.on('popup', async (p) => {
    events.push(`opens a new tab (${(() => { try { return new URL(p.url()).host || p.url().slice(0, 40); } catch { return 'new tab'; } })()})`);
    await p.close().catch(() => {});
  });
  page.on('pageerror', (e) => events.push(`error on the page: ${String(e.message).slice(0, 120)}`));
  page.on('response', (r) => {
    if (r.status() === 429) limited.push(new URL(r.url()).pathname);
    const where = new URL(r.url()).pathname;
    if (!where.startsWith('/api/')) return;
    const m = r.request().method();
    if (r.status() >= 500 && !/\/api\/(audit|ai)\//.test(where)) events.push(`server ${r.status()} on ${where}`);
    else if (m !== 'GET') events.push(`saves to the server (${m} ${where}: ${r.status()})`);
  });
}

/** Calls the server refused as too many in a minute: the test reloads far faster than a person. */
const limited = [];

async function crawlPage(page, events, who, pagePath, open, pageScope) {
  await open();
  await page.waitForTimeout(2500); // cards that load their own data
  const first = await controls(page, pageScope);
  const order = [...first.filter((c) => !CHANGES_THINGS.test(c.name)), ...first.filter((c) => CHANGES_THINGS.test(c.name))];
  for (const c of order) {
    const base = { who, page: pagePath, where: 'page', kind: c.kind, name: c.name, nth: c.nth };
    if (c.disabled) { record({ ...base, result: 'switched off', detail: 'greyed out in this state' }); continue; }
    if (c.newTab || (c.href && /^(https?:|mailto:|tel:)/.test(c.href) && !c.href.includes('127.0.0.1'))) {
      record({ ...base, result: 'works', detail: `link to ${c.href.replace(/\?.*/, '').slice(0, 80)}${c.newTab ? ' (new tab)' : ''}` });
      continue;
    }
    try {
      limited.length = 0;
      await open();
      const same = (x) => x.kind === c.kind && x.name === c.name && x.nth === c.nth;
      let again = (await controls(page, pageScope)).find(same);
      if (!again) {
        await page.waitForTimeout(3000);
        again = (await controls(page, pageScope)).find(same);
      }
      if (!again && limited.length) {
        console.log(`too many requests on ${[...new Set(limited)].join(', ')}; waiting a minute`);
        limited.length = 0;
        await page.waitForTimeout(62_000);
        await open();
        await page.waitForTimeout(2500);
        again = (await controls(page, pageScope)).find(same);
      }
      if (!again) { record({ ...base, result: 'gone', detail: 'not on the page any more after an earlier press changed things' }); continue; }
      const r = await press(page, again, events);
      record({ ...base, result: r.result, detail: r.detail });
      // One level down: what is inside the window or menu it opened.
      if (r.opened) {
        const layer = '[role="dialog"]:last-of-type, [role="alertdialog"], [role="menu"], [role="listbox"]';
        const scope = await page.evaluate((sel) => {
          const all = [...document.querySelectorAll(sel)];
          const top = all[all.length - 1];
          if (!top) return null;
          top.setAttribute('data-button-layer', '1');
          return '[data-button-layer="1"]';
        }, layer);
        if (!scope) continue;
        const inner = await controls(page, scope);
        const innerOrder = [...inner.filter((x) => !CHANGES_THINGS.test(x.name)), ...inner.filter((x) => CHANGES_THINGS.test(x.name))];
        for (const ic of innerOrder.slice(0, 40)) {
          const ibase = { who, page: pagePath, where: `inside "${c.name}"`, kind: ic.kind, name: ic.name, nth: ic.nth };
          if (ic.disabled) { record({ ...ibase, result: 'switched off', detail: 'greyed out until the form is filled or a choice is made' }); continue; }
          if (ic.newTab || (ic.href && /^(https?:|mailto:|tel:)/.test(ic.href) && !ic.href.includes('127.0.0.1'))) {
            record({ ...ibase, result: 'works', detail: `link to ${ic.href.replace(/\?.*/, '').slice(0, 80)}${ic.newTab ? ' (new tab)' : ''}` });
            continue;
          }
          try {
            await open();
            const n2 = await controls(page);
            const a2 = n2.find((x) => x.kind === c.kind && x.name === c.name && x.nth === c.nth);
            if (!a2) { record({ ...ibase, result: 'gone', detail: 'its window could not be opened again' }); continue; }
            await page.locator(`[data-button-check="${a2.id}"]`).click({ timeout: 5000 });
            await page.waitForTimeout(900);
            const s2 = await page.evaluate((sel) => {
              const all = [...document.querySelectorAll(sel)];
              const top = all[all.length - 1];
              if (!top) return null;
              top.setAttribute('data-button-layer', '1');
              return '[data-button-layer="1"]';
            }, layer);
            if (!s2) { record({ ...ibase, result: 'gone', detail: 'its window did not open again' }); continue; }
            const i2 = (await controls(page, s2)).find((x) => x.kind === ic.kind && x.name === ic.name && x.nth === ic.nth);
            if (!i2) { record({ ...ibase, result: 'gone', detail: 'not in the window any more' }); continue; }
            const r2 = await press(page, i2, events);
            record({ ...ibase, result: r2.result, detail: r2.detail });
          } catch (e) {
            record({ ...ibase, result: 'cannot press', detail: String(e.message).split('\n')[0].slice(0, 140) });
          }
        }
      }
    } catch (e) {
      record({ ...base, result: 'cannot press', detail: String(e.message).split('\n')[0].slice(0, 140) });
    }
  }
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
}
async function signedIn(browser, email) {
  const ctx = await browser.newContext({ acceptDownloads: true });
  await ownAddress(ctx);
  const p = await ctx.newPage();
  await p.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  await p.goto('/login');
  await p.getByPlaceholder('Email Address').fill(email);
  await p.getByPlaceholder('Password').fill(PASSWORD);
  await p.getByRole('button', { name: 'Sign In', exact: true }).click();
  await p.waitForURL(/\/dashboard/, { timeout: 45_000 });
  return p;
}

/** Opens a signed-in page; signs in again first when an earlier press signed the person out. */
async function openSignedIn(page, p) {
  await page.goto(p);
  await page.waitForTimeout(1300);
  if (new URL(page.url()).pathname === p) return;
  await page.goto('/login');
  const email = page.getByPlaceholder('Email Address');
  await email.waitFor({ timeout: 20_000 });
  await email.fill(WHO === 'member' ? memberEmail : adminEmail);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
  await page.goto(p);
  await page.waitForTimeout(1300);
}

test(`every button as ${WHO}`, async ({ browser }) => {
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, `buttons-${WHO}.jsonl`), '');
  const events = [];
  const want = (p) => !ONLY.length || ONLY.includes(p);

  if (WHO === 'visitor') {
    const ctx = await browser.newContext();
    await ownAddress(ctx);
    const page = await ctx.newPage();
    listen(page, events);
    for (const p of PUBLIC_PAGES.filter(want)) {
      await crawlPage(page, events, 'visitor', p, async () => { await page.goto(p); await page.waitForTimeout(900); });
    }
    return;
  }

  // A workspace with three vendors: one answered and waiting for review, one sent, one not yet sent.
  await signUp(browser, 'Alex Morgan', 'Harbor Health Systems', adminEmail);
  const admin = await signedIn(browser, adminEmail);
  const links = {};
  for (const [i, name] of V.entries()) {
    await admin.goto('/vendors');
    await admin.waitForTimeout(800);
    await admin.getByRole('button', { name: 'Add vendor' }).first().click();
    const form = admin.locator('form').filter({ hasText: 'Add Vendor' });
    await form.locator('input[name="name"]').fill(name);
    await form.locator('input[name="primaryContactName"]').fill(['Dana Whitfield', 'Marcus Reed', 'Priya Nair'][i]);
    await form.locator('input[name="primaryContactEmail"]').fill(`${['dana', 'marcus', 'priya'][i]}.${run}@example.test`);
    await form.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(form).toBeHidden({ timeout: 30_000 });
    await admin.waitForTimeout(1200);
  }
  for (const name of V.slice(0, 2)) {
    await admin.goto('/assessments/new');
    await admin.getByPlaceholder('Search vendors...').fill(name);
    await admin.getByRole('button', { name: new RegExp(name) }).first().click();
    await admin.getByRole('button', { name: 'Preview questionnaire' }).click();
    await admin.getByRole('button', { name: 'Continue to Send' }).click();
    const [created] = await Promise.all([
      admin.waitForResponse((r) => r.url().endsWith('/api/org/assessment-create') && r.request().method() === 'POST'),
      admin.getByRole('button', { name: 'Send assessment', exact: true }).click(),
    ]);
    const auth = (await created.request().allHeaders()).authorization || '';
    links[name] = await vendorLinkPath(admin.request, String((await created.json()).assessmentId), auth);
    await admin.waitForTimeout(1200);
  }

  if (WHO === 'vendor') {
    const ctx = await browser.newContext({ acceptDownloads: true });
    await ownAddress(ctx);
    const v = await ctx.newPage();
    listen(v, events);
    await crawlPage(v, events, 'vendor', 'questionnaire: start page', async () => { await v.goto('about:blank'); await v.goto(links[V[1]]); await v.waitForTimeout(1500); });
    await v.goto('about:blank');
    await v.goto(links[V[1]]);
    await v.getByRole('button', { name: /Start Questionnaire|Continue/ }).first().click();
    await answer(v, 'Yes');
    await saveDraft(v);
    await crawlPage(v, events, 'vendor', 'questionnaire: a question', async () => {
      await v.goto('about:blank');
      await v.goto(links[V[1]]);
      await v.waitForTimeout(1500);
      const go = v.getByRole('button', { name: /Start Questionnaire|Continue|Resume/ }).first();
      if (await go.count()) await go.click().catch(() => {});
      await v.waitForTimeout(800);
    });
    return;
  }

  // Vendor 1 answers everything, so there is something to review.
  {
    const ctx = await browser.newContext();
    await ownAddress(ctx);
    const v = await ctx.newPage();
    await v.goto(links[V[0]]);
    await v.getByRole('button', { name: 'Start Questionnaire', exact: true }).click();
    await answer(v, 'Yes');
    const next = v.getByRole('button', { name: 'Next Question' });
    for (let i = 0; i < 200 && (await next.isVisible()); i += 1) {
      const title = v.getByRole('main').locator('h2').first();
      const previous = await title.innerText();
      await next.click();
      await expect(title).not.toHaveText(previous);
      await answer(v, 'Yes');
    }
    await saveDraft(v);
    if (!(await v.getByTestId('portal-review-step').isVisible())) await v.getByTestId('portal-review-step-link').click();
    await v.getByRole('checkbox', { name: /answers and evidence provided are accurate/i }).check();
    await v.getByRole('checkbox', { name: /authorized to respond/i }).check();
    await v.getByPlaceholder('Your name').fill('Dana Whitfield');
    await v.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(v.getByText('Submission received', { exact: true })).toBeVisible({ timeout: 30_000 });
    await ctx.close();
  }

  let page = admin;
  if (WHO === 'member') {
    // Invite a teammate and work as that person.
    await admin.goto('/settings');
    await admin.locator('#team').scrollIntoViewIfNeeded();
    await admin.getByPlaceholder(/teammate@|email/i).first().fill(memberEmail);
    await admin.getByRole('button', { name: /Send invit|Invite/ }).first().click();
    await admin.waitForTimeout(2000);
    const ctx = await browser.newContext({ acceptDownloads: true });
    await ownAddress(ctx);
    const p = await ctx.newPage();
    await p.goto('/login');
    await p.getByRole('button', { name: 'Create one' }).click();
    await p.getByPlaceholder('Full Name').fill('Jordan Lee');
    await p.getByLabel('Company name').fill('Harbor Health Systems');
    await p.getByPlaceholder('Email Address').fill(memberEmail);
    await p.getByPlaceholder('Password').fill(PASSWORD);
    await p.getByRole('button', { name: 'Create Account' }).click();
    await p.waitForTimeout(4000);
    const { uid } = await emulatorSignIn(memberEmail, PASSWORD);
    await markEmailVerified(uid);
    await p.getByRole('button', { name: 'Retry' }).click().catch(() => {});
    await p.waitForURL(/\/dashboard/, { timeout: 45_000 });
    await p.evaluate(() => localStorage.setItem('guardentra_guide_seen', 'true'));
    page = p;
  }
  listen(page, events);
  for (const p of APP_PAGES.filter(want)) {
    await crawlPage(page, events, WHO, p, () => openSignedIn(page, p));
  }
  if (want('review')) {
    await crawlPage(page, events, WHO, 'review window of an answered questionnaire', async () => {
      await openSignedIn(page, '/assessments');
      await page.getByPlaceholder('Search assessments...').fill(V[0]);
      await page.getByRole('row').filter({ hasText: V[0] }).getByRole('button', { name: 'Review', exact: true }).click();
      await page.getByText('Your decision', { exact: true }).waitFor({ timeout: 45_000 });
      await page.waitForTimeout(600);
    }, '[role="dialog"]');
  }
});
