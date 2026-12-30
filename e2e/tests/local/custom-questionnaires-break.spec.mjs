import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import { clearChosenPacks } from '../../lib/wizardPacks.mjs';
import { emulatorSignIn, getDocFields, markEmailVerified, setStringFields, waitForProfile } from '../../lib/emulatorAdmin.mjs';

// Issue #528, break test: wrong input, hostile text, two people saving at once, a list that
// changes under the sender, limits, a plan that ends, and the whole round with a decision and
// the PDF report. Emulators only; never a cloud target.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'Synthetic-Pass-123!';
const run = Date.now().toString(36);
let email = '';
let vendorName = '';
// Text a careless or hostile administrator could type. It must show as text everywhere.
const HOSTILE_NAME = '<img src=x onerror="window.__cqHit=1"> & "Quotes" Ünïcödé';
const HOSTILE_Q = 'Is <script>window.__cqHit=1</script> your data kept {{safe}} & sound, 100%?';
const HOSTILE_CHOICES = ['<b>Yes</b> & no', "O'Brien \"said\" so", 'Ja / Nein'];
const VENDOR_NOTE = 'Not yet: <img src=x onerror="window.__cqHit=2"> planned for Q2 & "agreed"';
const Q_PLAIN = 'Do you tell us before you move our data to another country?';

let orgId = '';
let token = '';

const card = (page) => page.getByTestId('custom-questionnaires-card');
const saveButton = (page) => card(page).getByRole('button', { name: 'Save questionnaires' });
async function save(page, status = 200) {
  const [answer] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/org/questionnaires') && r.request().method() === 'POST'),
    saveButton(page).click(),
  ]);
  expect(answer.status(), await answer.text()).toBe(status);
  return answer;
}
async function signIn(page) {
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
}
const api = (page, method, path, data) =>
  page.request.fetch(path, { method, data, headers: { Authorization: `Bearer ${token}` } });
