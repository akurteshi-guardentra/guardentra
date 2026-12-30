/**
 * #124 staging journey, manual dispatch only.
 * One synthetic vendor, one assessment invite to E2E_MAIL_TO (@guardentra.com).
 * Writes on staging. Does not deploy, does not touch production, and does not delete
 * existing rows. No-upload launch: no file is uploaded; the portal must show the uploads-off notice.
 * Hosted mail and audit confirmations require private readback.
 * Public output is limited to fixed labels, states and commit SHAs.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { test, expect } from '../../lib/fixtures.mjs';
import { expectFinalDecisionPacket } from '../../lib/decisionPacket.mjs';
import { assertJourneyRun, journeyHoldMinutes, journeyUploadsRehearsal } from '../../lib/journeyGuard.mjs';
import { makeJourneyEvidence, journeyStepName } from '../../lib/journeyEvidence.mjs';
import {
  BLOCKED_LABEL, PASSED_LABEL, TEST_VIRUS_FILE, WRITTEN_ANSWERS_BASIS, cleanFile, cleanFileName, portalFileRow, testVirusFile, uploadAndExpect,
} from '../../lib/journeyUploads.mjs';
import { tidyJourneyVendors } from '../../lib/journeyVendorCleanup.mjs';
import { classifyAiReviewResponse } from '../../lib/aiReviewProbe.mjs';
import { describeRefusal } from '../../lib/refusalDetail.mjs';

const email = process.env.E2E_ADMIN_EMAIL;
const password = process.env.E2E_ADMIN_PASSWORD;
const decisionNotes = 'Synthetic journey residual risk. No customer data.';
const decisionOwner = 'E2E Journey';
const questionCounter = /Question [1-9]\d* of [1-9]\d*/;
// One question of the "Quantum readiness" add-on topic (#442), as the wizard preview and the portal print it.
const TOPIC_QUESTION = 'Can you change the cryptographic algorithms in your products without a redesign (crypto-agility)?';

function record(steps, id, status, uploads = false) {
  steps.push({ id, status });
  console.log(`STEP ${id} ${status} ${journeyStepName(id, uploads)}`);
  if (status === 'FAIL') throw new Error('Journey assertion failed.');
}

function writeEvidence(evidence) {
  mkdirSync('test-results', { recursive: true });
  writeFileSync('test-results/journey-evidence.json', JSON.stringify(evidence, null, 2));
}

async function startQuestionnaire(page) {
  const intro = page.getByRole('button', { name: 'Start Questionnaire', exact: true });
  const question = page.getByText(questionCounter);
  await expect(intro.or(question).first()).toBeVisible({ timeout: 45_000 });
  if (await intro.isVisible()) await intro.click();
  await expect(question).toBeVisible();
}

function questionPanel(page) {
  return page.getByRole('main').locator('h2').locator('..');
}

async function openReview(page, vendorName) {
  await page.goto('/assessments');
  await page.getByPlaceholder('Search assessments...').fill(vendorName);
  await page.getByRole('row').filter({ hasText: vendorName }).click();
}

async function expectRecordedDecision(page, dueDate, outcome = 'conditional') {
  await expect(page.getByRole('heading', { name: 'Decision recorded', exact: true })).toBeVisible();
  const review = page.getByRole('heading', { name: 'Decision recorded', exact: true }).locator('..');
  await expect(review.getByText(outcome === 'approved' ? 'Approved' : 'Conditionally approved', { exact: true })).toBeVisible();
  await expect(review.getByText(decisionNotes, { exact: true })).toBeVisible();
  await expect(review.getByText('Medium', { exact: true })).toBeVisible();
  // Only a conditional decision carries a remediation owner and due date.
  if (outcome !== 'conditional') return;
  await expect(review.getByText(decisionOwner, { exact: true })).toBeVisible();
  await expect(review.getByText(dueDate, { exact: true })).toBeVisible();
}

function waitForPost(page, baseURL, path, timeout = 45_000) {
  const expected = new URL(path, baseURL).href;
  return page.waitForResponse(
    (response) => response.url() === expected && response.request().method() === 'POST',
    { timeout },
  );
}

// AI evidence review (#335): press the button once on the submitted assessment and print one
// redacted line (fixed label and counts). It is a note, not one of the numbered journey steps: the
// model being busy or switched off must not decide the release journey, so nothing here throws.
// The server gives the model 60 seconds for written answers. With uploads on (#437) the review
// also reads the uploaded files, which may take a few minutes.
async function probeAiReview(page, baseURL, timeout = 75_000) {
  try {
    const button = page.getByTestId('ai-evidence-review').getByRole('button', { name: /^(Review answers with AI|Run again)$/ });
    await button.waitFor({ timeout: 20_000 });
    const [response] = await Promise.all([
      waitForPost(page, baseURL, '/api/ai/assessment-review', timeout),
      button.click({ timeout: 15_000 }),
    ]);
    const body = await response.json().catch(() => null);
    console.log(classifyAiReviewResponse(response.status(), body).line);
  } catch {
    console.log('AI_REVIEW NOT_RUN');
  }
}

// Uploads rehearsal only (#437): a workspace reads files in AI reviews only after an
// administrator turned that on in Settings. The journey first sets its workspace to off and
// runs one review (the AI_REVIEW line must then show no file read), then turns it on and
// leaves it on. Like the AI probe this never decides the journey: the line says what
// happened, and the AI_REVIEW lines show whether files were read. Returns whether the
// workspace is now in the wanted state.
async function setAiFileReading(page, baseURL, want) {
  const word = want ? 'on' : 'off';
  try {
    await page.goto('/settings');
    const state = page.getByTestId('ai-file-reading-state');
    await state.waitFor({ timeout: 30_000 });
    if (/^On\./.test((await state.innerText()).trim()) === want) {
      console.log(`AI_FILE_READING already_${word}`);
      return true;
    }
    const [saved] = await Promise.all([
      waitForPost(page, baseURL, '/api/org/settings', 30_000),
      page.getByRole('button', { name: `Turn ${word} file reading`, exact: true }).click({ timeout: 15_000 }),
    ]);
    console.log(`AI_FILE_READING ${saved.status() === 200 ? `turned_${word}` : `refused status=${Number(saved.status()) || 0}`}`);
    return saved.status() === 200;
  } catch {
    console.log('AI_FILE_READING not_available');
    return false;
  }
}

