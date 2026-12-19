import { test } from 'node:test';
import assert from 'node:assert/strict';
import { median, percentile, checkBudget, assertLoadTestTarget, clampLoadPlan, LOAD_LIMITS } from './perfBudget.mjs';
import { TARGETS } from './targets.mjs';

test('median and percentile', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.ok(Number.isNaN(median([])));
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50), 5);
});

test('checkBudget passes inside the budget and names each miss', () => {
  const budget = { minScore: 0.85, maxLcpMs: 3500, maxTbtMs: 300, maxCls: 0.1, maxTransferKb: 350 };
  assert.deepEqual(checkBudget({ score: 0.9, lcpMs: 2500, tbtMs: 40, cls: 0, transferKb: 240 }, budget), []);
  const bad = checkBudget({ score: 0.5, lcpMs: 9000, tbtMs: 40, cls: 0.3, transferKb: 900 }, budget);
  assert.equal(bad.length, 4);
  assert.match(bad.join('\n'), /score 50 is under/);
  assert.match(bad.join('\n'), /LCP 9000 ms is over/);
});

test('checkBudget fails a metric that was not measured', () => {
  const bad = checkBudget({ score: NaN, lcpMs: NaN, tbtMs: 0, cls: 0, transferKb: 1 }, { minScore: 0.8, maxLcpMs: 3000 });
  assert.deepEqual(bad, ['score was not measured', 'LCP was not measured']);
});

test('load test refuses production and unknown targets', () => {
  assert.throws(() => assertLoadTestTarget({ name: 'prod', ...TARGETS.prod }), /never load tested/);
  assert.throws(() => assertLoadTestTarget({ name: 'staging', baseURL: 'https://guardentra.com' }), /production/);
  assert.throws(() => assertLoadTestTarget({ name: 'staging', baseURL: 'https://www.guardentra.com' }), /production/);
  assert.throws(() => assertLoadTestTarget(undefined), /refused/);
  assert.equal(assertLoadTestTarget({ name: 'staging', ...TARGETS.staging }).name, 'staging');
  assert.equal(assertLoadTestTarget({ name: 'local', baseURL: 'http://127.0.0.1:3000' }).name, 'local');
});

test('load plan is clamped to the hard ceilings', () => {
  assert.deepEqual(clampLoadPlan({ users: 500, seconds: 3600, rps: 1000 }), {
    users: LOAD_LIMITS.maxUsers, seconds: LOAD_LIMITS.maxSeconds, rps: LOAD_LIMITS.maxRequestsPerSecond,
  });
  assert.deepEqual(clampLoadPlan({}), { users: 3, seconds: 30, rps: 5 });
  assert.deepEqual(clampLoadPlan({ users: -1, seconds: 'x', rps: 0 }), { users: 3, seconds: 30, rps: 5 });
});