// One person may change things 30 times a minute (server/routes/orgEvidence.ts), and a part of
// this test makes nearly that many. So the long parts each sign up their own person and company.
async function signUp(page, tag) {
  email = `cq-break-${tag}-${run}@example.test`;
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create one' }).click();
  await page.getByPlaceholder('Full Name').fill('Synthetic Buyer');
  await page.getByLabel('Company name').fill('Synthetic Company');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create Account' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
  const signedIn = await emulatorSignIn(email, PASSWORD);
  orgId = (await waitForProfile(signedIn.uid)).organizationId;
  await markEmailVerified(signedIn.uid);
  await setStringFields(`organizations/${orgId}`, { planId: 'professional', subscriptionStatus: 'active' });
  token = (await emulatorSignIn(email, PASSWORD)).idToken;
  await page.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
}
async function addVendor(page, tag) {
  vendorName = `Break Co ${tag} ${run}`;
  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Add vendor' }).click();
  const form = page.locator('form').filter({ hasText: 'Add Vendor' });
  await form.locator('input[name="name"]').fill(vendorName);
  await form.locator('input[name="primaryContactName"]').fill('Synthetic Contact');
  await form.locator('input[name="primaryContactEmail"]').fill(`cq-break-contact-${tag}-${run}@example.test`);
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden({ timeout: 30_000 });
}
const noScriptRan = async (page) => expect(await page.evaluate(() => window.__cqHit)).toBeUndefined();
const fitsWidth = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('B1 Settings: every wrong input is refused with a sentence, nothing half-saved', async ({ page }) => {
  await signUp(page, 'a');

  await page.goto('/settings');
  const c = card(page);
  await expect(c.getByTestId('custom-questionnaires-empty')).toBeVisible();
  // Nothing to save yet.
  await expect(saveButton(page)).toBeDisabled();

  await c.getByRole('button', { name: 'Add a questionnaire', exact: true }).click();
  const alert = c.getByRole('alert');
  // No name.
  await save(page, 400);
  await expect(alert).toContainText('has no name');
  await c.getByLabel('Name', { exact: true }).fill('ab');
  await save(page, 400);
  await expect(alert).toContainText('too short');
  await c.getByLabel('Name', { exact: true }).fill('Cloud');
  // Empty question.
  await save(page, 400);
  await expect(alert).toContainText('is empty');
  await c.getByRole('textbox', { name: 'Question 1 of Cloud', exact: true }).fill('Too short');
  await save(page, 400);
  await expect(alert).toContainText('too short');
  // The field itself takes no more than 300 characters.
  await c.getByRole('textbox', { name: 'Question 1 of Cloud', exact: true }).fill('x'.repeat(301));
  expect((await c.getByRole('textbox', { name: 'Question 1 of Cloud', exact: true }).inputValue()).length).toBe(300);
  await c.getByRole('textbox', { name: 'Question 1 of Cloud', exact: true }).fill(Q_PLAIN);
  // The same question twice.
  await c.getByRole('button', { name: 'Add a question', exact: true }).click();
  await c.getByRole('textbox', { name: 'Question 2 of Cloud', exact: true }).fill(`  ${Q_PLAIN.toUpperCase()}  `);
  await save(page, 400);
  await expect(alert).toContainText('repeats an earlier question');
  // Own answers: none, one, a repeat, too many, too long.
  await c.getByRole('textbox', { name: 'Question 2 of Cloud', exact: true }).fill('Where do you store our data?');
  await c.getByRole('combobox', { name: 'Answer type of question 2 of Cloud' }).click();
  await page.getByRole('option', { name: 'One of your own answers' }).click();
  const answers = c.getByRole('textbox', { name: 'Answers of question 2 of Cloud' });
  await save(page, 400);
  await expect(alert).toContainText('at least 2 answer choices');
  await answers.fill('Only one\n\n   \n');
  await save(page, 400);
  await expect(alert).toContainText('at least 2 answer choices');
  await answers.fill('EU\neu');
  await save(page, 400);
  await expect(alert).toContainText('twice');
  await answers.fill(Array.from({ length: 9 }, (_, i) => `Choice ${i + 1}`).join('\n'));
  await save(page, 400);
  await expect(alert).toContainText(/at most 8|more than 8/);
  await answers.fill(`EU\n${'y'.repeat(81)}`);
  await save(page, 400);
  await expect(alert).toContainText('longer than 80');
  // Nothing was stored by any of that.
  expect(await getDocFields(`organizations/${orgId}/serverSettings/customQuestionnaires`)).toBeNull();

  // Remove the second question again, save for real, then a second save has nothing to do.
  await c.getByRole('button', { name: 'Remove question 2 of Cloud', exact: true }).click();
  await save(page, 200);
  await expect(c.getByRole('status')).toContainText('Saved.');
  await expect(alert).toHaveCount(0);
  await expect(saveButton(page)).toBeDisabled();

  // Two questionnaires with one name.
  await c.getByRole('button', { name: 'Add a questionnaire', exact: true }).click();
  await c.getByTestId('custom-questionnaire').last().getByLabel('Name', { exact: true }).fill('cloud');
  await c.getByTestId('custom-questionnaire').last().getByRole('textbox', { name: /^Question 1 of/ }).fill(Q_PLAIN);
  await save(page, 400);
  await expect(alert).toContainText('Two questionnaires are called');
  // Leaving with unsaved work and coming back shows what is stored, not the draft.
  await page.reload();
  await expect(card(page).getByTestId('custom-questionnaire')).toHaveCount(1);
  expect((await getDocFields(`organizations/${orgId}/serverSettings/customQuestionnaires`)).version).toBe(1);
});

