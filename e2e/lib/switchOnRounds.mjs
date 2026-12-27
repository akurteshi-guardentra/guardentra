/**
 * Browser steps for the two features that are switched on per environment:
 * a vendor reusing its earlier answers (#370) and partner workspaces (#354).
 * Post-release QA runs them on staging, by hand. Synthetic data only.
 */
import { expect } from '@playwright/test';
import { FIRST_NOTE, answer, approveOpenReview, openReview, saveDraft, vendorFirstSubmission, vendorLinkPath } from './remediationRound.mjs';

/** For a wait that starts early and is awaited later: its timeout then fails that await, not the whole process. */
const later = (wait) => {
  wait.catch(() => {});
  return wait;
};

/**
 * The vendors of one run. Neither name contains the other, because the screens search by "contains";
 * both fit the names the clean-up may archive (journeyVendorCleanup.mjs).
 */
export const runVendorNames = (stamp) => ({ own: `E2E Journey ${stamp}`, added: `E2E Journey 2-${stamp}` });

const post = (page, path) =>
  page.waitForResponse(
    (r) => new URL(r.url()).pathname === path && r.request().method() === 'POST',
    { timeout: 45_000 },
  );

export async function addVendor(page, name, contact) {
  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Add vendor' }).click();
  const form = page.locator('form').filter({ hasText: 'Add Vendor' });
  await form.locator('input[name="name"]').fill(name);
  if (contact) {
    await form.locator('input[name="primaryContactName"]').fill('E2E Journey');
    await form.locator('input[name="primaryContactEmail"]').fill(contact);
  }
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden({ timeout: 45_000 });
}

/** Sends one questionnaire. `onSent` hears about it at once, so a failed run can still close it. */
export async function sendQuestionnaire(page, vendorName, { reuse, onSent }) {
  await page.goto('/assessments/new');
  await page.getByPlaceholder('Search vendors...').fill(vendorName);
  await page.getByRole('button', { name: new RegExp(vendorName) }).click();
  await expect(page.getByText('Selected vendor')).toBeVisible();
  await page.getByRole('button', { name: 'Preview questionnaire' }).click();
  await page.getByRole('button', { name: 'Continue to Send' }).click();
  // Without `reuse` the choice is left alone: it is only there where answer reuse is switched on.
  if (reuse !== undefined) {
    const choice = page.getByRole('checkbox', { name: /Let this vendor reuse their earlier answers/ });
    await expect(choice).not.toBeChecked();
    if (reuse) await choice.check();
  }
  const [sent, notified] = await Promise.all([
    post(page, '/api/org/assessment-create').then(async (created) => {
      expect(created.status(), 'assessment create').toBe(200);
      const authorization = (await created.request().allHeaders()).authorization || '';
      const item = { assessmentId: String((await created.json()).assessmentId), authorization };
      onSent(item);
      return item;
    }),
    post(page, '/api/notify/mail'),
    page.getByRole('button', { name: 'Send assessment', exact: true }).click(),
  ]);
  // Only a sent assessment can be answered. The emulators queue no email but answer the same.
  expect(notified.status(), 'invite').toBe(200);
  sent.link = await vendorLinkPath(page.request, sent.assessmentId, sent.authorization);
  return sent.link;
}

async function startDraft(page, link) {
  await page.goto(link);
  await page.getByRole('button', { name: 'Start Questionnaire', exact: true }).click();
  await answer(page, 'Yes');
  await saveDraft(page);
}

/**
 * Rejects the questionnaires a run sent, so their reminders stop and the vendor can be archived.
 * The server decides only a started questionnaire, so an untouched one gets one answer first.
 * Returns how many are still open.
 */
export async function closeQuestionnaires(request, sent, newVendorPage) {
  const reject = async ({ assessmentId, authorization }) => {
    const response = await request.post('/api/org/assessment-decision', {
      data: {
        assessmentId, outcome: 'rejected', residualRiskLevel: 'Medium',
        decisionNotes: 'Synthetic decision: closes the test questionnaire.',
      },
      headers: { Authorization: authorization },
    });
    return response.status() === 200;
  };
  for (const item of sent.filter((s) => !s.closed)) {
    item.closed = await reject(item).catch(() => false);
    if (!item.closed && item.link) {
      item.closed = await startDraft(await newVendorPage(), item.link).then(() => reject(item)).catch(() => false);
    }
  }
  return sent.filter((s) => !s.closed).length;
}

