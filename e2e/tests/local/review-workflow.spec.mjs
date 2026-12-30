import { expect, test } from '@playwright/test';
import { resolveTarget } from '../../lib/targets.mjs';
import { emulatorSignIn, getDocFields, markEmailVerified, putDocFields, waitForProfile } from '../../lib/emulatorAdmin.mjs';

// Issue #530: an administrator sets the company's review workflow (second approval and a
// review deadline); one person gives the first approval, another confirms it, and only then
// is the decision recorded. Emulators only; never a cloud target.
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'Synthetic-Pass-123!';
const run = Date.now().toString(36);
const annEmail = `workflow-ann-${run}@example.test`;
const benEmail = `workflow-ben-${run}@example.test`;
const vendorName = `Workflow Co ${run}`;
const shots = process.env.REVIEW_WORKFLOW_SHOTS || '';
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const DOCS = `http://${process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080'}/v1/projects/demo-guardentra-local/databases/(default)/documents`;

let orgId = '';
let assessmentId = '';

async function shot(page, name) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}

async function signIn(page, email) {
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
}

/** The plan as an operator or the payment webhook would leave it on the organization. */
async function setPlan(planId, subscriptionStatus) {
  const r = await fetch(`${DOCS}/organizations/${orgId}?updateMask.fieldPaths=planId&updateMask.fieldPaths=subscriptionStatus`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { planId: { stringValue: planId }, subscriptionStatus: { stringValue: subscriptionStatus } } }),
  });
  if (!r.ok) throw new Error(`setPlan failed: ${r.status}`);
}

/** A second person in the same workspace, as an accepted invitation would leave them. */
async function addColleague(email, name) {
  const r = await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD, displayName: name, returnSecureToken: true }),
  });
  const body = await r.json();
  if (!r.ok) throw new Error(`create colleague: ${body?.error?.message || r.status}`);
  const uid = body.localId;
  await markEmailVerified(uid);
  await putDocFields(`users/${uid}`, {
    uid: { stringValue: uid },
    email: { stringValue: email },
    displayName: { stringValue: name },
    organizationId: { stringValue: orgId },
    role: { stringValue: 'member' },
    createdAt: { stringValue: new Date().toISOString() },
  });
  return uid;
}

/** What the vendor would have submitted in the portal ten days ago: every question answered. */
async function vendorSubmits(id, questionIds) {
  const submittedAt = new Date(Date.now() - 10 * 86_400_000).toISOString();
  const answers = { mapValue: { fields: Object.fromEntries(questionIds.map((q) => [q, { stringValue: 'Yes' }])) } };
  const mask = ['answers', 'status', 'progressPct', 'progress', 'portalOpen', 'submittedAt', 'submittedSnapshot']
    .map((f) => `updateMask.fieldPaths=${f}`)
    .join('&');
  const r = await fetch(`${DOCS}/assessments/${id}?${mask}`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        answers,
        status: { stringValue: 'Under Review' },
        progressPct: { integerValue: '100' },
        progress: { integerValue: '100' },
        portalOpen: { booleanValue: false },
        submittedAt: { stringValue: submittedAt },
        submittedSnapshot: { mapValue: { fields: { submittedAt: { stringValue: submittedAt }, answers } } },
      },
    }),
  });
  if (!r.ok) throw new Error(`write answers: ${r.status}`);
}

async function openReview(page) {
  await page.goto('/assessments');
  await page.getByRole('row').filter({ hasText: vendorName }).getByRole('button', { name: 'Review' }).click();
  await expect(page.getByTestId('review-workflow-notice')).toBeVisible({ timeout: 30_000 });
}