// Redacted step 3 diagnostics (public CI log): numbers, plan names from a fixed list and
// fixed UI notices only. Never a vendor name, address, token or free server text.
const PLAN_NAMES = 'Free|Starter|Professional|Business|Enterprise|Growth|Gov';
async function describeStep3(page, step3, answer) {
  const parts = [`createRequests=${step3.requests}`];
  if (answer) {
    parts.push(`status=${Number(answer.status) || 0}`);
    const code = /^[a-z_]{1,40}$/.exec(String(answer.body?.code || ''))?.[0];
    if (code) parts.push(`code=${code}`);
    const limit = new RegExp(`^Vendor limit reached \\((\\d{1,6}) on (${PLAN_NAMES})[,)]`).exec(String(answer.body?.error || ''));
    if (limit) parts.push(`refusal="Vendor limit reached (${limit[1]} on ${limit[2]})"`);
  }
  try {
    const body = await page.locator('body').innerText({ timeout: 5_000 });
    const meter = new RegExp(`(${PLAN_NAMES}) · (\\d{1,6}) / (\\d{1,6}) vendors on your plan`).exec(body);
    parts.push(meter ? `planMeter="${meter[1]} ${meter[2]}/${meter[3]}"` : 'planMeter=missing');
    const shown = new RegExp(`Vendor limit reached \\((\\d{1,6}) on (${PLAN_NAMES})[,)]`).exec(body);
    if (shown) parts.push(`limitNotice="${shown[1]} on ${shown[2]}"`);
    parts.push(`saveFailedNotice=${body.includes('Unable to save this vendor to the cloud')}`);
    parts.push(`loadFailedNotice=${body.includes('Unable to load vendors from the cloud')}`);
    parts.push(`saving=${body.includes('Saving…')}`);
    parts.push(`formOpen=${await page.locator('form').filter({ hasText: 'Add Vendor' }).isVisible().catch(() => false)}`);
    parts.push(`clicked=${step3.clicked === true}`);
    // The boot-recovery notice (public/boot-recovery.js) is fixed at the bottom of the page
    // and can sit on top of the dialog; say whether it is there and what failed to load.
    parts.push(`recoveryNotice=${(await page.locator('#guardentra-boot-recovery').count()) > 0}`);
    if (step3.signals) {
      const sig = step3.signals;
      parts.push(`assetFailures=${JSON.stringify((sig.assetFailures || []).slice(0, 8))} consoleKinds=${JSON.stringify((sig.consoleKinds || []).slice(0, 8))} otherError=${JSON.stringify(sig.otherError || null)} pageErrors=${JSON.stringify((sig.pageErrors || []).slice(0, 5))} failedRequests=${sig.failedRequests || 0} navigations=${sig.navigations || 0}`);
    }
    // Why a click on Create would not submit: an invalid field (fixed field names only), a
    // message in the form (fixed app messages only), or another element on top of the button.
    const formState = await page.evaluate(() => {
      const form = Array.from(document.querySelectorAll('form')).find((f) => /Add Vendor/.test(f.textContent || ''));
      if (!form) return null;
      const fields = ['name', 'category', 'criticality', 'primaryContactName', 'primaryContactEmail'];
      const invalid = fields.filter((n) => {
        const el = form.elements.namedItem(n);
        return el && typeof el.checkValidity === 'function' && !el.checkValidity();
      });
      const alert = form.querySelector('[role="alert"]');
      const button = Array.from(form.querySelectorAll('button')).find((b) => b.type === 'submit');
      let cover = 'no-button';
      if (button) {
        const r = button.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        if (!top) cover = 'offscreen';
        else if (top === button || button.contains(top)) cover = 'none';
        else cover = `${top.tagName.toLowerCase()}${top.getAttribute('role') ? `[${top.getAttribute('role')}]` : ''}${form.contains(top) ? ':in-form' : ''}`;
      }
      return {
        invalid,
        alert: alert ? (alert.textContent || '').trim() : '',
        disabled: button ? button.disabled : null,
        cover,
        viewport: `${window.innerWidth}x${window.innerHeight}`,
        buttonBottom: button ? Math.round(button.getBoundingClientRect().bottom) : null,
      };
    }).catch(() => null);
    if (formState) {
      const knownAlert = /^(Vendor name is required\.|Vendor name must be at least 2 characters\.|Category is required\.|Criticality is required\.|Primary contact email is invalid\.|Failed to create vendor\.|Could not create vendor\.|Unable to save this vendor to the cloud\. It was not saved\. Check your connection and try again\.|No organization on your profile — cannot save vendors\.)$/;
      const alertLabel = !formState.alert ? 'none' : knownAlert.test(formState.alert) ? JSON.stringify(formState.alert) : `<other:${formState.alert.length}>`;
      const cover = /^[a-z0-9]{1,12}(\[[a-z]{1,20}\])?(:in-form)?$|^(none|offscreen|no-button)$/.test(formState.cover) ? formState.cover : '<other>';
      parts.push(`invalid=${JSON.stringify(formState.invalid)} formAlert=${alertLabel} submitDisabled=${formState.disabled} cover=${cover} viewport=${/^\d{1,5}x\d{1,5}$/.test(formState.viewport) ? formState.viewport : '?'} buttonBottom=${Number(formState.buttonBottom) || 0}`);
    }
  } catch {
    parts.push('page=unreadable');
  }
  return parts.join(' ');
}

// Structure of whatever is on top of the Add Vendor submit button, or '' when nothing is.
// Public CI log: tag names, roles, ids of a fixed shape, CSS position/z-index and pixel
// boxes only. Never text content or class names.
async function describeCover(page) {
  const facts = await page.evaluate(() => {
    const form = Array.from(document.querySelectorAll('form')).find((f) => /Add Vendor/.test(f.textContent || ''));
    const button = form ? Array.from(form.querySelectorAll('button')).find((b) => b.type === 'submit') : null;
    if (!button) return null;
    const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round).join(','); };
    const r = button.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    // No element at that point means the button centre is outside the viewport: not a cover.
    if (!top || top === button || button.contains(top)) return null;
    const dialog = form.closest('[role="dialog"]');
    const overlay = dialog ? dialog.parentElement : null;
    const label = (el) => {
      const cs = getComputedStyle(el);
      // Ids from a fixed list only (an id could be built from data); any other id prints as #?.
      const id = !el.id ? '' : /^(root|guardentra-boot-recovery|add-vendor-(title|name|category|criticality|contact|email))$/.test(el.id) ? `#${el.id}` : '#?';
      const role = /^[a-z]{1,20}$/.test(el.getAttribute('role') || '') ? `[${el.getAttribute('role')}]` : '';
      return `${el.tagName.toLowerCase()}${id}${role}(${cs.position},z=${cs.zIndex}${el.inert ? ',inert' : ''}${cs.pointerEvents === 'none' ? ',pe-none' : ''})`;
    };
    const chain = (el) => { const out = []; for (let a = el; a && a !== document.documentElement && out.length < 12; a = a.parentElement) out.push(label(a)); return out.join('<'); };
    return {
      top: top ? chain(top) : 'none',
      topBox: top ? box(top) : '',
      topTextLength: top ? (top.textContent || '').length : 0,
      inOverlay: !!(top && overlay && overlay.contains(top)),
      inDialog: !!(top && dialog && dialog.contains(top)),
      inTable: !!(top && top.closest('table')),
      inMain: !!(top && top.closest('main')),
      button: chain(button),
      buttonBox: box(button),
      overlayBox: overlay ? box(overlay) : '',
      dialogBox: dialog ? box(dialog) : '',
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      scrollY: Math.round(window.scrollY),
      dialogs: document.querySelectorAll('[role="dialog"]').length,
    };
  }).catch(() => null);
  if (!facts) return '';
  const safe = (v) => (/^[a-z0-9#?\[\](),=<\-. x]{0,900}$/i.test(String(v)) ? String(v) : '<other>');
  return Object.entries(facts).map(([k, v]) => `${k}=${typeof v === 'boolean' || typeof v === 'number' ? v : safe(v)}`).join(' ');
}

// A fresh browser gets the first-visit User Guide 2 seconds after the first signed-in page
// loads (src/components/Layout.tsx). It opens on top of whatever the journey is doing at that
// moment; on 20 Dec 2026 it covered the Add Vendor form and step 3 timed out. The guide is
// not part of the #124 walkthrough, so mark it as seen before the app starts.
function markUserGuideSeen() {
  try {
    localStorage.setItem('guardentra_guide_seen', 'true');
  } catch {
    /* storage unavailable: the guide may appear; step 3 still recovers by reloading */
  }
}

async function signIn(page) {
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(email);
  await page.getByPlaceholder('Password').fill(password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 90_000 });
}

