#!/usr/bin/env node
/**
 * Small, bounded load check. STAGING (or a loopback server) ONLY: production is
 * refused in lib/perfBudget.mjs whatever is passed here.
 *
 * A few virtual users request the signed-out pages, the health endpoint and the
 * page's own scripts for a short time, at a capped rate (hard ceilings: 5 users,
 * 60 s, 10 requests/s). Redirects are not followed, so no request can leave the target host. It answers "does the site stay fast and error-free under
 * a little concurrent traffic", not "how much can it take". GET only, no sign-in.
 *
 *   E2E_TARGET=staging node scripts/load-test.mjs [--users 3] [--seconds 30] [--rps 5] [--out file.md]
 * Exit 0 pass, 1 threshold missed, 2 refused or bad input.
 */
import { writeFileSync } from 'node:fs';
import { resolveTarget } from '../lib/targets.mjs';
import { assertLoadTestTarget, clampLoadPlan, percentile } from '../lib/perfBudget.mjs';

const arg = (name) => { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : undefined; };
const THRESHOLDS = { maxErrorRate: 0.01, maxP95Ms: 1500 };

let target;
try { target = assertLoadTestTarget(resolveTarget()); }
catch (e) { console.error(e.message); process.exit(2); }

const plan = clampLoadPlan({ users: arg('--users'), seconds: arg('--seconds'), rps: arg('--rps') });
const headers = { 'user-agent': 'GuardEntra-PostRelease-QA (load-check)' };

// The scripts and styles the home page itself references, so the mix looks like a real visit.
const paths = ['/', '/login', '/api/health'];
try {
  // Redirects are never followed: a redirect could point at another host (production).
  const home = await fetch(new URL('/', target.baseURL), { headers, redirect: 'manual', signal: AbortSignal.timeout(15_000) });
  if (home.status !== 200) throw new Error(`home page answered ${home.status}, expected 200 with no redirect`);
  const html = await home.text();
  for (const m of html.matchAll(/(?:src|href)="(\/assets\/[A-Za-z0-9._-]+\.(?:js|css))"/g)) paths.push(m[1]);
} catch (e) { console.error(`Could not read the home page: ${e.message}`); process.exit(1); }

const results = [];
const gapMs = 1000 / plan.rps;
const deadline = Date.now() + plan.seconds * 1000;
let nextSlot = Date.now();
let cursor = 0;

async function user() {
  while (true) {
    // One shared schedule keeps the total rate at or under plan.rps.
    const slot = Math.max(nextSlot, Date.now());
    nextSlot = slot + gapMs;
    if (slot >= deadline) return;
    await new Promise((r) => setTimeout(r, slot - Date.now()));
    const p = paths[cursor++ % paths.length];
    const t0 = performance.now();
    let status = 0;
    try {
      const res = await fetch(new URL(p, target.baseURL), { headers, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
      await res.arrayBuffer();
      status = res.status;
    } catch { status = 0; }
    results.push({ path: p, status, ms: performance.now() - t0 });
  }
}
await Promise.all(Array.from({ length: plan.users }, user));

const times = results.map((x) => x.ms);
const errors = results.filter((x) => x.status === 0 || x.status >= 500);
const limited = results.filter((x) => x.status === 429);
const redirected = results.filter((x) => x.status >= 300 && x.status < 400);
const errorRate = results.length ? errors.length / results.length : 1;
const p50 = percentile(times, 50);
const p95 = percentile(times, 95);
const failures = [];
if (!results.length) failures.push('no requests completed');
if (redirected.length) failures.push(`${redirected.length} requests were answered with a redirect (not followed)`);
if (errorRate > THRESHOLDS.maxErrorRate) failures.push(`error rate ${(errorRate * 100).toFixed(1)}% is over ${THRESHOLDS.maxErrorRate * 100}%`);
if (p95 > THRESHOLDS.maxP95Ms) failures.push(`p95 ${Math.round(p95)} ms is over ${THRESHOLDS.maxP95Ms} ms`);

const md = [
  `### Small load check on ${target.name}`,
  '',
  `${plan.users} users, ${plan.seconds} s, at most ${plan.rps} requests/s, ${paths.length} URLs (GET only).`,
  '',
  '| Requests | Errors (5xx or no answer) | Rate limited (429) | p50 ms | p95 ms | Slowest ms | Result |',
  '|---|---|---|---|---|---|---|',
  `| ${results.length} | ${errors.length} | ${limited.length} | ${Math.round(p50)} | ${Math.round(p95)} | ${Math.round(Math.max(0, ...times))} | ${failures.length ? `FAIL: ${failures.join('; ')}` : 'pass'} |`,
].join('\n');
if (arg('--out')) writeFileSync(arg('--out'), md + '\n');
console.log(md);
process.exit(failures.length ? 1 : 0);