test('W1 an administrator sets the workflow in Settings; a rule nobody could follow is refused', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create one' }).click();
  await page.getByPlaceholder('Full Name').fill('Ann Admin');
  await page.getByLabel('Company name').fill('Synthetic Company');
  await page.getByPlaceholder('Email Address').fill(annEmail);
  await page.getByPlaceholder('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create Account' }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 45_000 });
  const { uid } = await emulatorSignIn(annEmail, PASSWORD);
  orgId = (await waitForProfile(uid)).organizationId;

  // A new workspace is not on the Enterprise plan: it sees what the plan would add, not the card.
  await page.goto('/settings');
  await expect(page.getByTestId('review-workflow-plan')).toContainText('Custom workflows is part of the Enterprise plan');
  await expect(page.getByTestId('review-workflow-card')).toHaveCount(0);
  await shot(page, '0-settings-plan-needed');
  await setPlan('enterprise', 'active');
  await page.reload();
  const card = page.getByTestId('review-workflow-card');
  await expect(card).toBeVisible();
  // Nothing saved yet: today's behaviour is selected.
  await expect(card.getByRole('radio', { name: /Any reviewer/ })).toBeChecked();
  await expect(card.getByRole('radio', { name: /No second approval/ })).toBeChecked();
  await expect(card.getByRole('button', { name: 'Save workflow' })).toBeDisabled();
  await shot(page, '1-settings-default');

  await card.getByRole('radio', { name: /For every vendor/ }).check();
  await card.getByLabel('Review deadline').fill('5');
  await card.getByRole('button', { name: 'Save workflow' }).click();
  // One person in the workspace: a second approval could never be given.
  await expect(card.getByRole('alert')).toContainText('needs two people');
  expect(await getDocFields(`organizations/${orgId}/serverSettings/reviewWorkflow`)).toBeNull();

  await addColleague(benEmail, 'Ben Member');
  await card.getByRole('button', { name: 'Save workflow' }).click();
  await expect(card.getByRole('status')).toContainText('Saved');
  await expect(card.getByTestId('review-workflow-version')).toContainText('Version 1');
  await shot(page, '2-settings-saved');

  const stored = await getDocFields(`organizations/${orgId}/serverSettings/reviewWorkflow`);
  expect(stored.version).toBe(1);
  expect(stored.workflow.mapValue.fields.secondApproval.stringValue).toBe('always');
  expect(Number(stored.workflow.mapValue.fields.reviewDays.integerValue)).toBe(5);

  // Read back through the server after a reload.
  await page.reload();
  await expect(page.getByTestId('review-workflow-card').getByRole('radio', { name: /For every vendor/ })).toBeChecked();
  await expect(page.getByTestId('review-workflow-card').getByLabel('Review deadline')).toHaveValue('5');
});