/**
 * The vendor answers once, then gets the same questionnaire twice more: without the
 * customer's permission nothing is offered; with it, the earlier answer is offered
 * and fills in only when the vendor presses the button.
 */
export async function answerReuseRound({ step, reviewer, newVendorPage, vendorName, contact, onSent }) {
  await step('vendor added', () => addVendor(reviewer, vendorName, contact));
  const first = await step('first questionnaire sent', () => sendQuestionnaire(reviewer, vendorName, { reuse: false, onSent }));
  await step('vendor submits the first one', async () => vendorFirstSubmission(await newVendorPage(), first));

  const open = async (link) => {
    const page = await newVendorPage();
    const asked = later(page.waitForResponse(
      (r) => /previous-answers/.test(new URL(r.url()).pathname), { timeout: 120_000 },
    ));
    await page.goto(link);
    await page.getByRole('button', { name: 'Start Questionnaire', exact: true }).click();
    expect((await asked).status(), 'earlier answers request').toBe(200);
    return page;
  };
  const hint = (page) => page.getByTestId('previous-answer-hint');
  const note = (page) => page.getByRole('main').locator('h2').locator('..').locator('textarea').first();

  const second = await step('second questionnaire sent without permission', () => sendQuestionnaire(reviewer, vendorName, { reuse: false, onSent }));
  await step('without permission no earlier answer is offered', async () => {
    const page = await open(second);
    await expect(note(page)).toBeVisible();
    await page.waitForTimeout(1_500);
    await expect(hint(page)).toHaveCount(0);
  });

  const third = await step('third questionnaire sent with permission', () => sendQuestionnaire(reviewer, vendorName, { reuse: true, onSent }));
  await step('with permission the earlier answer is offered, not filled in', async () => {
    const page = await open(third);
    await expect(hint(page)).toBeVisible();
    await expect(hint(page)).toContainText(FIRST_NOTE);
    await expect(note(page)).toHaveValue('');
    await hint(page).getByRole('button', { name: 'Use this answer' }).click();
    await expect(note(page)).toHaveValue(FIRST_NOTE);
    await saveDraft(page);
  });
}

/** /api/partner answers 30 requests a minute per address, and both companies share one here. */
const LIMITER_WINDOW_MS = 61_000;

export async function signUpCompany(page, { name, company, email, password }) {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create one' }).click();
  await page.getByPlaceholder('Full Name').fill(name);
  await page.getByLabel('Company name').fill(company);
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(password);
  await page.getByRole('button', { name: 'Create Account' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 90_000 });
}

/**
 * What the server says when the partner's person rates a vendor that does not exist in the client
 * workspace: "vendor_missing" means the workspace was opened, "workspace_access_denied" that it was not.
 */
async function askServerAsPartner(page, authorization, clientOrgId) {
  const response = await page.request.post('/api/org/vendor-triage', {
    data: {
      vendorId: 'e2e-no-such-vendor',
      answers: {
        dataExposure: ['public'], accessLevel: 'none', businessCriticality: 'low', requirements: ['none'], reviewCadence: 'annual',
      },
    },
    headers: { Authorization: authorization, 'X-Guardentra-Workspace': clientOrgId },
  });
  return `${response.status()} ${(await response.json().catch(() => ({}))).code}`;
}

const rowsNamed = (page, vendorName) => page.getByRole('row').filter({ hasText: vendorName });

/** The numbers of one client on the partner's "Your clients" card, as the server sent them. */
async function clientNumbers(partner, clientOrgId) {
  const [answered] = await Promise.all([
    partner.waitForResponse((r) => new URL(r.url()).pathname === '/api/partner/rollup', { timeout: 90_000 }),
    partner.goto('/dashboard'),
  ]);
  expect(answered.status(), 'client overview').toBe(200);
  const row = (await answered.json()).clients.find((c) => c.organizationId === clientOrgId);
  await expect(partner.getByTestId('client-rollup-row')).toHaveCount(1);
  await expect(partner.getByTestId('client-rollup-row')).toContainText(`${row.toReview}${row.partial ? '+' : ''} to review`);
  return row;
}

