/**
 * Proof on staging for features that are switched on per environment: answer
 * reuse (#370), partner workspaces (#354), outside checks (#472), vendor standard (#436 B11).
 * Manual dispatch only.
 *
 * E2E_SWITCH_ON = answer-reuse: one synthetic vendor and three questionnaire invites to E2E_MAIL_TO.
 * E2E_SWITCH_ON = partner: one new made-up partner company, whose password exists only in this
 * run. E2E_PARTNER_READS says whether the staging setting system/partner_access is on ("open",
 * which also sends two questionnaire invites and opens one stored test file) or absent ("closed").
 * E2E_SWITCH_ON = outside-checks: one synthetic vendor whose website is set to a few public sites
 * in turn (lib/outsideChecksRound.mjs). No email is sent.
 * E2E_SWITCH_ON = vendor-standard: one synthetic vendor and one questionnaire invite; the workspace's
 * standard is replaced for the run and put back (lib/vendorStandardRound.mjs). No model call:
 * the automatic AI summary of an opened review is answered by the test.
 *
 * Public output is limited to fixed step names. Nothing is uploaded.
 */
import { randomBytes } from 'node:crypto';
import { test, expect } from '../../lib/fixtures.mjs';
import { assertJourneyRun } from '../../lib/journeyGuard.mjs';
import { archiveJourneyVendors, tidyJourneyVendors } from '../../lib/journeyVendorCleanup.mjs';
import { outsideChecksRound } from '../../lib/outsideChecksRound.mjs';
import {
  STORED_FILE_VENDOR, addVendor, answerReuseRound, closeQuestionnaires, openStoredFile, partnerRound, runVendorNames, signUpCompany,
} from '../../lib/switchOnRounds.mjs';
import { restoreStandard, vendorStandardRound } from '../../lib/vendorStandardRound.mjs';

const mode = process.env.E2E_SWITCH_ON;
const reads = process.env.E2E_PARTNER_READS || 'closed';
const stamp = `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`;

async function signInAdmin(page) {
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(process.env.E2E_ADMIN_EMAIL || '');
  await page.getByPlaceholder('Password').fill(process.env.E2E_ADMIN_PASSWORD || '');
  const [answer] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('accounts:signInWithPassword') && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Sign In', exact: true }).click(),
  ]);
  await page.waitForURL(/\/dashboard/, { timeout: 90_000 });
  return `Bearer ${(await answer.json()).idToken}`;
}