test('W2 the first approval is kept and nothing is recorded yet', async ({ page }) => {
  expect(orgId, 'W1 must run first').not.toBe('');
  await signIn(page, annEmail);
  await page.goto('/vendors');
  await page.getByRole('button', { name: 'Add vendor' }).click();
  const form = page.locator('form').filter({ hasText: 'Add Vendor' });
  await form.locator('input[name="name"]').fill(vendorName);
  await form.locator('input[name="primaryContactName"]').fill('Synthetic Contact');
  await form.locator('input[name="primaryContactEmail"]').fill(`contact-${run}@example.test`);
  await form.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(form).toBeHidden({ timeout: 30_000 });

  await page.goto('/assessments/new');
  await page.getByPlaceholder('Search vendors...').fill(vendorName);
  await page.getByRole('button', { name: new RegExp(vendorName) }).click();
  await page.getByRole('button', { name: 'Preview questionnaire' }).click();
  await page.getByRole('button', { name: 'Continue to Send' }).click();
  const [created] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/org/assessment-create') && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Send assessment', exact: true }).click(),
  ]);
  expect(created.status(), await created.text()).toBe(200);
  assessmentId = String((await created.json()).assessmentId || '');
  await page.waitForURL(/\/assessments\?/);

  const assessment = await getDocFields(`assessments/${assessmentId}`);
  const questionIds = (assessment.questions?.arrayValue?.values || []).map((v) => v.mapValue.fields.id.stringValue);
  expect(questionIds.length).toBeGreaterThan(1);
  await vendorSubmits(assessmentId, questionIds);

  // The vendor submitted ten days ago and the deadline is five days: the list says so.
  await page.goto('/assessments');
  const row = page.getByRole('row').filter({ hasText: vendorName });
  await expect(row.getByTestId('review-workflow-mark')).toHaveText('Review 5 days late');
  await shot(page, '3-list-late');

  await row.getByRole('button', { name: 'Review' }).click();
  const notice = page.getByTestId('review-workflow-notice');
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(notice).toContainText('Every approval needs a second person.');
  await expect(notice.getByTestId('review-workflow-deadline')).toContainText('5 days late');
  await shot(page, '4-review-rules');

  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  const [answer] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/org/assessment-decision')),
    page.getByRole('button', { name: 'Approve & close' }).click(),
  ]);
  expect(answer.status(), await answer.text()).toBe(202);
  await expect(page.getByText('Your approval is saved. The decision is recorded once a second person confirms it.')).toBeVisible();

  // Nothing of a decision exists: the assessment is still under review.
  const after = await getDocFields(`assessments/${assessmentId}`);
  expect(after.decisionOutcome).toBeUndefined();
  expect(after.status).toBe('Under Review');
  expect((await getDocFields(`assessment_approvals/${assessmentId}`)).status).toBe('pending');
  await expect(page.getByRole('row').filter({ hasText: vendorName }).getByTestId('review-workflow-mark')).toHaveText(
    'Waiting for a second approval',
  );
  await shot(page, '5-list-waiting');

  // The same person cannot confirm it: the review screen says who has to.
  await openReview(page);
  await expect(page.getByTestId('review-workflow-pending')).toContainText('You gave the first approval');
  await expect(page.getByTestId('review-workflow-use-approval')).toHaveCount(0);
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  const [again] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/org/assessment-decision')),
    page.getByRole('button', { name: 'Approve & close' }).click(),
  ]);
  expect(again.status()).toBe(202);
  expect((await getDocFields(`assessments/${assessmentId}`)).decisionOutcome).toBeUndefined();
});

test('W3 a second person confirms and the decision is recorded', async ({ page }) => {
  expect(assessmentId, 'W2 must run first').not.toBe('');
  await signIn(page, benEmail);
  await page.goto('/assessments');
  await expect(page.getByRole('row').filter({ hasText: vendorName }).getByTestId('review-workflow-mark')).toHaveText(
    'Needs your approval',
  );
  await shot(page, '6-list-needs-you');

  await openReview(page);
  const pending = page.getByTestId('review-workflow-pending');
  await expect(pending).toContainText('wants to approve this vendor with residual risk');
  await shot(page, '7-review-second-person');
  await pending.getByTestId('review-workflow-use-approval').click();
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveAttribute('aria-pressed', 'true');

  const [answer] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/org/assessment-decision')),
    page.getByRole('button', { name: 'Approve & close' }).click(),
  ]);
  expect(answer.status(), await answer.text()).toBe(200);
  await expect(page.getByText('Approved. Next review scheduled in 12 months.')).toBeVisible();

  const after = await getDocFields(`assessments/${assessmentId}`);
  expect(after.decisionOutcome).toBe('approved');
  expect(after.status).toBe('Completed');
  expect((await getDocFields(`assessment_approvals/${assessmentId}`)).status).toBe('confirmed');
  await expect(page.getByRole('row').filter({ hasText: vendorName }).getByTestId('review-workflow-mark')).toHaveCount(0);

  await openReview(page);
  await expect(page.getByTestId('review-workflow-confirmed')).toContainText('confirmed by');
  await shot(page, '8-review-confirmed');

  // A member reads the rules in Settings and cannot change them.
  await page.goto('/settings');
  const card = page.getByTestId('review-workflow-card');
  await expect(card.getByTestId('review-workflow-summary')).toContainText('Every approval needs a second person.');
  await expect(card.getByRole('button', { name: 'Save workflow' })).toHaveCount(0);
});