/** The partner's person, already in the client workspace, rates a vendor and decides on its answers. */
async function partnerReviewSteps({ step, client, partner, partnerPerson, clientVendor, clientOrgId, newVendorPage, onSent }) {
  const inClientWorkspace = (request) => request.headers()['x-guardentra-workspace'] === clientOrgId;
  const leave = () => partner.getByRole('button', { name: 'Back to my organization' }).first().click();

  await step('partner rates the client vendor', async () => {
    await partner.goto('/assessments/triage');
    await partner.getByRole('combobox', { name: 'Vendor', exact: true }).click();
    await partner.getByRole('option', { name: clientVendor, exact: true }).click();
    for (const choice of ['Public or non-sensitive information', 'No system access (data/docs only)',
      'Nice-to-have / easy to pause', 'No special regulatory or customer mandates', 'Annually is enough']) {
      await partner.getByRole('button', { name: choice, exact: true }).click();
      await partner.getByRole('button', { name: /^(Next question|Generate recommendation)$/ }).click();
    }
    const [saved] = await Promise.all([
      post(partner, '/api/org/vendor-triage'),
      partner.getByRole('button', { name: 'Save this rating', exact: true }).click(),
    ]);
    expect(saved.status(), 'rating').toBe(200);
    expect(inClientWorkspace(saved.request())).toBe(true);
  });

  let sent;
  await step('client sends a questionnaire and the vendor answers', async () => {
    const link = await sendQuestionnaire(client, clientVendor, { reuse: false, onSent: (item) => { sent = item; onSent(item); } });
    await vendorFirstSubmission(await newVendorPage(), link);
  });
  const before = await step('partner overview counts the waiting review', async () => {
    await leave();
    const row = await clientNumbers(partner, clientOrgId);
    // Past 500 records the server stops counting, so only the card itself can be checked.
    if (row.partial) console.log('NOTE the client has too many records for exact counts');
    else expect(row.toReview).toBeGreaterThan(0);
    return row;
  });
  await step('partner opens the client from the overview and approves', async () => {
    await partner.getByTestId('client-rollup-row').getByRole('button', { name: /^Open / }).click();
    await partner.waitForURL(/\/assessments$/);
    await openReview(partner, clientVendor);
    const decision = await approveOpenReview(partner);
    sent.closed = true;
    expect(inClientWorkspace(decision)).toBe(true);
  });
  await step('client sees the decision marked as partner staff', async () => {
    await client.goto('/assessments');
    await client.getByPlaceholder('Search assessments...').fill(clientVendor);
    await client.getByRole('row').filter({ hasText: clientVendor }).click();
    const recorded = client.getByRole('heading', { name: 'Decision recorded', exact: true }).locator('..');
    await expect(recorded.getByText('Approved', { exact: true })).toBeVisible({ timeout: 45_000 });
    // A session from before the name was saved carries no name: the server then writes the plain mark.
    await expect(recorded.getByText(new RegExp(`^(${partnerPerson} \\(partner staff\\)|Partner staff)$`))).toBeVisible();
  });
  await step(before.partial ? 'partner overview loads again' : 'partner overview counts one review less', async () => {
    await leave();
    const after = await clientNumbers(partner, clientOrgId);
    if (!before.partial) expect(after.toReview).toBe(before.toReview - 1);
  });
}

/**
 * A client asks a partner company, the partner confirms and assigns its person, that person
 * works in the client's vendor list, and removing the partner ends the access.
 *
 * reads 'closed': the Firestore setting system/partner_access is absent, so the client's list
 * must stay empty for the partner. reads 'open': the list shows, a vendor can be added, and the
 * partner's person rates the client's vendor and decides on its answers.
 */
