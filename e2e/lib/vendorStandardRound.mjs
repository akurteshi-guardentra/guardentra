/**
 * Browser steps for the customer's own vendor standard (#436 B11), shared by the
 * emulator spec and the staging run: an administrator writes the standard, a
 * reviewer judges a vendor's submitted answers against it, a reworded requirement
 * asks again, and the recorded decision closes the check. Synthetic data only.
 * The AI draft must be off. Opening a review also asks for the app's automatic AI
 * summary; the round answers that request itself, so it causes no model call.
 */
import { expect } from '@playwright/test';
import { approveOpenReview, openReview, vendorFirstSubmission } from './remediationRound.mjs';
import { addVendor, sendQuestionnaire } from './switchOnRounds.mjs';

async function readStandard(request, authorization) {
  const response = await request.get('/api/org/standard', { headers: { Authorization: authorization } });
  expect(response.status(), 'standard read').toBe(200);
  return response.json();
}

/** Every requirement a run writes. A cancelled run leaves them behind; they are never "the earlier standard". */
const OF_ANY_RUN = /^Synthetic \S+: /;

/**
 * Puts back the wording the workspace had before the run (the requirements get new ids).
 * Returns 'restored', 'changed since' when someone else edited the standard meanwhile
 * (theirs is kept), or 'failed'. `wait` pauses between tries: the route shares a
 * request limit of one minute with the other saves of a run.
 */
export async function restoreStandard(request, authorization, requirements, wait) {
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    if (attempt > 1) await wait(attempt === 2 ? 5_000 : 61_000);
    try {
      const stored = await readStandard(request, authorization);
      const wording = (list) => JSON.stringify(list.map(({ text }) => text));
      // Never replaced, or an earlier try was stored and only its answer was lost.
      if (wording(stored.requirements) === wording(requirements)) return 'restored';
      if (!stored.requirements.every(({ text }) => OF_ANY_RUN.test(text))) return 'changed since';
      const response = await request.post('/api/org/standard', {
        data: { requirements: requirements.map(({ text }) => ({ text })), expectedVersion: stored.version },
        headers: { Authorization: authorization },
      });
      if (response.status() === 200) return 'restored';
    } catch {
      // Tried again below; the caller reports what is left.
    }
  }
  return 'failed';
}

const settingsCard = async (page) => {
  await page.goto('/settings');
  const card = page.getByTestId('vendor-standard-card');
  await expect(card).toBeVisible({ timeout: 45_000 });
  return card;
};

