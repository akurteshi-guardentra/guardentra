/**
 * #124 staging journey, manual dispatch only.
 * One synthetic vendor, one assessment invite to E2E_MAIL_TO (@guardentra.com).
 * Writes on staging. Does not deploy, does not touch production, and does not delete
 * existing rows. Inbox receipt is recorded BLOCKED: this job cannot read a mailbox.
 * Logs statuses, ids, and counts only. No address, token, or file bytes.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { test, expect } from '../../lib/fixtures.mjs';
import { assertJourneyRun, PINNED_JOURNEY_SHA } from '../../lib/journeyGuard.mjs';
import { cleanPdfBytes, eicarPdfBytes } from '../../lib/journeyFixtures.mjs';

const email = process.env.E2E_ADMIN_EMAIL;
const password = process.env.E2E_ADMIN_PASSWORD;
const steps = [];

function record(id, name, status, detail) {
  const safe = String(detail || '').replace(/[A-Z0-9._%+-]+@guardentra\.com/gi, '[mailbox]');
  steps.push({ id, name, status, detail: safe });
  console.log(`STEP ${id} ${status} ${name} ${safe}`);
  if (status === 'FAIL') throw new Error(`${id} ${name}: ${safe}`);
}

function writeEvidence(observedSha) {
  mkdirSync('test-results', { recursive: true });
  writeFileSync(
    'test-results/journey-evidence.json',
    JSON.stringify(
      {
        issue: 124,
        pinnedSha: PINNED_JOURNEY_SHA,
        observedSha: observedSha || null,
        steps,
      },
      null,
      2,
    ),
  );
}

async function signIn(page) {
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 90_000 });
}

async function health(page) {
  const res = await page.request.get('/api/health');
  const body = await res.json().catch(() => ({}));
  return { status: res.status(), release: body.release || {} };
}

async function answerCurrent(page) {
  const panel = page.locator('main').locator('div').filter({ has: page.locator('h2') }).first();
  const yes = panel.getByRole('button', { name: 'Yes', exact: true });
  if (await yes.count()) {
    await yes.first().click();
    return;
  }
  const choice = panel.locator('.grid button').first();
  await expect(choice).toBeVisible();
  await choice.click();
}

async function upload(page, name, bytes) {
  await page.locator('input[type="file"]').setInputFiles({
    name,
    mimeType: 'application/pdf',
    buffer: bytes,
  });
  const row = page.locator('div').filter({ hasText: name }).last();
  await expect(row).toBeVisible({ timeout: 60_000 });
  return row;
}

test('J1 #124 staging journey on the pinned release', async ({ page }) => {
  test.setTimeout(20 * 60 * 1000);
  let observedSha = null;
  try {
    assertJourneyRun({
      target: process.env.E2E_TARGET,
      sha: process.env.E2E_EXPECT_SHA,
      mailTo: process.env.E2E_MAIL_TO,
    });
    if (!email || !password) {
      record('1', 'sign in as the staging admin', 'FAIL', 'E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD missing');
    }

    const before = await health(page);
    observedSha = before.release.sourceSha || null;
    if (before.status === 200 && observedSha === PINNED_JOURNEY_SHA && before.release.projectId === 'guardentra-staging') {
      record('16a', 'health before the journey', 'PASS', `revision ${before.release.revision || 'unknown'}`);
    } else {
      record('16a', 'health before the journey', 'FAIL', `status ${before.status} sha ${observedSha || 'missing'}`);
    }

    await signIn(page);
    record('1', 'sign in as the staging admin', 'PASS', 'dashboard');

    await page.goto('/vendors');
    await expect(page.getByRole('heading', { name: 'Vendors' })).toBeVisible();
    const localStore = await page.getByText('Local store', { exact: true }).count();
    const noOrg = await page.getByText(/no organization/i).count();
    if (localStore === 0 && noOrg === 0) {
      record('2', 'server-authoritative tenant', 'PASS', 'vendors list is the hosted org');
    } else {
      record('2', 'server-authoritative tenant', 'FAIL', 'local store or missing organization');
    }

    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13);
    const vendorName = `E2E Journey ${stamp}`;
    await page.getByRole('button', { name: 'Add vendor' }).click();
    const form = page.locator('form').filter({ hasText: 'Add Vendor' });
    await form.locator('input[name="name"]').fill(vendorName);
    await form.locator('input[name="primaryContactName"]').fill('E2E Journey');
    await form.locator('input[name="primaryContactEmail"]').fill(process.env.E2E_MAIL_TO);
    await form.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(form).toBeHidden({ timeout: 30_000 });
    record('3', 'add a controlled test vendor', 'PASS', vendorName);

    await page.goto('/assessments/new');
    await page.getByPlaceholder('Search vendors...').fill(vendorName);
    await page.getByRole('button', { name: new RegExp(vendorName) }).click();
    await expect(page.getByText('Selected vendor')).toBeVisible();
    const createWait = page.waitForResponse(
      (r) => r.url().includes('/api/org/assessment-create') && r.request().method() === 'POST',
      { timeout: 45_000 },
    );
    const notifyWait = page.waitForResponse(
      (r) => r.url().includes('/api/notify/mail') && r.request().method() === 'POST',
      { timeout: 45_000 },
    );
    await page.getByRole('button', { name: 'Preview questionnaire' }).click();
    await page.getByRole('button', { name: 'Continue to Send' }).click();
    const locked = page.getByText(/questions locked on send/);
    await expect(locked).toBeVisible();
    const lockedText = await locked.innerText();
    record('4', 'assessment with stamped packs', 'PASS', lockedText.replace(/\s+/g, ' ').slice(0, 180));

    await page.getByRole('button', { name: 'Send assessment' }).click();
    const created = await createWait;
    const createdBody = await created.json().catch(() => ({}));
    const assessmentId = String(createdBody.assessmentId || '');
    if (created.status() !== 200 || !assessmentId) {
      record('5', 'send the invitation', 'FAIL', `create status ${created.status()}`);
    }
    const notified = await notifyWait;
    const notifiedBody = await notified.json().catch(() => ({}));
    if (notified.status() === 200 && notifiedBody.queued === true) {
      record('5', 'send the invitation', 'PASS', `assessment ${assessmentId} mail ${notifiedBody.id || 'queued'}`);
      record('6', 'QUEUED then provider then inbox', 'BLOCKED', 'queue accepted; provider acceptance is not in the notify response; inbox is owner-observed');
    } else {
      record('5', 'send the invitation', 'FAIL', `notify status ${notified.status()}`);
    }

    await page.goto(`/portal/${assessmentId}`);
    await expect(page.getByText(/Question 1 of/)).toBeVisible({ timeout: 45_000 });
    record('7', 'open the vendor portal', 'PASS', `portal ${assessmentId}`);

    await answerCurrent(page);
    const cleanRow = await upload(page, 'clean-evidence.pdf', cleanPdfBytes());
    await expect(cleanRow).toContainText('Authoritative clean', { timeout: 180_000 });
    record('9', 'clean evidence reaches clean', 'PASS', 'Authoritative clean');
    const eicarRow = await upload(page, 'eicar-evidence.pdf', eicarPdfBytes());
    await expect(eicarRow).toContainText('Quarantined', { timeout: 180_000 });
    record('10', 'EICAR evidence is quarantined', 'PASS', 'Quarantined');

    await page.reload();
    await expect(page.getByText(/Question 1 of/)).toBeVisible({ timeout: 45_000 });
    const panel = page.locator('main').locator('div').filter({ has: page.locator('h2') }).first();
    await expect(panel.getByRole('button', { name: 'Yes', exact: true })).toHaveClass(/border-primary/);
    await expect(page.getByText('clean-evidence.pdf')).toBeVisible();
    record('8', 'answers persist after reload', 'PASS', 'Yes still selected and the clean file is listed');

    for (let i = 0; i < 200; i++) {
      const next = page.getByRole('button', { name: 'Next Question' });
      if (!(await next.isVisible())) break;
      await next.click();
      await answerCurrent(page);
    }
    await page.getByRole('checkbox').nth(0).check();
    await page.getByRole('checkbox').nth(1).check();
    await page.getByPlaceholder('Your name').fill('E2E Journey');
    const submitWait = page.waitForResponse(
      (r) => r.url().includes('/api/portal/submit') && r.request().method() === 'POST',
      { timeout: 45_000 },
    );
    await page.getByRole('button', { name: 'Submit', exact: true }).click();
    const submitted = await submitWait;
    if (submitted.status() === 200) record('11', 'submit the assessment', 'PASS', 'portal submit 200');
    else record('11', 'submit the assessment', 'FAIL', `submit status ${submitted.status()}`);

    await page.goto('/assessments');
    await page.getByPlaceholder('Search assessments...').fill(vendorName);
    await page.getByRole('row', { name: new RegExp(vendorName) }).click();
    await expect(page.getByText('Decision Terminal')).toBeVisible({ timeout: 45_000 });
    await page.getByRole('button', { name: 'Remediate', exact: true }).click();
    await page.getByPlaceholder(/Required: conditions/).fill('Synthetic journey residual risk. No customer data.');
    await page.getByPlaceholder('Accountable owner').fill('E2E Journey');
    await page.locator('input[type="date"]').fill('2026-12-20');
    const decisionWait = page.waitForResponse(
      (r) => r.url().includes('/api/org/assessment-decision') && r.request().method() === 'POST',
      { timeout: 45_000 },
    );
    await page.getByRole('button', { name: 'Record remediation' }).click();
    const decided = await decisionWait;
    if (decided.status() === 200) record('12', 'bounded remediation decision', 'PASS', 'decision 200');
    else record('12', 'bounded remediation decision', 'FAIL', `decision status ${decided.status()}`);

    const download = page.waitForEvent('download', { timeout: 30_000 });
    await page.getByRole('button', { name: /Download decision PDF|Download draft summary/ }).click();
    const file = await download;
    record('13', 'decision packet export', 'PASS', `download ${file.suggestedFilename() || 'packet'}`);

    await page.goto('/settings');
    const card = page.locator('div').filter({ has: page.getByRole('button', { name: 'Verify chain' }) }).last();
    const verifyWait = page.waitForResponse((r) => r.url().includes('/api/audit/verify'), { timeout: 45_000 });
    await card.getByRole('button', { name: 'Verify chain' }).click();
    const verified = await verifyWait;
    const verifyBody = await verified.json().catch(() => ({}));
    if (verified.status() === 200 && verifyBody.ok === true && Number(verifyBody.checked || 0) > 0) {
      record('14', 'audit chain verifies', 'PASS', `checked ${verifyBody.checked}`);
    } else {
      record('14', 'audit chain verifies', 'FAIL', `verify status ${verified.status()}`);
    }

    await page.getByTitle('Log out').click();
    await signIn(page);
    await page.goto('/assessments');
    await page.getByPlaceholder('Search assessments...').fill(vendorName);
    await expect(page.getByRole('row', { name: new RegExp(vendorName) })).toBeVisible({ timeout: 30_000 });
    record('15', 're-login keeps the assessment', 'PASS', vendorName);

    const after = await health(page);
    if (after.status === 200 && after.release?.sourceSha === PINNED_JOURNEY_SHA) {
      record('16', 'health after the journey', 'PASS', `revision ${after.release.revision || 'unknown'}`);
    } else {
      record('16', 'health after the journey', 'FAIL', `status ${after.status}`);
    }
  } finally {
    writeEvidence(observedSha);
  }

  const open = steps.filter((s) => s.status !== 'PASS');
  if (open.length) {
    throw new Error(open.map((s) => `${s.id} ${s.status}`).join(', '));
  }
});