test(`switch-on proof on the commit staging serves: ${mode}`, async ({ browser, target }) => {
  const { expectedSha, mailTo } = assertJourneyRun({
    target: process.env.E2E_TARGET,
    sha: process.env.E2E_EXPECT_SHA,
    workflowSha: process.env.GITHUB_SHA,
    ref: process.env.GITHUB_REF,
    mailTo: process.env.E2E_MAIL_TO,
  });
  if (!['answer-reuse', 'partner', 'outside-checks', 'vendor-standard'].includes(mode)) throw new Error('E2E_SWITCH_ON must be answer-reuse, partner, outside-checks or vendor-standard.');
  if (reads !== 'closed' && reads !== 'open') throw new Error('partner_reads must be closed or open.');

  const contexts = [];
  const freshPage = async () => {
    const context = await browser.newContext({ baseURL: target.baseURL });
    contexts.push(context);
    await context.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
    return context.newPage();
  };
  let current = '';
  const step = async (name, run) => {
    current = name;
    const result = await run();
    console.log(`SWITCH_ON ${name} PASS`);
    return result;
  };

  const ownVendors = [];
  const sent = [];
  let admin;
  let authorization = '';
  let askedPartner = '';
  let standardBefore = null;
  let failed = '';
  try {
    admin = await freshPage();
    await step('staging serves the pinned commit', async () => {
      const health = await (await admin.request.get('/api/health')).json();
      expect(health.release?.sourceSha).toBe(expectedSha);
      expect(health.release?.projectId).toBe('guardentra-staging');
    });
    authorization = await step('administrator signs in', () => signInAdmin(admin));
    // Leftovers of earlier runs can fill the test workspace's vendor limit.
    await tidyJourneyVendors(admin, target.baseURL, 'leftovers', { max: 12, budgetMs: 120_000 });

    const { own: vendorName, added: addedVendor } = runVendorNames(stamp);
    ownVendors.push(vendorName);
    if (mode === 'answer-reuse') {
      await answerReuseRound({ step, reviewer: admin, newVendorPage: freshPage, vendorName, contact: mailTo, onSent: (item) => sent.push(item) });
      await step('test questionnaires closed and vendor archived', async () => {
        expect(await closeQuestionnaires(admin.request, sent, freshPage)).toBe(0);
        const { archived } = await archiveJourneyVendors(admin, target.baseURL, { exactName: vendorName, max: 1 });
        expect(archived).toBe(1);
      });
      ownVendors.length = 0;
    } else if (mode === 'outside-checks') {
      const vendorId = await step('made-up vendor added', async () => {
        const created = admin.waitForResponse((r) => new URL(r.url()).pathname === '/api/org/vendor-create' && r.request().method() === 'POST');
        created.catch(() => {});
        await addVendor(admin, vendorName, mailTo);
        return (await (await created).json()).vendorId;
      });
      expect(vendorId).toBeTruthy();
      await outsideChecksRound({ step, page: admin, authorization, vendorId, vendorName });
      await step('made-up vendor archived', async () => {
        const { archived } = await archiveJourneyVendors(admin, target.baseURL, { exactName: vendorName, max: 1 });
        expect(archived).toBe(1);
      });
      ownVendors.length = 0;
    } else if (mode === 'vendor-standard') {
      await vendorStandardRound({
        step, reviewer: admin, authorization, newVendorPage: freshPage, vendorName, contact: mailTo, stamp,
        onBefore: (requirements) => { standardBefore = requirements; }, onSent: (item) => sent.push(item),
      });
      await step('earlier standard put back and vendor archived', async () => {
        expect(await restoreStandard(admin.request, authorization, standardBefore, (ms) => admin.waitForTimeout(ms))).toBe('restored');
        standardBefore = null;
        const { archived } = await archiveJourneyVendors(admin, target.baseURL, { exactName: vendorName, max: 1 });
        expect(archived).toBe(1);
      });
      ownVendors.length = 0;
    } else {
      const partner = await freshPage();
      const partnerCompany = `E2E Partner ${stamp}`;
      const partnerPerson = 'E2E Partner Person';
      // Before a company is made: without this file the run could not finish.
      if (reads === 'open') await step('stored test file is still there', () => openStoredFile(admin, STORED_FILE_VENDOR));
      await step('client vendor added', () => addVendor(admin, vendorName, mailTo));
      await step('made-up partner company signs up', () =>
        signUpCompany(partner, {
          name: partnerPerson,
          company: partnerCompany,
          // Our own mailbox, one address per run.
          email: mailTo.replace(/(\+[^@]*)?@/, `+e2e-partner-${stamp}@`),
          password: `E2e-${randomBytes(18).toString('base64url')}`,
        }));
      if (reads === 'open') ownVendors.push(addedVendor);
      await partnerRound({
        step, client: admin, partner, partnerCompany, partnerPerson, clientVendor: vendorName, addedVendor, reads,
        contact: mailTo, storedFileVendor: STORED_FILE_VENDOR,
        onAsked: (code) => { askedPartner = code; }, newVendorPage: freshPage, onSent: (item) => sent.push(item),
      });
      askedPartner = '';
    }
  } catch (err) {
    // The raw error can carry a vendor's private link or a typed value, so only its kind is printed.
    failed = `${current} (${/timeout/i.test(`${err?.name} ${err?.message}`) ? 'a wait timed out' : 'a check failed'})`;
  } finally {
    if (askedPartner) {
      // Whatever failed, no partner keeps access to the test workspace.
      let ended = 0;
      for (let attempt = 1; attempt <= 4 && ended !== 200 && ended !== 404; attempt += 1) {
        // 429: both companies share the 30 requests a minute of one address.
        if (attempt > 1) await admin.waitForTimeout(ended === 429 ? 61_000 : 5_000);
        ended = await admin.request
          .post('/api/partner/links/remove', { data: { partnerOrgId: askedPartner }, headers: { Authorization: authorization } })
          .then((r) => r.status(), () => 0);
      }
      console.log(ended === 200 ? 'CLEANUP partner removed' : ended === 404 ? 'CLEANUP no partner to remove' : `CLEANUP partner NOT removed (${ended}): remove it in Settings`);
    }
    if (standardBefore) {
      const outcome = await restoreStandard(admin.request, authorization, standardBefore, (ms) => admin.waitForTimeout(ms)).catch(() => 'failed');
      console.log(outcome === 'restored' ? 'CLEANUP earlier standard put back' : `CLEANUP earlier standard NOT put back (${outcome}): check it in Settings`);
    }
    if (admin) {
      const open = await closeQuestionnaires(admin.request, sent, freshPage).catch(() => sent.length);
      if (open) console.log(`CLEANUP questionnaires still open: ${open}`);
      // A failed step can leave a dialog open over the list the clean-up works on.
      if (ownVendors.length) await admin.goto('/vendors').catch(() => {});
      for (const exactName of ownVendors) {
        await tidyJourneyVendors(admin, target.baseURL, 'own vendor', { exactName, max: 1, budgetMs: 60_000 });
      }
    }
    for (const context of contexts) await context.close().catch(() => {});
  }
  if (failed) throw new Error(`Switch-on proof stopped at: ${failed}`);
});