test('B2 Settings: limits, a double click, and two administrators saving at once', async ({ page, browser }) => {
  await signIn(page);
  // Ten questionnaires through the server, then the page offers no eleventh.
  const ten = Array.from({ length: 10 }, (_, i) => ({ name: `Questionnaire ${i + 1}`, questions: [{ text: `${Q_PLAIN} (${i + 1})` }] }));
  let r = await api(page, 'POST', '/api/org/questionnaires', { questionnaires: ten, expectedVersion: 1 });
  expect(r.status()).toBe(200);
  r = await api(page, 'POST', '/api/org/questionnaires', {
    questionnaires: [...ten, { name: 'One too many', questions: [{ text: Q_PLAIN }] }],
    expectedVersion: 2,
  });
  expect(r.status()).toBe(400);
  await page.goto('/settings');
  const c = card(page);
  await expect(c.getByTestId('custom-questionnaire')).toHaveCount(10);
  await expect(c.getByRole('button', { name: 'Add a questionnaire', exact: true })).toBeDisabled();
  await expect(c.getByText('at most 10 questionnaires')).toBeVisible();

  // Fifty questions: the page offers no fifty-first, the server refuses it.
  const fifty = [{ name: 'Fifty', questions: Array.from({ length: 50 }, (_, i) => ({ text: `${Q_PLAIN} (${i + 1})` })) }];
  r = await api(page, 'POST', '/api/org/questionnaires', { questionnaires: fifty, expectedVersion: 2 });
  expect(r.status()).toBe(200);
  r = await api(page, 'POST', '/api/org/questionnaires', {
    questionnaires: [{ name: 'Fifty', questions: [...fifty[0].questions, { text: 'One question more than allowed?' }] }],
    expectedVersion: 3,
  });
  expect(r.status()).toBe(400);
  await page.reload();
  await c.getByRole('button', { name: /^Fifty/ }).first().click();
  await expect(c.getByRole('button', { name: 'Add a question', exact: true })).toBeDisabled();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 740 });
    await expect.poll(() => fitsWidth(page), { message: `fifty questions at ${width} px` }).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // A second administrator window saves first; this one is told and shown the newer list.
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await signIn(otherPage);
  await otherPage.goto('/settings');
  await expect(card(otherPage).getByTestId('custom-questionnaire')).toHaveCount(1);
  await card(otherPage).getByRole('button', { name: /^Fifty/ }).first().click();
  await card(otherPage).getByLabel('Name', { exact: true }).fill('Fifty, renamed elsewhere');
  await save(otherPage, 200);
  await other.close();
  await c.getByLabel('Name', { exact: true }).fill('Fifty, renamed here');
  await save(page, 409);
  await expect(c.getByRole('alert')).toContainText('Someone else changed the questionnaires');
  await expect(c.getByRole('button', { name: /^Fifty, renamed elsewhere/ })).toBeVisible();

  // A double click on Save stores one version, not two.
  const header = c.getByRole('button', { name: /^Fifty, renamed elsewhere/ }).first();
  if ((await header.getAttribute('aria-expanded')) !== 'true') await header.click();
  await c.getByLabel('Name', { exact: true }).fill('Fifty again');
  const before = (await getDocFields(`organizations/${orgId}/serverSettings/customQuestionnaires`)).version;
  await saveButton(page).dblclick();
  await expect(c.getByRole('status')).toContainText('Saved.');
  await page.waitForTimeout(1500);
  expect((await getDocFields(`organizations/${orgId}/serverSettings/customQuestionnaires`)).version).toBe(before + 1);
});

// Budget: B1 to B3 share one person and make 27 to 28 of the 30 changes a minute that person may
// make. A new case in these parts needs its own signUp, as B4 and B5 have.
test('B3 the server refuses malformed, oversized and unauthorised requests', async ({ page }) => {
  await signIn(page);
  const version = (await getDocFields(`organizations/${orgId}/serverSettings/customQuestionnaires`)).version;
  const bad = [
    [{}, 400],
    [{ questionnaires: 'x', expectedVersion: version }, 400],
    [{ questionnaires: [null], expectedVersion: version }, 400],
    [{ questionnaires: [{ name: { $ne: 1 }, questions: [{ text: Q_PLAIN }] }], expectedVersion: version }, 400],
    [{ questionnaires: [{ name: 'Fine name', questions: [{ text: Q_PLAIN, type: 'text' }] }], expectedVersion: version }, 400],
    [{ questionnaires: [{ name: 'Fine name', questions: [{ text: Q_PLAIN, category: 'Made up' }] }], expectedVersion: version }, 400],
    [{ questionnaires: [{ name: 'Fine name', questions: [{ text: Q_PLAIN }] }], expectedVersion: 1.5 }, 400],
    [{ questionnaires: [{ name: 'Fine name', questions: [{ text: Q_PLAIN }] }], expectedVersion: version + 5 }, 409],
  ];
  for (const [body, status] of bad) {
    const r = await api(page, 'POST', '/api/org/questionnaires', body);
    expect(r.status(), JSON.stringify(body).slice(0, 80)).toBe(status);
    expect((await r.json()).error, 'a sentence for a person').toMatch(/\w+ \w+/);
  }
  // Far too large a request.
  const huge = await api(page, 'POST', '/api/org/questionnaires', { questionnaires: [{ name: 'x'.repeat(2_000_000) }], expectedVersion: version });
  expect(huge.status()).toBe(413);
  // No sign-in, a made-up sign-in.
  expect((await page.request.get('/api/org/questionnaires')).status()).toBe(401);
  expect((await page.request.get('/api/org/questionnaires', { headers: { Authorization: 'Bearer nonsense' } })).status()).toBe(401);
  expect((await page.request.post('/api/org/questionnaires', { data: { questionnaires: [], expectedVersion: 0 } })).status()).toBe(401);
  // Nothing of that changed the stored list.
  expect((await getDocFields(`organizations/${orgId}/serverSettings/customQuestionnaires`)).version).toBe(version);
});

