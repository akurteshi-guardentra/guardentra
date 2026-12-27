/**
 * Browser steps of the round after a "Remediate" decision (#481), shared by the
 * emulator spec and the staging run: the vendor submits, the reviewer sends it
 * back, the vendor corrects one answer, saves, reloads, submits again, and the
 * reviewer approves. Synthetic data only.
 */
import { expect } from '@playwright/test';

export const FIRST_NOTE = 'Synthetic note: planned for next quarter';
export const CORRECTED_NOTE = 'Synthetic note: corrected after the review';
const RECEIPT = 'Submission received';

const questionPanel = (page) => page.getByRole('main').locator('h2').locator('..');

const post = (page, path) =>
  page.waitForResponse(
    (response) => new URL(response.url()).pathname === path && response.request().method() === 'POST',
    { timeout: 45_000 },
  );

/** The vendor's private link, from the route the signed-in administrator uses. */
export async function vendorLinkPath(request, assessmentId, authorization) {
  const issued = await request.post('/api/org/portal-link', {
    data: { assessmentId },
    headers: { Authorization: authorization },
  });
  expect(issued.status(), 'vendor link request').toBe(200);
  const link = new URL(String((await issued.json()).url));
  return link.pathname + link.hash;
}

/** Picks "Yes" (or the first choice), or "No" (or the last choice). */
export async function answer(page, want) {
  const panel = questionPanel(page);
  const named = panel.getByRole('button', { name: want, exact: true });
  if (await named.count()) return named.first().click();
  const choices = panel.locator('.grid button');
  await expect(choices.first()).toBeVisible();
  return (want === 'Yes' ? choices.first() : choices.last()).click();
}

export async function saveDraft(page) {
  await page.getByRole('button', { name: 'Save Draft', exact: true }).click();
  const saved = page.getByText('Saved', { exact: true });
  const failed = page.getByText(/^Save failed/);
  await expect(saved.or(failed).first()).toBeVisible({ timeout: 30_000 });
  expect(await failed.count(), 'draft save refused').toBe(0);
}

async function submit(page) {
  const review = page.getByTestId('portal-review-step');
  if (!(await review.isVisible())) await page.getByTestId('portal-review-step-link').click();
  await expect(page.getByTestId('portal-review-status')).toContainText('Every required question has an answer');
  await page.getByRole('checkbox', { name: /answers and evidence provided are accurate/i }).check();
  await page.getByRole('checkbox', { name: /authorized to respond/i }).check();
  await page.getByPlaceholder('Your name').fill('E2E Journey');
  const [submitted] = await Promise.all([
    post(page, '/api/portal/submit'),
    page.getByRole('button', { name: 'Submit', exact: true }).click(),
  ]);
  expect(submitted.status(), 'submit').toBe(200);
  // "deduplicated" means the server kept what it had and stored nothing new.
  expect((await submitted.json()).deduplicated, 'submission was stored').toBe(false);
  await expect(page.getByText(RECEIPT, { exact: true })).toBeVisible({ timeout: 30_000 });
}

/** First round: every question answered, the first one with "No" and a note. */
export async function vendorFirstSubmission(page, linkPath) {
  await page.goto(linkPath);
  await page.getByRole('button', { name: 'Start Questionnaire', exact: true }).click();
  await answer(page, 'No');
  await questionPanel(page).locator('textarea').first().fill(FIRST_NOTE);
  const next = page.getByRole('button', { name: 'Next Question' });
  for (let i = 0; i < 200 && (await next.isVisible()); i += 1) {
    const title = questionPanel(page).locator('h2').first();
    const previous = await title.innerText();
    await next.click();
    // Without this wait the choices of the question just left can still be read.
    await expect(title).not.toHaveText(previous);
    await answer(page, 'Yes');
  }
  await saveDraft(page);
  await submit(page);
}

/** The vendor opens the same link after the decision, corrects, reloads and submits. */
export async function vendorCorrection(page, linkPath) {
  // Leave the receipt first: going to the same address with only a new "#" part
  // would not load the page again.
  await page.goto('about:blank');
  await page.goto(linkPath);
  // A returned questionnaire opens on its first question, with the answers in place.
  const note = questionPanel(page).locator('textarea').first();
  await expect(note).toHaveValue(FIRST_NOTE, { timeout: 45_000 });
  await answer(page, 'Yes');
  await note.fill(CORRECTED_NOTE);
  await saveDraft(page);
  await page.reload();
  await expect(note, 'the corrected draft survives a reload').toHaveValue(CORRECTED_NOTE, { timeout: 45_000 });
  await submit(page);
  await page.reload();
  await expect(page.getByText(RECEIPT, { exact: true })).toBeVisible({ timeout: 45_000 });
}

export async function openReview(page, vendorName) {
  await page.goto('/assessments');
  await page.getByPlaceholder('Search assessments...').fill(vendorName);
  await page.getByRole('row').filter({ hasText: vendorName }).click();
  await expect(page.getByText('Your decision', { exact: true })).toBeVisible({ timeout: 45_000 });
}

async function setResidualRisk(page) {
  const residual = page.getByRole('combobox', { name: 'Residual risk' });
  if ((await residual.getAttribute('data-value')) !== 'Medium') {
    await residual.click();
    await page.getByRole('option', { name: 'Medium', exact: true }).click();
  }
  await expect(residual).toHaveAttribute('data-value', 'Medium');
}

async function recordDecision(page, button) {
  const [decided] = await Promise.all([
    post(page, '/api/org/assessment-decision'),
    page.getByRole('button', { name: button, exact: true }).click(),
  ]);
  expect(decided.status(), 'decision').toBe(200);
  return decided.request();
}

/** Sends the review that is open on the page back to the vendor; returns the request that recorded it. */
export async function sendBackOpenReview(page) {
  await page.getByRole('button', { name: 'Remediate', exact: true }).click();
  await page.getByPlaceholder(/^Required:/).fill('Synthetic decision: correct the first answer.');
  await page.getByPlaceholder('Accountable owner').fill('E2E Journey');
  await page.getByLabel('Due date').fill(new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10));
  await setResidualRisk(page);
  return recordDecision(page, 'Record remediation');
}

export async function reviewerSendsBack(page, vendorName) {
  await openReview(page, vendorName);
  await sendBackOpenReview(page);
}

/** Approves the review that is open on the page; returns the request that recorded it. */
export async function approveOpenReview(page) {
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await setResidualRisk(page);
  return recordDecision(page, 'Approve & close');
}

/** Declines the review that is open on the page; returns the request that recorded it. */
export async function rejectOpenReview(page) {
  await page.getByRole('button', { name: 'Reject', exact: true }).click();
  await setResidualRisk(page);
  return recordDecision(page, 'Reject & close');
}

/** The reviewer sees the corrected answer, not the returned one, and approves; returns the request that recorded it. */
export async function reviewerApprovesCorrection(page, vendorName) {
  await openReview(page, vendorName);
  await page.locator('#review-tab-answers').click();
  await expect(page.getByText(CORRECTED_NOTE).first()).toBeVisible();
  await expect(page.getByText(FIRST_NOTE)).toHaveCount(0);
  return approveOpenReview(page);
}
