/** Pure helpers for scripts/lighthouse-check.mjs and scripts/load-test.mjs. */

export function median(values) {
  const v = values.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** Nearest-rank percentile (p in 0..100). */
export function percentile(values, p) {
  const v = values.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!v.length) return NaN;
  return v[Math.min(v.length - 1, Math.max(0, Math.ceil((p / 100) * v.length) - 1))];
}

/**
 * Compares one page's median metrics with its budget.
 * A metric that could not be measured (NaN) is a failure, never a pass.
 */
export function checkBudget(metrics, budget) {
  const failures = [];
  const over = (name, value, max, unit) => {
    if (max == null) return;
    if (!Number.isFinite(value)) failures.push(`${name} was not measured`);
    else if (value > max) failures.push(`${name} ${Math.round(value * 1000) / 1000}${unit} is over the budget of ${max}${unit}`);
  };
  if (budget.minScore != null) {
    if (!Number.isFinite(metrics.score)) failures.push('score was not measured');
    else if (metrics.score < budget.minScore) failures.push(`score ${Math.round(metrics.score * 100)} is under the budget of ${Math.round(budget.minScore * 100)}`);
  }
  over('LCP', metrics.lcpMs, budget.maxLcpMs, ' ms');
  over('TBT', metrics.tbtMs, budget.maxTbtMs, ' ms');
  over('CLS', metrics.cls, budget.maxCls, '');
  over('transfer size', metrics.transferKb, budget.maxTransferKb, ' kB');
  return failures;
}

/**
 * The load test may only ever run against staging or a loopback server.
 * Production is refused here, whatever the caller passes.
 */
export function assertLoadTestTarget(target) {
  if (!target || (target.name !== 'staging' && target.name !== 'local')) {
    throw new Error(`Load test refused: target "${target?.name}" is not staging or local. Production is never load tested.`);
  }
  const host = new URL(target.baseURL).hostname;
  if (/(^|\.)guardentra\.com$/i.test(host)) {
    throw new Error('Load test refused: guardentra.com is production.');
  }
  return target;
}

/** Hard ceilings so a typo can never turn the check into real load. */
export const LOAD_LIMITS = { maxUsers: 5, maxSeconds: 60, maxRequestsPerSecond: 10 };

export function clampLoadPlan({ users, seconds, rps }) {
  const n = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  return {
    users: Math.min(LOAD_LIMITS.maxUsers, Math.floor(n(users, 3))),
    seconds: Math.min(LOAD_LIMITS.maxSeconds, n(seconds, 30)),
    rps: Math.min(LOAD_LIMITS.maxRequestsPerSecond, n(rps, 5)),
  };
}