// Redacted step 2 diagnostics: path only (no host or query), the first page headings
// (fixed UI labels only), and the Total Vendors cell state.
async function describeStep2(page, totalVendors) {
  const parts = [];
  try {
    parts.push(`path=${new URL(page.url()).pathname}`);
  } catch {
    parts.push('path=unknown');
  }
  try {
    const headings = await page.locator('h1, h2').allInnerTexts();
    // Fixed UI labels only; anything else (for example a greeting with a name) prints as <other>.
    const known = /^(Vendors|Guardentra|Dashboard|Assessments|Sign in|This view failed to load|This page failed to load|GuardEntra failed to load|Guardentra failed to load)$/;
    parts.push(`headings=${JSON.stringify(headings.slice(0, 5).map((h) => (known.test(h.trim()) ? h.trim() : '<other>')))}`);
  } catch {
    parts.push('headings=unreadable');
  }
  try {
    const body = await page.locator('body').innerText();
    parts.push(`bodyChars=${body.length}`);
    parts.push(`spinners=${await page.locator('.animate-spin, [role="progressbar"]').count()}`);
    parts.push(`loadingText=${/loading/i.test(body)}`);
    parts.push(`rootChildren=${await page.locator('#root > *').count()}`);
  } catch {
    parts.push('body=unreadable');
  }
  try {
    const n = await totalVendors.count();
    parts.push(`totalVendors=${n ? JSON.stringify((await totalVendors.first().innerText()).slice(0, 12)) : 'missing'}`);
  } catch {
    parts.push('totalVendors=unreadable');
  }
  return parts.join(' ');
}

async function health(page) {
  const res = await page.request.get('/api/health');
  const body = await res.json().catch(() => ({}));
  return { status: res.status(), release: body.release || {} };
}

async function answerCurrent(page) {
  const panel = questionPanel(page);
  const yes = panel.getByRole('button', { name: 'Yes', exact: true });
  if (await yes.count()) {
    await yes.first().click();
    return;
  }
  const choice = panel.locator('.grid button').first();
  await expect(choice).toBeVisible();
  await choice.click();
}