test('B4 hostile text stays text: Settings, New assessment, the vendor pages, the review and the PDF', async ({ page, browser }) => {
  await signUp(page, 'b');
  const r = await api(page, 'POST', '/api/org/questionnaires', {
    questionnaires: [
      {
        name: HOSTILE_NAME,
        questions: [
          { text: HOSTILE_Q },
          { text: 'Which of these describe you best, in your own words?', type: 'single_choice', options: HOSTILE_CHOICES, category: 'Access Control' },
          { text: 'می\u200cخواهم بدانم داده‌ها کجا نگهداری می‌شوند؟', type: 'multiple_choice', options: ['بله', 'خیر', '日本語 🙂'], category: 'Data Protection' },
        ],
      },
      { name: 'Second one', questions: [{ text: Q_PLAIN, category: 'Incident Response' }] },
    ],
    expectedVersion: 0,
  });
  expect(r.status(), await r.text()).toBe(200);

  await page.goto('/settings');
  await expect(card(page).getByText(HOSTILE_NAME).first()).toBeVisible();
  await noScriptRan(page);

  await addVendor(page, 'b');

  await page.goto('/assessments/new');
  await page.getByPlaceholder('Search vendors...').fill(vendorName);
  await page.getByRole('button', { name: new RegExp(vendorName) }).click();
  await clearChosenPacks(page);
  // Nothing chosen: the wizard does not go on.
  await page.getByRole('button', { name: 'Custom', exact: true }).click();
  const tab = page.getByTestId('wizard-custom-questionnaires');
  const tiles = tab.getByRole('button');
  await expect(tiles).toHaveCount(2);
  // Choose, take back, choose again; then both.
  await tiles.first().click();
  await expect(tiles.first()).toHaveAttribute('aria-pressed', 'true');
  await tiles.first().click();
  await expect(tiles.first()).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Preview questionnaire' }).click();
  await expect(page.getByRole('button', { name: 'Continue to Send' })).toHaveCount(0);
  await tiles.first().click();
  await tiles.nth(1).click();
  await expect(page.getByText('The vendor gets 4 questions.')).toBeVisible();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 740 });
    await expect.poll(() => fitsWidth(page), { message: `custom tab at ${width} px` }).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('button', { name: 'Preview questionnaire' }).click();
  await expect(page.getByText(HOSTILE_Q)).toBeVisible();
  await noScriptRan(page);
  await page.getByRole('button', { name: 'Continue to Send' }).click();
  const [created] = await Promise.all([
    page.waitForResponse((x) => x.url().endsWith('/api/org/assessment-create') && x.request().method() === 'POST'),
    page.getByRole('button', { name: 'Send assessment', exact: true }).click(),
  ]);
  expect(created.status(), await created.text()).toBe(200);
  const assessmentId = String((await created.json()).assessmentId);
  await page.waitForURL(/\/assessments\?/);
  await noScriptRan(page);

  const issued = await api(page, 'POST', '/api/org/portal-link', { assessmentId });
  expect(issued.status()).toBe(200);
  const link = new URL(String((await issued.json()).url));
  const vendorContext = await browser.newContext({ viewport: { width: 390, height: 740 } });
  const vendor = await vendorContext.newPage();
  await vendor.goto(link.pathname + link.hash);
  // The vendor's first page names the company, not the questionnaire; the questions follow.
  await vendor.getByRole('button', { name: 'Start Questionnaire' }).click();
  const question = vendor.locator('#portal-question');
  // The four questions sit under four topics; walk them in the order the vendor gets them.
  const seen = [];
  for (let i = 0; i < 4; i += 1) {
    const text = await question.innerText();
    seen.push(text);
    expect(await fitsWidth(vendor), `vendor question ${i + 1} on a phone`).toBeLessThanOrEqual(1);
    if (text === HOSTILE_Q || text === Q_PLAIN) {
      // A "No" needs a short explanation; the vendor writes hostile text there too.
      await vendor.getByRole('button', { name: 'No', exact: true }).click();
      await vendor.locator('textarea').first().fill(`${VENDOR_NOTE} ${i}`);
    }
    else if (text.startsWith('Which of these')) {
      // One answer only: the second click replaces the first.
      await vendor.getByRole('button', { name: HOSTILE_CHOICES[0], exact: true }).click();
      await vendor.getByRole('button', { name: HOSTILE_CHOICES[1], exact: true }).click();
      await expect(vendor.getByRole('button', { name: HOSTILE_CHOICES[0], exact: true })).not.toHaveAttribute('aria-pressed', 'true');
    } else {
      await vendor.getByRole('button', { name: 'بله', exact: true }).click();
      await vendor.getByRole('button', { name: '日本語 🙂', exact: true }).click();
      // Taking a choice back works.
      await vendor.getByRole('button', { name: 'بله', exact: true }).click();
      await expect(vendor.getByRole('button', { name: 'بله', exact: true })).not.toHaveAttribute('aria-pressed', 'true');
    }
    if (i < 3) await vendor.getByRole('button', { name: 'Next Question' }).click();
  }
  expect(new Set(seen).size).toBe(4);
  await noScriptRan(vendor);
  await vendor.getByRole('main').getByRole('button', { name: 'Review and submit', exact: true }).click();
  await expect(vendor.getByTestId('portal-review-status')).toContainText('Every required question has an answer');
  expect(await fitsWidth(vendor)).toBeLessThanOrEqual(1);
  await vendor.getByRole('checkbox', { name: /answers and evidence provided are accurate/i }).check();
  await vendor.getByRole('checkbox', { name: /authorized to respond/i }).check();
  await vendor.getByPlaceholder('Your name').fill('Synthetic Contact');
  const [submitted] = await Promise.all([
    vendor.waitForResponse((x) => x.url().endsWith('/api/portal/submit') && x.request().method() === 'POST'),
    vendor.getByRole('button', { name: 'Submit', exact: true }).click(),
  ]);
  expect(submitted.status()).toBe(200);
  await noScriptRan(vendor);
  await vendorContext.close();

  // The reviewer: the questions, the answers and the vendor's own hostile explanations as text,
  // a report that downloads, and a decision.
  await page.goto('/assessments');
  await page.getByPlaceholder('Search assessments...').fill(vendorName);
  const row = page.getByRole('row').filter({ hasText: vendorName });
  await row.getByRole('button', { name: 'Review' }).click();
  const review = page.getByRole('dialog', { name: vendorName });
  await review.getByRole('tab', { name: /All answers/ }).click();
  await expect(review.getByText(HOSTILE_Q).first()).toBeVisible({ timeout: 30_000 });
  await expect(review.getByText(HOSTILE_CHOICES[1]).first()).toBeVisible();
  await expect(review.getByText('日本語 🙂').first()).toBeVisible();
  await expect(review.getByText(VENDOR_NOTE).first()).toBeVisible();
  await noScriptRan(page);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download-vendor-report').click()]);
  const bytes = await readFile(await download.path());
  expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  expect(bytes.length).toBeGreaterThan(2_000);
  const decided = await api(page, 'POST', '/api/org/assessment-decision', {
    assessmentId, outcome: 'rejected', residualRiskLevel: 'Medium', decisionNotes: 'Synthetic decision: closes the break test.',
  });
  expect(decided.status(), await decided.text()).toBe(200);
  expect((await getDocFields(`assessments/${assessmentId}`)).decisionOutcome).toBe('rejected');
});

