/**
 * #74 staging audit-spine acceptance. Manual run only (workflow_dispatch suite=audit).
 * Signs in as the synthetic staging admin, opens Settings > Audit spine, presses
 * "Verify chain" and "Export JSON", and checks both API answers.
 *
 * Writes on staging: one "audit.chain_verified" event (emitted by the app itself).
 * Logs only counts, sequence numbers and event types, never payloads or user data.
 */
import { readFileSync } from 'node:fs';
import { test, expect } from '../../lib/fixtures.mjs';

const email = process.env.E2E_ADMIN_EMAIL;
const password = process.env.E2E_ADMIN_PASSWORD;

if (process.env.E2E_TARGET !== 'staging') {
  throw new Error('Audit acceptance is staging-only.');
}
test.skip(!email || !password, 'E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD not configured');

test('A1 Audit chain verifies and the trail exports', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 90_000 });

  await page.goto('/settings');
  const card = page.locator('div').filter({ has: page.getByText('Audit spine', { exact: true }) }).filter({ has: page.getByRole('button', { name: 'Verify chain' }) }).last();
  const verifyBtn = card.getByRole('button', { name: 'Verify chain' });
  await expect(verifyBtn).toBeEnabled({ timeout: 30_000 });

  const verifyRes = page.waitForResponse((r) => r.url().includes('/api/audit/verify'), { timeout: 45_000 });
  await verifyBtn.click();
  const vr = await verifyRes;
  const v = await vr.json().catch(() => ({}));
  console.log(`AUDIT_VERIFY status=${vr.status()} ok=${v.ok} checked=${v.checked ?? ''} firstBreakSeq=${v.firstBreakSeq ?? ''} retentionYears=${v.retentionYears ?? ''}`);
  expect(vr.status(), 'verify must not be 503 (spine disabled)').not.toBe(503);
  expect(vr.status()).toBe(200);
  expect(v.ok).toBe(true);
  expect(Number(v.checked || 0)).toBeGreaterThan(0);

  // The app fetches the export and saves it as a file download; read that file.
  const exportRes = page.waitForResponse((r) => r.url().includes('/api/audit/export'), { timeout: 45_000 });
  const download = page.waitForEvent('download', { timeout: 45_000 });
  await card.getByRole('button', { name: 'Export JSON' }).click();
  const er = await exportRes;
  const file = await (await download).path();
  let body = {};
  try {
    body = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    console.log(`AUDIT_EXPORT parse_error=${String(err?.message || err).slice(0, 120)}`);
  }
  const events = Array.isArray(body.events) ? body.events : [];
  const types = {};
  for (const e of events) {
    const t = String(e.event_type || e.eventType || 'unknown');
    types[t] = (types[t] || 0) + 1;
  }
  const seqs = events.map((e) => Number(e.seq ?? e.sequence ?? NaN)).filter((n) => Number.isFinite(n));
  console.log(`AUDIT_EXPORT status=${er.status()} count=${body.count ?? events.length} seq=${seqs.length ? Math.min(...seqs) + '..' + Math.max(...seqs) : 'n/a'}`);
  console.log(`AUDIT_EXPORT types=${JSON.stringify(types)}`);
  expect(er.status()).toBe(200);
  expect(Number(body.count ?? events.length)).toBeGreaterThan(0);
});