test('J1 #124 staging journey on the commit staging serves', async ({ page, browser, target }) => {
  test.setTimeout(20 * 60 * 1000);
  const steps = [];
  let uploadsRehearsal = false;
  const mark = (id, status) => record(steps, id, status, uploadsRehearsal);
  let phase = '16a';
  let observedSha = null;
  let expectedSha = null;
  let holdMinutes = 0;
  let vendorContext;
  let reloginContext;
  let aborted = false;
  let createdVendorName = '';
  let reloginPage;
  try {
    ({ expectedSha } = assertJourneyRun({
      target: process.env.E2E_TARGET,
      sha: process.env.E2E_EXPECT_SHA,
      workflowSha: process.env.GITHUB_SHA,
      ref: process.env.GITHUB_REF,
      mailTo: process.env.E2E_MAIL_TO,
    }));
    holdMinutes = journeyHoldMinutes(process.env.E2E_JOURNEY_HOLD_MINUTES);
    uploadsRehearsal = journeyUploadsRehearsal(process.env.E2E_JOURNEY_UPLOADS);
    // One scan per question: allow for a slow scanner.
    if (uploadsRehearsal) test.setTimeout(40 * 60 * 1000);
    if (!email || !password) {
      mark('1', 'FAIL');
    }

    const before = await health(page);
    observedSha = before.release.sourceSha || null;
    if (before.status === 200 && observedSha === expectedSha && before.release.projectId === 'guardentra-staging') {
      mark('16a', 'PASS');
    } else {
      mark('16a', 'FAIL');
    }

    phase = '1';
    await page.addInitScript(markUserGuideSeen);
    await signIn(page);
    mark('1', 'PASS');

    phase = '2';
    const step2Signals = { pageErrors: [], consoleErrors: 0, failedRequests: 0 };
    page.on('pageerror', (e) => {
      // Error class and a Firebase-style code only; never the message text.
      const code = /\(([a-z-]+\/[a-z-]+)\)/.exec(String(e?.message || ''))?.[1];
      const name = /^[A-Za-z]{1,40}$/.test(String(e?.name || '')) ? e.name : 'Error';
      step2Signals.pageErrors.push(code ? `${name}:${code}` : name);
    });
    // Redacted classes only: which kind of load failure, and which hashed /assets file.
    // kindOf mirrors the classifier in src/lib/chunkReload.ts; keep them in step.
    step2Signals.consoleKinds = [];
    step2Signals.assetFailures = [];
    const kindOf = (text) => {
      const t = String(text || '');
      if (/does not provide an export named|ambiguous indirect export|Importing binding name|import not found/i.test(t)) return 'export-mismatch';
      if (/MIME type/i.test(t)) return 'mime';
      if (/dynamically imported module|Importing a module script failed/i.test(t)) return 'dynamic-import';
      if (/Unexpected end of (?:input|script)|Unexpected EOF|got end of script|Invalid or unexpected token|unterminated (?:string|template|regular expression) literal/i.test(t) && !/JSON/i.test(t)) return 'cut-off-script';
      if (/Unexpected token/i.test(t) && !/JSON/i.test(t)) return 'unexpected-token';
      if (/Failed to load resource/i.test(t)) return 'resource';
      if (/JSON/i.test(t)) return 'json';
      return 'other';
    };
    const assetPath = (url) => {
      try {
        const u = new URL(url);
        if (u.origin !== new URL(page.url() === 'about:blank' ? url : page.url()).origin) return null;
        const p = u.pathname;
        return /^\/assets\/[\w.-]+$/.test(p) || p === '/boot-recovery.js' ? p : null;
      } catch {
        return null;
      }
    };
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      step2Signals.consoleErrors += 1;
      const kind = kindOf(m.text());
      step2Signals.consoleKinds.push(kind);
      if (kind === 'other' && !step2Signals.otherError) {
        // Allow-listed fields only, never free text (CI logs are public): a leading
        // label, the JS error class, a Firebase-style code and a fixed known phrase.
        const first = String(m.text()).split('\n')[0].slice(0, 500);
        const rawLabel = /^[A-Za-z][A-Za-z ]{0,38}[A-Za-z](?=\s*:)/.exec(first)?.[0] || '';
        // Exact allow-list of the app's own code labels; anything else is 'unlabelled'.
        const label = /^(?:Firestore Error|AuthContext|orgBootstrap|Error setting up profile listener|useOrgVendors (?:listen|setup) failed(?: FirebaseError)?|useOrgAssessments (?:reviewer )?(?:listen|setup) failed(?: FirebaseError)?|Uncaught(?: Error)?|Error|Warning|FirebaseError)$/.test(rawLabel) ? rawLabel : 'unlabelled';
        const errClass = /\b(TypeError|SyntaxError|ReferenceError|RangeError|ChunkLoadError|AbortError|NetworkError)\b/.exec(first)?.[1] || '';
        const code = /\(((?:auth|functions|storage|firestore)\/[a-z]{1,20}(?:-[a-z]{1,20}){0,5})\)/.exec(first)?.[1] || '';
        const known = /Cannot read properties of (?:undefined|null)|is not a function|is not defined|Failed to fetch|Load failed|NetworkError when attempting to fetch resource|Missing or insufficient permissions|The query requires an index|client is offline|Could not reach Cloud Firestore backend|Minified React error #\d{1,4}/.exec(first)?.[0] || '';
        step2Signals.otherError = [label, errClass, code, known].filter(Boolean).join(' | ');
      }
    });
    page.on('requestfailed', (r) => {
      step2Signals.failedRequests += 1;
      const a = assetPath(r.url());
      // Chromium network error code only (e.g. net::ERR_ABORTED), never a message.
      const code = /^net::ERR_[A-Z0-9_]{1,40}$/.exec(String(r.failure()?.errorText || ''))?.[0] || 'failed';
      if (a) step2Signals.assetFailures.push(`${a}:${code}`);
    });
    page.on('response', (r) => {
      const a = assetPath(r.url());
      if (a && r.status() >= 400) step2Signals.assetFailures.push(`${a}:${r.status()}`);
    });
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) step2Signals.navigations = (step2Signals.navigations || 0) + 1;
    });
    const claimBefore = await page.evaluate(() => { try { return sessionStorage.getItem('guardentra_chunk_reload_at'); } catch { return null; } }).catch(() => null);
    await page.goto('/vendors');
    // Settled: the vendor load finished (Total Vendors shows a number, not the loading dash).
    // A load that failed closed also settles, with 0, and is caught by the text checks below.
    const totalVendors = page.getByText('Total Vendors', { exact: true }).locator('xpath=following-sibling::p[1]');
    try {
      await expect(page.getByRole('heading', { name: 'Vendors', exact: true })).toBeVisible({ timeout: 45_000 });
      await expect(totalVendors).toHaveText(/^\d+$/, { timeout: 30_000 });
    } catch (err) {
      try {
        const build = async () => {
          const claimAfter = await page.evaluate(() => { try { return sessionStorage.getItem('guardentra_chunk_reload_at'); } catch { return null; } }).catch(() => 'unreadable');
          // navigations counts the goto itself: 1 is normal, 2 means one reload.
          return `${await describeStep2(page, totalVendors)} pageErrors=${JSON.stringify(step2Signals.pageErrors.slice(0, 5))} consoleErrors=${step2Signals.consoleErrors} consoleKinds=${JSON.stringify(step2Signals.consoleKinds.slice(0, 8))} otherError=${JSON.stringify(step2Signals.otherError || null)} failedRequests=${step2Signals.failedRequests} assetFailures=${JSON.stringify(step2Signals.assetFailures.slice(0, 8))} navigations=${step2Signals.navigations || 0} reloadClaimedDuringStep=${claimAfter !== 'unreadable' && claimAfter !== claimBefore}`;
        };
        const detail = await Promise.race([build(), new Promise((r) => setTimeout(() => r('detail=timeout'), 5000))]);
        console.log(`STEP 2 detail: ${detail}`);
      } catch {
        console.log('STEP 2 detail: unavailable');
      }
      throw err;
    }
    const notHosted = {
      'local store badge': await page.getByText('Local store', { exact: true }).count(),
      'no organization notice': await page.getByText(/no organization/i).count(),
      'hosted load failure': await page.getByText(/Unable to load vendors from the cloud/).count(),
    };
    // Evidence that the automatic recovery ran (fixed labels only); the checks below decide PASS.
    const claimNow = await page.evaluate(() => { try { return sessionStorage.getItem('guardentra_chunk_reload_at'); } catch { return null; } }).catch(() => 'unreadable');
    if (claimNow !== 'unreadable' && claimNow !== claimBefore) {
      console.log(`STEP 2 note: automatic reload claimed during step 2; kinds=${JSON.stringify(step2Signals.consoleKinds.slice(0, 8))} navigations=${step2Signals.navigations || 0}`);
    }
    const problems = Object.keys(notHosted).filter((key) => notHosted[key] > 0);
    if (problems.length === 0) {
      mark('2', 'PASS');
    } else {
      console.log(`STEP 2 detail: ${problems.join(', ')}`);
      mark('2', 'FAIL');
    }

    phase = '3';
    const actionsRun = [process.env.GITHUB_RUN_ID, process.env.GITHUB_RUN_ATTEMPT];
    const stamp = actionsRun.every((x) => /^[0-9]+$/.test(x || ''))
      ? actionsRun.join('-')
      : new Date().toISOString().replace(/[^0-9]/g, '');
    const vendorName = `E2E Journey ${stamp}`;
    // Earlier runs (before the journey tidied up after itself, or runs that failed part-way)
    // can leave the register full. Archive a bounded number of them first.
    const tidied = await tidyJourneyVendors(page, target.baseURL, 'leftovers', { max: 12, budgetMs: 120_000 });
    // Housekeeping must not decide step 3: if it left the register unusable, load it once more.
    const vendorsHeading = page.getByRole('heading', { name: 'Vendors', exact: true });
    // After unfinished housekeeping, start step 3 from a freshly loaded register (no open row
    // menu, banner or filter left behind).
    if (!tidied || !(await vendorsHeading.isVisible().catch(() => false))) await page.goto('/vendors');
    await vendorsHeading.waitFor({ timeout: 45_000 });
    await expect(page.getByText('Total Vendors', { exact: true }).locator('xpath=following-sibling::p[1]')).toHaveText(/^\d+$/, { timeout: 30_000 });
    const form = page.locator('form').filter({ hasText: 'Add Vendor' });
    const openAddVendor = async () => {
      await page.getByRole('button', { name: 'Add vendor' }).click();
      await form.locator('input[name="name"]').fill(vendorName);
      await form.locator('input[name="primaryContactName"]').fill('E2E Journey');
      await form.locator('input[name="primaryContactEmail"]').fill(process.env.E2E_MAIL_TO);
    };
    await openAddVendor();
    // Seen on staging 20 Dec 2026 after three refused archives: another element is on top of
    // the Create button, so the click never lands. Record what it is (structure only), then
    // start once more from a freshly loaded register so housekeeping does not decide step 3.
    const covering = await describeCover(page);
    if (covering) {
      console.log(`STEP 3 note: Create button covered; ${covering}`);
      await page.goto('/vendors');
      await vendorsHeading.waitFor({ timeout: 45_000 });
      await expect(page.getByText('Total Vendors', { exact: true }).locator('xpath=following-sibling::p[1]')).toHaveText(/^\d+$/, { timeout: 30_000 });
      await openAddVendor();
      console.log(`STEP 3 note: after reload ${(await describeCover(page)) ? 'still covered' : 'not covered'}`);
    }
    const step3 = { requests: 0, signals: step2Signals };
    const createUrl = new URL('/api/org/vendor-create', target.baseURL).href;
    const onCreateRequest = (r) => {
      if (r.url() === createUrl && r.method() === 'POST') step3.requests += 1;
    };
    page.on('request', onCreateRequest);
    console.log(`STEP 3 note: ${await describeStep3(page, step3, null)}`);
    let vendorCreated;
    let vendor = {};
    try {
      [vendorCreated] = await Promise.all([
        waitForPost(page, target.baseURL, '/api/org/vendor-create'),
        form.getByRole('button', { name: 'Create', exact: true }).click().then(() => { step3.clicked = true; }),
      ]);
      vendor = await vendorCreated.json().catch(() => ({}));
    } catch (err) {
      // No answer to the create request in time (or no request at all): say which, redacted.
      console.log(`STEP 3 detail: ${await describeStep3(page, step3, null)}`);
      throw err;
    } finally {
      page.off('request', onCreateRequest);
    }
    if (!vendorCreated.ok() || !vendor.vendorId) {
      console.log(`STEP 3 detail: ${await describeStep3(page, step3, { status: vendorCreated.status(), body: vendor })}`);
      mark('3', 'FAIL');
    }
    // Reached only when the vendor exists (mark FAIL throws).
    createdVendorName = vendorName;
    await expect(form).toBeHidden({ timeout: 30_000 });
    mark('3', 'PASS');

    phase = '4';
    await page.goto('/assessments/new');
    await page.getByPlaceholder('Search vendors...').fill(vendorName);
    await page.getByRole('button', { name: new RegExp(vendorName) }).click();
    await expect(page.getByText('Selected vendor')).toBeVisible();
    // #442: one add-on topic rides on top of the default selection. The scanner
    // rehearsal leaves it out (one scan per question).
    if (!uploadsRehearsal) {
      await page.getByRole('button', { name: 'Add-on topics', exact: true }).click();
      const topic = page.getByRole('button', { name: /^Quantum readiness/ });
      await expect(topic).toContainText('8 questions');
      await topic.click();
    }
    await page.getByRole('button', { name: 'Preview questionnaire' }).click();
    const topicInPreview = uploadsRehearsal || await page.getByText(TOPIC_QUESTION)
      .waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false);
    if (!topicInPreview) {
      console.log('STEP 4 detail: the add-on topic question is missing from the preview');
      mark('4', 'FAIL');
    }
    if (!uploadsRehearsal) console.log('STEP 4 note: one add-on topic (8 questions) is part of this questionnaire');
    await page.getByRole('button', { name: 'Continue to Send' }).click();
    const locked = page.getByText(/questions cannot be changed after sending/);
    await expect(locked).toBeVisible();
    mark('4', 'PASS');

    phase = '5';
    const [created, notified] = await Promise.all([
      waitForPost(page, target.baseURL, '/api/org/assessment-create'),
      waitForPost(page, target.baseURL, '/api/notify/mail'),
      page.getByRole('button', { name: 'Send assessment', exact: true }).click(),
    ]);
    const createdBody = await created.json().catch(() => ({}));
    const assessmentId = String(createdBody.assessmentId || '');
    if (created.status() !== 200 || !assessmentId) {
      mark('5', 'FAIL');
    }
    const createdFrameworks = created.request().postDataJSON()?.frameworks;
    if (!uploadsRehearsal && !(Array.isArray(createdFrameworks) && createdFrameworks.includes('quantum_readiness'))) {
      console.log('STEP 5 detail: the add-on topic is missing from the create request');
      mark('5', 'FAIL');
    }
    const notifiedBody = await notified.json().catch(() => ({}));
    if (notified.status() === 200 && notifiedBody.queued === true) {
      mark('5', 'PASS');
      mark('6', 'EXTERNAL');
    } else {
      mark('5', 'FAIL');
    }

    // #440: the due date of the sent assessment changes from the list, before the
    // vendor answers, and without a second email to the vendor.
    phase = '5a';
    const newDueDay = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
    await page.goto('/assessments');
    await page.getByPlaceholder('Search assessments...').fill(vendorName);
    await page.getByRole('button', { name: `Change due date for ${vendorName}` }).click();
    const dueDialog = page.getByTestId('change-due-date-dialog');
    await dueDialog.getByLabel('New due date').fill(newDueDay);
    await dueDialog.getByRole('checkbox', { name: /Email the new date and the link to the vendor/ }).uncheck();
    let dueMails = 0;
    const onDueMail = (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/notify/mail') dueMails += 1;
    };
    page.on('request', onDueMail);
    // A navigation in the middle of the step (a reload, for one) would close the dialog and drop the notice.
    let dueNavigations = 0;
    const onDueNavigation = (frame) => {
      if (frame === page.mainFrame()) dueNavigations += 1;
    };
    page.on('framenavigated', onDueNavigation);
    const [dueSaved] = await Promise.all([
      waitForPost(page, target.baseURL, '/api/org/assessment-due-date'),
      dueDialog.getByRole('button', { name: 'Save due date' }).click(),
    ]);
    if (dueSaved.status() !== 200) {
      console.log(`STEP 5a detail: the due date save returned ${dueSaved.status()}`);
      mark('5a', 'FAIL');
    }
    // Each wait names itself when it gives up, with what the screen showed at that
    // moment (fixed words and counts only), so a stop here never ends without a reason.
    const dueRow = page.getByRole('row').filter({ hasText: vendorName });
    const dueNotices = page.getByRole('status');
    const dueNoticeKind = async () =>
      (await dueNotices.filter({ hasText: 'No email was sent to the vendor.' }).count()) ? 'no-email'
        : (await dueNotices.filter({ hasText: 'The vendor is being emailed the new date.' }).count()) ? 'emailed'
        : (await dueNotices.filter({ hasText: 'but the email was not sent' }).count()) ? 'email-failed'
        : (await dueNotices.count()) ? 'other' : 'none';
    const dueFail = async (reason) => {
      // Reading the screen must never cost the detail line, so it has its own guard
      // and uses counts only (no waiting, no single-match rule).
      try {
        const searchKept = (await page.getByPlaceholder('Search assessments...').inputValue({ timeout: 2_000 })) === vendorName;
        console.log(
          `STEP 5a detail: ${reason}; save=${dueSaved.status()} notice=${await dueNoticeKind()}` +
          ` alerts=${await page.getByRole('alert').count()} dialogOpen=${(await dueDialog.count()) > 0}` +
          ` saving=${await dueDialog.getByRole('button', { name: /Saving/ }).count()}` +
          ` rows=${await dueRow.count()} rowHasNewDay=${(await dueRow.filter({ hasText: `Due ${newDueDay}` }).count()) > 0}` +
          ` loadingList=${await page.getByText('Loading assessments').count()} searchKept=${searchKept}` +
          ` mailRequests=${dueMails} navigations=${dueNavigations}`,
        );
      } catch {
        console.log(`STEP 5a detail: ${reason}; the screen could not be read`);
      }
      mark('5a', 'FAIL');
    };
    const dueWait = async (label, wait) => {
      try {
        await wait();
      } catch {
        await dueFail(`gave up waiting for ${label}`);
      }
    };
    // The notice stays for a few seconds only, so it is read first: any of the three
    // notices ends the wait, and a wrong one is named at once instead of timing out.
    await dueWait('a notice after the save', () => expect(dueNotices.filter({
      hasText: /No email was sent to the vendor\.|The vendor is being emailed the new date\.|but the email was not sent/,
    })).toBeVisible());
    const shownNotice = await dueNoticeKind();
    if (shownNotice !== 'no-email') await dueFail(`the notice after the save was ${shownNotice}, expected no-email`);
    await dueWait('the dialog to close', () => expect(dueDialog).toBeHidden());
    await dueWait('the new date in the list row', () => expect(dueRow).toContainText(`Due ${newDueDay}`));
    // The page shows the server's confirmed day at once, before the live list delivers
    // it. A fresh load reads the stored record, so this is the check of what was saved.
    await page.reload();
    await page.getByPlaceholder('Search assessments...').fill(vendorName);
    await dueWait('the new date after a reload', () => expect(dueRow).toContainText(`Due ${newDueDay}`));
    page.off('framenavigated', onDueNavigation);
    page.off('request', onDueMail);
    if (dueMails !== 0) {
      console.log(`STEP 5a detail: mail requests during the due date change=${dueMails}, expected 0`);
      mark('5a', 'FAIL');
    }
    mark('5a', 'PASS');

    phase = '7';
    vendorContext = await browser.newContext({ baseURL: target.baseURL });
    const vendorPage = await vendorContext.newPage();
    let portalAuth = '';
    vendorPage.on('request', (request) => {
      const auth = request.headers().authorization || '';
      if (request.url().includes('/api/portal/') && /^Bearer \S+$/.test(auth)) portalAuth = auth;
    });
    // The vendor's link is private: the assessment id alone no longer opens the
    // portal. The id-only path must be refused, and the signed-in administrator
    // fetches the same link the mail template carries through the recorded
    // admin route. Actual inbox/link proof is kept outside public Actions.
    const adminAuth = (await created.request().allHeaders()).authorization || '';
    const idOnly = await vendorPage.request.post('/api/portal/session', { data: { assessmentId } });
    if (idOnly.status() !== 404) {
      console.log(`STEP 7 detail: id-only portal session returned ${idOnly.status()}, expected 404`);
      mark('7', 'FAIL');
    }
    const issued = await page.request.post('/api/org/portal-link', {
      data: { assessmentId },
      headers: { Authorization: adminAuth },
    });
    const issuedBody = await issued.json().catch(() => ({}));
    const vendorLink = String(issuedBody.url || '');
    if (issued.status() !== 200 || issuedBody.privateLink !== true || !vendorLink.includes('#k=')) {
      console.log(`STEP 7 detail: vendor link request returned ${issued.status()}, privateLink=${issuedBody.privateLink}`);
      mark('7', 'FAIL');
      throw new Error('STEP 7: the vendor link was not issued');
    }
    await vendorPage.goto(new URL(vendorLink).pathname + new URL(vendorLink).hash);
    await startQuestionnaire(vendorPage);
    mark('7', 'EXTERNAL');

    phase = '8';
    await answerCurrent(vendorPage);
    await vendorPage.getByRole('button', { name: 'Save Draft', exact: true }).click();
    // Wait for the draft write to finish before any reload; a refused write is a step 8 failure.
    const saved = vendorPage.getByText('Saved', { exact: true });
    const saveFailed = vendorPage.getByText(/^Save failed/);
    await expect(saved.or(saveFailed).first()).toBeVisible({ timeout: 30_000 });
    if (await saveFailed.isVisible()) mark('8', 'FAIL');

    phase = '9';
    let cleanFiles = 0;
    let writtenOnly = 0;
    if (uploadsRehearsal) {
      // Uploads on (scanner rehearsal): the file picker is there and a clean synthetic
      // PDF passes the virus check. Step 9 is marked after the test virus file below.
      await expect(vendorPage.getByTestId('portal-upload-drop')).toBeVisible({ timeout: 30_000 });
      if ((await vendorPage.getByTestId('portal-uploads-off').count()) !== 0) mark('9', 'FAIL');
      cleanFiles += 1;
      await uploadAndExpect(vendorPage, cleanFile(cleanFiles), PASSED_LABEL);
      // The file reaches the draft through a delayed autosave; save before the reload below.
      await vendorPage.getByRole('button', { name: 'Save Draft', exact: true }).click();
      await expect(vendorPage.getByText('Saved', { exact: true })).toBeVisible({ timeout: 30_000 });
    } else {
      // Uploads off: the portal shows the notice and no file picker.
      await expect(vendorPage.getByTestId('portal-uploads-off')).toBeVisible({ timeout: 30_000 });
      if ((await vendorPage.locator('input[type="file"]').count()) === 0) mark('9', 'PASS');
      else mark('9', 'FAIL');
    }

    phase = '8';
    await vendorPage.reload();
    await startQuestionnaire(vendorPage);
    // A returning vendor lands on the first question without an answer; the saved
    // answer is one step back.
    await vendorPage.getByRole('button', { name: 'Previous', exact: true }).click();
    const panel = questionPanel(vendorPage);
    await expect(panel.locator('.grid button.border-primary')).toHaveCount(1);
    mark('8', 'PASS');

    phase = '11';
    let topicReachedVendor = false;
    for (let i = 0; i < 200; i++) {
      const next = vendorPage.getByRole('button', { name: 'Next Question' });
      if (!(await next.isVisible())) break;
      await next.click();
      await answerCurrent(vendorPage);
      // Read after the answer click, when the new question is certainly on screen.
      topicReachedVendor ||= await questionPanel(vendorPage).getByText(TOPIC_QUESTION).isVisible();
      // One question (the second) keeps a written answer with no file: Approve may rest
      // on written answers with uploads on as well (owner decision, 22 Dec 2026, #73).
      // This needs a questionnaire of at least three questions (the staging pack has 35):
      // the test virus file below must land on a later question that has a clean file.
      if (uploadsRehearsal && i === 0) writtenOnly += 1;
      else if (uploadsRehearsal) {
        phase = '9';
        cleanFiles += 1;
        await uploadAndExpect(vendorPage, cleanFile(cleanFiles), PASSED_LABEL);
        phase = '11';
      }
    }
    if (uploadsRehearsal) {
      const saveDraft = async () => {
        await vendorPage.getByRole('button', { name: 'Save Draft', exact: true }).click();
        await expect(vendorPage.getByText('Saved', { exact: true })).toBeVisible({ timeout: 30_000 });
      };
      phase = '9';
      // The test virus file goes next to the clean file on the last question.
      await uploadAndExpect(vendorPage, testVirusFile(), BLOCKED_LABEL);
      await expect(portalFileRow(vendorPage, cleanFileName(cleanFiles))).toContainText(PASSED_LABEL);
      await saveDraft();
      console.log(`STEP 9 detail: clean files passed=${cleanFiles}, test virus file blocked=1, written answers without a file=${writtenOnly}`);
      mark('9', 'PASS');

      phase = '10';
      // Reviewer side, while the blocked file is stored.
      await openReview(page, vendorName);
      // The file rows of every question are on the "All answers" tab.
      await page.locator('#review-tab-answers').click();
      const files = page.getByTestId('review-evidence-list').locator('> div');
      const blockedRow = files.filter({ hasText: TEST_VIRUS_FILE });
      const cleanRow = files.filter({ hasText: cleanFileName(cleanFiles) });
      await expect(blockedRow).toHaveCount(1, { timeout: 45_000 });
      await expect(blockedRow).toContainText(BLOCKED_LABEL);
      if ((await blockedRow.getByRole('button', { name: 'Open' }).count()) !== 0) mark('10', 'FAIL');
      await expect(cleanRow).toHaveCount(1);
      await expect(cleanRow).toContainText(PASSED_LABEL);
      page.once('popup', (popup) => { void popup.close().catch(() => {}); });
      // The Open button asks for the link with a GET and a query string.
      const [opened] = await Promise.all([
        page.waitForResponse(
          (response) => response.request().method() === 'GET' &&
            new URL(response.url()).pathname === '/api/org/evidence-download' &&
            new URL(response.url()).origin === new URL(target.baseURL).origin,
          { timeout: 45_000 },
        ),
        cleanRow.getByRole('button', { name: 'Open' }).click(),
      ]);
      if (opened.status() !== 200) {
        console.log(`STEP 10 detail: clean file open returned ${opened.status()}`);
        mark('10', 'FAIL');
      }
      // The server refuses Approve while the blocked file is stored. A refusal records nothing.
      const refusedApprove = await page.request.post('/api/org/assessment-decision', {
        data: { assessmentId, outcome: 'approved', residualRiskLevel: 'Medium' },
        headers: { Authorization: adminAuth },
        failOnStatusCode: false,
      });
      const refusedApproveBody = await refusedApprove.json().catch(() => ({}));
      if (refusedApprove.status() === 409 && /not verified clean/i.test(String(refusedApproveBody.error || ''))) {
        mark('10', 'PASS');
      } else {
        console.log(`STEP 10 detail: Approve with a blocked file returned ${refusedApprove.status()}`);
        mark('10', 'FAIL');
      }

      phase = '11';
      // The vendor removes the blocked file; the remaining files are all clean.
      await vendorPage.getByRole('button', { name: `Remove ${TEST_VIRUS_FILE}`, exact: true }).click();
      await expect(portalFileRow(vendorPage, TEST_VIRUS_FILE)).toHaveCount(0);
      await saveDraft();
    }
    if (!uploadsRehearsal && !topicReachedVendor) {
      console.log('STEP 11 detail: the vendor was never shown the add-on topic question');
      mark('11', 'FAIL');
    }
    // The last question leads to the "Review and submit" step, which holds the
    // attestations and Submit.
    await vendorPage.getByRole('main').getByRole('button', { name: 'Review and submit', exact: true }).click();
    await expect(vendorPage.getByTestId('portal-review-status')).toContainText('Every required question has an answer');
    await vendorPage.getByRole('checkbox', { name: /answers and evidence provided are accurate/i }).check();
    await vendorPage.getByRole('checkbox', { name: /authorized to respond/i }).check();
    await vendorPage.getByPlaceholder('Your name').fill('E2E Journey');
    const [submitted] = await Promise.all([
      waitForPost(vendorPage, target.baseURL, '/api/portal/submit'),
      vendorPage.getByRole('button', { name: 'Submit', exact: true }).click(),
    ]);
    if (submitted.status() === 200) mark('11', 'PASS');
    else mark('11', 'FAIL');
    const submittedAt = new Date().toISOString();

    if (!uploadsRehearsal) {
      phase = '10';
      // The server refuses evidence validation while uploads are off. The submit request
      // above is the portal's first Bearer call, so its token is used here.
      if (!portalAuth) mark('10', 'FAIL');
      const refusedStarted = Date.now();
      const refused = await vendorPage.request.post('/api/portal/evidence-validate', {
        data: { assessmentId, storagePath: `portal/${assessmentId}/e2e-not-uploaded.pdf` },
        headers: { Authorization: portalAuth },
        failOnStatusCode: false,
      });
      const refusedMs = Date.now() - refusedStarted;
      const refusedBody = await refused.json().catch(() => null);
      if (refused.status() === 403 && refusedBody?.code === 'UPLOADS_DISABLED') {
        mark('10', 'PASS');
      } else {
        // Say what came back instead, so a failure explains itself. Only the status, the
        // server's fixed code and message words are printed: no token, link, id or path.
        console.log(`STEP 10 detail: ${describeRefusal({
          tokenCaptured: Boolean(portalAuth),
          status: refused.status(),
          body: refusedBody,
          ms: refusedMs,
        })}`);
        mark('10', 'FAIL');
      }
    }

    // Optional pause (workflow input hold_minutes): leave the submission undecided long
    // enough for the mail worker to see it waiting for review. The id is a synthetic
    // record on staging and opens nothing by itself (the vendor link needs its key).
    if (holdMinutes > 0) {
      console.log(`HOLD start: assessment=${assessmentId} submittedAt=${submittedAt} minutes=${holdMinutes}`);
      await page.waitForTimeout(holdMinutes * 60_000);
      console.log(`HOLD end: undecided until ${new Date().toISOString()}`);
    }

    phase = '12';
    if (uploadsRehearsal) {
      // Workspace choice off: this review must read no file (#437). A note like the probe
      // itself, so nothing in this round fails the journey.
      try {
        if (await setAiFileReading(page, target.baseURL, false)) {
          await openReview(page, vendorName);
          console.log('AI_REVIEW_ROUND workspace_off');
          await probeAiReview(page, target.baseURL);
        }
      } catch {
        console.log('AI_REVIEW_ROUND workspace_off not_run');
      }
      if (await setAiFileReading(page, target.baseURL, true)) console.log('AI_REVIEW_ROUND workspace_on');
    }
    await openReview(page, vendorName);
    await expect(page.getByText('Your decision', { exact: true })).toBeVisible({ timeout: 45_000 });
    await probeAiReview(page, target.baseURL, uploadsRehearsal ? 4 * 60_000 : undefined);
    // Scanner rehearsal: every stored file is clean now, so the decision is a plain
    // Approve; that is the proof that Approve works once the blocked file is gone.
    const outcome = uploadsRehearsal ? 'approved' : 'conditional';
    const dueDate = new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10);
    if (uploadsRehearsal) {
      await page.getByRole('button', { name: 'Approve', exact: true }).click();
      await page.getByLabel('Notes (optional)').fill(decisionNotes);
    } else {
      await page.getByRole('button', { name: 'Conditional', exact: true }).click();
      await page.getByPlaceholder(/Required: conditions/).fill(decisionNotes);
      await page.getByPlaceholder('Accountable owner').fill(decisionOwner);
      await page.getByLabel('Due date').fill(dueDate);
    }
    const residual = page.getByRole('combobox', { name: 'Residual risk' });
    if ((await residual.getAttribute('data-value')) !== 'Medium') {
      await residual.click();
      await page.getByRole('option', { name: 'Medium', exact: true }).click();
    }
    await expect(residual).toHaveAttribute('data-value', 'Medium');
    const [decided] = await Promise.all([
      waitForPost(page, target.baseURL, '/api/org/assessment-decision'),
      page.getByRole('button', { name: uploadsRehearsal ? 'Approve & close' : 'Conditional approve', exact: true }).click(),
    ]);
    if (decided.status() !== 200) throw new Error('Decision request did not succeed.');
    await expect(page.getByText('Your decision', { exact: true })).toBeHidden({ timeout: 15_000 });
    await openReview(page, vendorName);
    await expectRecordedDecision(page, dueDate, outcome);
    if (uploadsRehearsal) {
      // The approval rested on a written answer for the question left without a file,
      // and the record says so. Without that question the label would not be there.
      if (writtenOnly !== 1) throw new Error('The rehearsal left no question without a file.');
      await expect(page.getByText(WRITTEN_ANSWERS_BASIS, { exact: true })).toBeVisible();
    }
    mark('12', 'PASS');
    phase = '13';

    await expectFinalDecisionPacket(page, {
      vendorName, notes: decisionNotes, owner: decisionOwner, dueDate, outcome,
    });
    mark('13', 'PASS');

    mark('14', 'EXTERNAL');
    phase = '15';
    // Log out through the UI (bounded), then sign in again in a fresh browser session:
    // no cookies, storage or cached state from the run.
    // The review panel is a full-screen overlay over the header; leave it first.
    await page.goto('/dashboard');
    await page.getByTitle('Log out').click();
    await page.waitForURL((url) => !/^\/(dashboard|assessments)/.test(url.pathname), { timeout: 30_000 });
    reloginContext = await browser.newContext({ baseURL: target.baseURL });
    await reloginContext.addInitScript(markUserGuideSeen);
    reloginPage = await reloginContext.newPage();
    await signIn(reloginPage);
    await openReview(reloginPage, vendorName);
    await expectRecordedDecision(reloginPage, dueDate, outcome);
    mark('15', 'PASS');

    phase = '16';
    const after = await health(page);
    if (after.status === 200 && after.release?.sourceSha === expectedSha && after.release.projectId === 'guardentra-staging') {
      mark('16', 'PASS');
    } else {
      mark('16', 'FAIL');
    }
  } catch (err) {
    aborted = true;
    if (!steps.some((step) => step.status === 'FAIL')) {
      steps.push({ id: phase, status: 'FAIL' });
      // A stop that no check recorded: say at least what kind it was. Fixed words only;
      // the raw error can carry names and addresses and is never printed.
      const kind = /timeout/i.test(`${err?.name || ''} ${err?.message || ''}`) ? 'a wait timed out' : 'an unexpected error';
      console.log(`STEP ${phase} detail: stopped without a recorded check (${kind})`);
    }
  } finally {
    // Archive this run's own vendor so repeated runs do not fill the plan vendor limit.
    // After a failed run the assessment may still be open; the server then keeps the vendor.
    // Step 15 signs the first page out; by then the re-login page is the signed-in admin.
    if (createdVendorName) {
      await tidyJourneyVendors(reloginPage ?? page, target.baseURL, 'own vendor', { exactName: createdVendorName, max: 1, budgetMs: 60_000 });
    }
    try {
      await vendorContext?.close();
    } catch {
      aborted = true;
    }
    try {
      await reloginContext?.close();
    } catch {
      aborted = true;
    }
  }

  const evidence = makeJourneyEvidence({ observedSha, expectedSha, workflowSha: process.env.GITHUB_SHA, steps, aborted, uploads: uploadsRehearsal });
  writeEvidence(evidence);
  // No raw Playwright error or URL should be printed from a signed-in journey.
  if (evidence.automatedChecks !== 'COMPLETE') {
    throw new Error(`Staging journey incomplete at step ${phase}. See the redacted summary.`);
  }
});