test('B5 a list that changes under the sender, too many questions, and a plan that ends', async ({ page, browser }) => {
  await signUp(page, 'c');
  await addVendor(page, 'c');
  // A new company has no stored list yet: version 0.
  const stored = async () => (await getDocFields(`organizations/${orgId}/serverSettings/customQuestionnaires`))?.version ?? 0;
  const many = (name, n) => ({ name, questions: Array.from({ length: n }, (_, i) => ({ text: `${name}: ${Q_PLAIN} (${i + 1})` })) });
  let r = await api(page, 'POST', '/api/org/questionnaires', {
    questionnaires: [many('Part one', 50), many('Part two', 50), many('Part three', 1)],
    expectedVersion: await stored(),
  });
  expect(r.status()).toBe(200);

  const openWizard = async () => {
    await page.goto('/assessments/new');
    await page.getByPlaceholder('Search vendors...').fill(vendorName);
    await page.getByRole('button', { name: new RegExp(vendorName) }).click();
    await clearChosenPacks(page);
    await page.getByRole('button', { name: 'Custom', exact: true }).click();
    await expect(page.getByTestId('wizard-custom-questionnaires')).toBeVisible();
  };
  const send = async () => {
    await page.getByRole('button', { name: 'Preview questionnaire' }).click();
    await page.getByRole('button', { name: 'Continue to Send' }).click();
    const [created] = await Promise.all([
      page.waitForResponse((x) => x.url().endsWith('/api/org/assessment-create') && x.request().method() === 'POST'),
      page.getByRole('button', { name: 'Send assessment', exact: true }).click(),
    ]);
    return created;
  };
  const tab = page.getByTestId('wizard-custom-questionnaires');

  // 101 own questions: refused with a sentence the sender can act on, and shown on the page.
  await openWizard();
  for (const name of ['Part one', 'Part two', 'Part three']) await tab.getByRole('button', { name: new RegExp(`^${name}`) }).click();
  // The page stops it before anything is sent; the server's own refusal is checked further down.
  await page.getByRole('button', { name: 'Preview questionnaire' }).click();
  await expect(page.getByText('at most 100 of your own questions')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue to Send' })).toHaveCount(0);

  // An administrator changes the list while the sender has the page open.
  await openWizard();
  await tab.getByRole('button', { name: /^Part three/ }).click();
  r = await api(page, 'POST', '/api/org/questionnaires', { questionnaires: [many('Part three', 2)], expectedVersion: await stored() });
  expect(r.status()).toBe(200);
  let created = await send();
  expect(created.status()).toBe(409);
  await expect(page.getByText('was changed or removed. Reload the page and choose again.').first()).toBeVisible();

  // The same send, made past the page with 101 own questions: the server refuses it too.
  r = await api(page, 'POST', '/api/org/questionnaires', {
    questionnaires: [many('Part one', 50), many('Part two', 50), many('Part three', 1)],
    expectedVersion: await stored(),
  });
  expect(r.status()).toBe(200);
  const now = await (await api(page, 'GET', '/api/org/questionnaires')).json();
  r = await api(page, 'POST', '/api/org/assessment-create', {
    ...created.request().postDataJSON(),
    requestId: `break-${run}-101`,
    customQuestionnaireIds: now.questionnaires.map((q) => q.id),
    customQuestionnairesVersion: now.version,
  });
  expect(r.status(), await r.text()).toBe(400);
  expect((await r.json()).error).toContain('at most 100 of your own questions');
  r = await api(page, 'POST', '/api/org/questionnaires', { questionnaires: [many('Part three', 2)], expectedVersion: await stored() });
  expect(r.status()).toBe(200);
  const count = async () => {
    const list = await api(page, 'GET', '/api/org/questionnaires');
    return (await list.json()).questionnaires.length;
  };
  expect(await count()).toBe(1);

  // The plan ends: the card and the tab say which plan has it, the server refuses, the list stays.
  await setStringFields(`organizations/${orgId}`, { subscriptionStatus: 'canceled' });
  await page.goto('/settings');
  await expect(card(page).getByTestId('plan-feature-notice')).toBeVisible();
  await expect(card(page).getByRole('button', { name: 'Add a questionnaire', exact: true })).toHaveCount(0);
  await page.goto('/assessments/new');
  await page.getByRole('button', { name: 'Custom', exact: true }).click();
  await expect(page.getByTestId('wizard-custom-plan-notice')).toBeVisible();
  r = await api(page, 'POST', '/api/org/questionnaires', { questionnaires: [], expectedVersion: await stored() });
  expect(r.status()).toBe(403);
  expect((await r.json()).code).toBe('plan_feature_required');
  // Packs alone still go out.
  await page.goto('/assessments/new');
  await page.getByPlaceholder('Search vendors...').fill(vendorName);
  await page.getByRole('button', { name: new RegExp(vendorName) }).click();
  created = await send();
  expect(created.status()).toBe(200);
  // The plan comes back: the stored list is there again, untouched.
  await setStringFields(`organizations/${orgId}`, { subscriptionStatus: 'active' });
  await page.goto('/settings');
  await expect(card(page).getByTestId('custom-questionnaire')).toHaveCount(1);
});