/** `onBefore` hears what the workspace had, before anything is changed, so a failed run can put it back. */
export async function vendorStandardRound({ step, reviewer, authorization, newVendorPage, vendorName, contact, stamp, onBefore, onSent }) {
  const headers = { Authorization: authorization };
  const summary = (check) => check.getByTestId('standard-check-summary');
  const items = (check) => check.getByTestId('standard-check-item');
  const press = async (check, index, name) => {
    const button = items(check).nth(index).getByRole('button', { name, exact: true });
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
  };

  await reviewer.route('**/api/ai/generate', (route) =>
    route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'manual_review' }) }));
  await step('the standard is on and its AI draft is off', async () => {
    const standard = await readStandard(reviewer.request, authorization);
    expect([standard.available, standard.aiAvailable, standard.canEdit]).toEqual([true, false, true]);
    onBefore(standard.requirements.filter(({ text }) => !OF_ANY_RUN.test(text)));
  });
  await step('administrator writes three requirements', async () => {
    const card = await settingsCard(reviewer);
    await expect(card.getByTestId('vendor-standard-ai-note')).toHaveCount(0);
    const removals = card.getByRole('button', { name: /^Remove requirement / });
    for (let left = await removals.count(); left > 0; left -= 1) {
      await removals.first().click();
      await expect(removals).toHaveCount(left - 1);
    }
    const texts = [
      `Synthetic ${stamp}: staff use two-step sign-in.`,
      `Synthetic ${stamp}: we hear about an incident within 72 hours.`,
      `Synthetic ${stamp}: an outside firm tests the service every year.`,
    ];
    for (const [index, text] of texts.entries()) {
      await card.getByRole('button', { name: 'Add a requirement' }).click();
      await card.getByRole('textbox', { name: `Requirement ${index + 1}`, exact: true }).fill(text);
    }
    await card.getByRole('button', { name: 'Save standard' }).click();
    await expect(card.getByRole('status')).toContainText('Saved as version', { timeout: 30_000 });
  });

  await step('vendor added', () => addVendor(reviewer, vendorName, contact));
  let sent;
  const link = await step('questionnaire sent', () =>
    sendQuestionnaire(reviewer, vendorName, { onSent: (item) => { sent = item; onSent(item); } }));
  await step('vendor submits and is not shown the standard', async () => {
    const vendor = await newVendorPage();
    const answers = [];
    vendor.on('response', (r) => {
      if (new URL(r.url()).pathname.startsWith('/api/')) answers.push(r.text().catch(() => ''));
    });
    await vendorFirstSubmission(vendor, link);
    const received = await Promise.all(answers);
    expect(received.some((text) => text.length > 0), 'portal answers were readable').toBe(true);
    expect(received.some((text) => text.includes(`Synthetic ${stamp}`))).toBe(false);
    await expect(vendor.getByText(`Synthetic ${stamp}`)).toHaveCount(0);
  });

  const check = reviewer.getByTestId('standard-check');
  await step('reviewer judges all three, with a reason', async () => {
    await openReview(reviewer, vendorName);
    await expect(summary(check)).toHaveText('None of the 3 requirements judged yet.', { timeout: 45_000 });
    await expect(check.getByRole('button', { name: /Ask the AI/ })).toHaveCount(0);
    await press(check, 0, 'Not met');
    await items(check).nth(0).getByRole('button', { name: 'Add a reason' }).click();
    await items(check).nth(0).getByLabel('Reason for requirement 1').fill('Synthetic reason.');
    await items(check).nth(0).getByRole('button', { name: 'Save reason' }).click();
    // The box closes only when the server stored the reason.
    await expect(items(check).nth(0).getByLabel('Reason for requirement 1')).toHaveCount(0);
    await expect(items(check).nth(0)).toContainText('Synthetic reason.');
    await press(check, 1, 'Met');
    await press(check, 2, 'Not applicable');
    await expect(summary(check)).toHaveText('3 of 3 requirements judged: 1 met, 1 not met, 1 not applicable.');
  });
  await step('the server refuses an AI draft', async () => {
    const response = await reviewer.request.post('/api/ai/standard-check', { data: { assessmentId: sent.assessmentId }, headers });
    expect(response.status()).toBe(404);
  });
  await step('a reworded requirement asks again, the others stay', async () => {
    const card = await settingsCard(reviewer);
    await card.getByRole('textbox', { name: 'Requirement 2', exact: true }).fill(`Synthetic ${stamp}: we hear about an incident within 24 hours.`);
    await card.getByRole('button', { name: 'Save standard' }).click();
    await expect(card.getByRole('status')).toContainText('Saved as version', { timeout: 30_000 });
    await openReview(reviewer, vendorName);
    await expect(summary(check)).toHaveText(
      '2 of 3 requirements judged: 0 met, 1 not met, 1 not applicable, 1 not judged yet.', { timeout: 45_000 },
    );
    await expect(items(check).nth(1)).toContainText('reworded after it was judged');
    await press(check, 1, 'Not met');
  });
  await step('the result goes into the decision notes and the vendor is approved', async () => {
    await check.getByRole('button', { name: 'Add the result to the decision notes' }).click();
    await expect(check.getByRole('status')).toContainText('Added');
    const decision = await approveOpenReview(reviewer);
    sent.closed = true;
    const { decisionNotes } = decision.postDataJSON();
    expect(decisionNotes).toContain('3 of 3 requirements judged: 0 met, 2 not met, 1 not applicable.');
    expect(decisionNotes).toContain('(Synthetic reason.)');
  });
  await step('after the decision the check is closed', async () => {
    const response = await reviewer.request.get(`/api/standard-check?assessmentId=${encodeURIComponent(sent.assessmentId)}`, { headers });
    expect(response.status()).toBe(200);
    const { check: view } = await response.json();
    expect([view.locked, view.items.length]).toEqual([true, 3]);
    const refused = await reviewer.request.post('/api/standard-check/verdict', {
      data: { assessmentId: sent.assessmentId, requirementId: view.items[0].id, standardVersion: view.standardVersion, verdict: 'met' },
      headers,
    });
    expect(refused.status()).toBe(409);
  });
}
