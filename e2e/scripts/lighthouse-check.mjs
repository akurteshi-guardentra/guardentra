#!/usr/bin/env node
/**
 * Page speed check for the signed-out pages (home, sign-in) with Lighthouse.
 * Loads each page a few times as a throttled phone and as a desktop, takes the
 * median, and compares it with perf/budgets.json. GET requests only, no sign-in.
 *
 *   E2E_TARGET=local   node scripts/lighthouse-check.mjs            # PR gate: fails over budget
 *   E2E_TARGET=staging node scripts/lighthouse-check.mjs --report   # report only (exit 0)
 *
 * Options: --runs <n> (default 3), --report, --out <file.md>
 * Exit 0 inside budget (or --report), 1 over budget, 2 bad input or no measurement.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import lighthouse from 'lighthouse';
import desktopConfig from 'lighthouse/core/config/desktop-config.js';
import * as chromeLauncher from 'chrome-launcher';
import { chromium } from '@playwright/test';
import { resolveTarget } from '../lib/targets.mjs';
import { median, checkBudget } from '../lib/perfBudget.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name) => { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : undefined; };
const reportOnly = process.argv.includes('--report');
const runs = Math.min(5, Math.max(1, Number(arg('--runs') || 3)));
const out = arg('--out');

let target, budgets;
try {
  target = resolveTarget();
  budgets = JSON.parse(readFileSync(path.join(here, '..', 'perf', 'budgets.json'), 'utf8'));
} catch (e) { console.error(e.message); process.exit(2); }

const chrome = await chromeLauncher.launch({
  chromePath: process.env.E2E_CHROMIUM_PATH || chromium.executablePath(),
  chromeFlags: ['--headless=new', '--no-sandbox', '--disable-gpu'],
});

async function measure(url, formFactor) {
  const flags = { port: chrome.port, onlyCategories: ['performance'], output: 'json', logLevel: 'error' };
  const { lhr } = await lighthouse(url, flags, formFactor === 'desktop' ? desktopConfig : undefined);
  if (lhr.runtimeError) throw new Error(`${lhr.runtimeError.code}: ${lhr.runtimeError.message}`);
  const n = (id) => lhr.audits[id]?.numericValue;
  return {
    score: lhr.categories.performance.score ?? NaN,
    fcpMs: n('first-contentful-paint'),
    lcpMs: n('largest-contentful-paint'),
    tbtMs: n('total-blocking-time'),
    cls: n('cumulative-layout-shift'),
    ttfbMs: n('server-response-time'),
    transferKb: n('total-byte-weight') / 1024,
  };
}

const rows = [];
let failed = false;
let unmeasured = false;
try {
  for (const page of budgets.pages) {
    for (const formFactor of ['mobile', 'desktop']) {
      const url = new URL(page.path, target.baseURL).href;
      const samples = [];
      // One extra attempt in total: a single lost trace must not fail the gate.
      for (let attempt = 0; samples.length < runs && attempt < runs + 1; attempt++) {
        try { samples.push(await measure(url, formFactor)); }
        catch (e) { console.error(`${page.id} ${formFactor}: run failed (${e.message})`); }
      }
      const m = Object.fromEntries(
        ['score', 'fcpMs', 'lcpMs', 'tbtMs', 'cls', 'ttfbMs', 'transferKb'].map((k) => [k, median(samples.map((s) => s[k]))])
      );
      if (!samples.length) unmeasured = true;
      const failures = checkBudget(m, page[formFactor] || {});
      if (failures.length) failed = true;
      rows.push({ page: page.id, formFactor, samples: samples.length, m, failures });
      console.log(`${page.id} ${formFactor}: score ${Math.round(m.score * 100)}, LCP ${Math.round(m.lcpMs)} ms, ` +
        `TBT ${Math.round(m.tbtMs)} ms, CLS ${Number(m.cls).toFixed(3)}, ${Math.round(m.transferKb)} kB` +
        (failures.length ? `  OVER BUDGET: ${failures.join('; ')}` : ''));
    }
  }
} finally {
  await chrome.kill();
}

const r = (v) => (Number.isFinite(v) ? Math.round(v) : 'n/a');
const md = [
  `### Page speed on ${target.name} (Lighthouse, median of ${runs})`,
  '',
  '| Page | Device | Score | FCP ms | LCP ms | TBT ms | CLS | Server ms | Transfer kB | Budget |',
  '|---|---|---|---|---|---|---|---|---|---|',
  ...rows.map(({ page, formFactor, m, failures }) =>
    `| ${page} | ${formFactor} | ${r(m.score * 100)} | ${r(m.fcpMs)} | ${r(m.lcpMs)} | ${r(m.tbtMs)} | ` +
    `${Number.isFinite(m.cls) ? m.cls.toFixed(3) : 'n/a'} | ${r(m.ttfbMs)} | ${r(m.transferKb)} | ` +
    `${failures.length ? `OVER: ${failures.join('; ')}` : 'ok'} |`),
  '',
  reportOnly ? '_Report only: budgets are shown but do not fail this run._' : '',
].join('\n');
if (out) writeFileSync(out, md + '\n');
else console.log('\n' + md);

if (unmeasured) process.exit(2);
process.exit(failed && !reportOnly ? 1 : 0);