export async function partnerRound({ step, client, partner, partnerCompany, partnerPerson, clientVendor, reads, addedVendor, onAsked, newVendorPage, onSent }) {
  const code = await step('partner reads its code', async () => {
    await partner.goto('/settings');
    const own = partner.getByTestId('own-partner-code');
    await expect(own).toBeVisible({ timeout: 45_000 });
    return (await own.innerText()).trim();
  });
  await step('client asks, and sees no company name yet', async () => {
    await client.goto('/settings');
    await client.getByLabel('Partner code').fill(code);
    await client.getByRole('button', { name: 'Ask this partner' }).click();
    onAsked(code);
    const row = client.getByTestId('partner-list').getByRole('listitem').filter({ hasText: code });
    await expect(row).toContainText('Waiting for the partner to confirm', { timeout: 30_000 });
    await expect(row).not.toContainText(partnerCompany);
  });
  await step('before the partner confirms it has nothing to work in', async () => {
    await partner.reload();
    await expect(partner.getByTestId('partner-request-list')).toBeVisible({ timeout: 30_000 });
    await expect(partner.getByTestId('client-list')).toHaveCount(0);
    await expect(partner.getByTestId('workspace-bar')).toHaveCount(0);
  });
  await step('partner confirms and assigns its person', async () => {
    await partner.getByTestId('partner-request-list').getByRole('button', { name: /^Confirm / }).click();
    const list = partner.getByTestId('client-list');
    await expect(list).toBeVisible({ timeout: 30_000 });
    await list.getByLabel(/^Team member for /).selectOption({ label: partnerPerson });
    await list.getByRole('button', { name: 'Give access' }).click();
    await expect(list.getByRole('button', { name: `End access for ${partnerPerson}` })).toBeVisible({ timeout: 30_000 });
  });
  await partner.waitForTimeout(LIMITER_WINDOW_MS);
  const access = await step('partner enters the client workspace', async () => {
    const signedIn = later(partner.waitForRequest(
      (q) => new URL(q.url()).pathname.startsWith('/api/partner/') && Boolean(q.headers().authorization), { timeout: 120_000 },
    ));
    await partner.goto('/vendors');
    const bar = partner.getByTestId('workspace-bar');
    await expect(bar).toBeVisible({ timeout: 45_000 });
    const [clientOrgId] = await bar.getByLabel('Work in').selectOption({ index: 1 });
    await bar.getByRole('button').click();
    await expect(bar).toContainText('as partner staff', { timeout: 30_000 });
    return { clientOrgId, authorization: (await signedIn).headers().authorization };
  });
  await step('the server lets the partner into the client workspace', async () => {
    expect(await askServerAsPartner(partner, access.authorization, access.clientOrgId)).toBe('404 vendor_missing');
  });
  if (reads === 'closed') {
    await step('with the partner setting off the client list stays closed', async () => {
      // The page must say it could not load the list: an empty page alone would prove nothing.
      await expect(partner.getByText(/^(Cloud vendors unavailable|Local vendor mode)$/)).toBeVisible({ timeout: 45_000 });
      await expect(rowsNamed(partner, clientVendor)).toHaveCount(0);
    });
  } else {
    await step('partner sees the client vendor', async () => {
      await partner.getByPlaceholder('Search vendors...').fill(clientVendor);
      await expect(rowsNamed(partner, clientVendor)).toHaveCount(1, { timeout: 45_000 });
    });
    await step('partner adds a vendor for the client, marked as partner staff', async () => {
      await addVendor(partner, addedVendor);
      await client.goto('/vendors');
      await client.getByPlaceholder('Search vendors...').fill(addedVendor);
      await expect(rowsNamed(client, addedVendor)).toHaveCount(1, { timeout: 45_000 });
      await expect(rowsNamed(client, addedVendor)).toContainText('(partner staff)');
    });
    await partnerReviewSteps({ step, client, partner, partnerPerson, clientVendor, clientOrgId: access.clientOrgId, newVendorPage, onSent });
  }
  await partner.waitForTimeout(LIMITER_WINDOW_MS);
  await step('client removes the partner, and its access ends', async () => {
    await client.goto('/settings');
    const row = client.getByTestId('partner-list').getByRole('listitem').filter({ hasText: partnerCompany });
    await expect(row).toBeVisible({ timeout: 45_000 });
    await row.getByRole('button', { name: `Remove ${partnerCompany}` }).click();
    await row.getByRole('button', { name: 'Yes, remove' }).click();
    await expect(row).toHaveCount(0, { timeout: 30_000 });
    // The same person and the same request as before the removal.
    expect(await askServerAsPartner(partner, access.authorization, access.clientOrgId)).toBe('403 workspace_access_denied');
    await partner.goto('/vendors');
    await expect(partner.getByText('as partner staff')).toHaveCount(0, { timeout: 45_000 });
    await expect(partner.getByRole('heading', { name: 'Vendors', exact: true })).toBeVisible();
    await partner.waitForTimeout(3_000);
    await expect(rowsNamed(partner, clientVendor)).toHaveCount(0);
  });
}
