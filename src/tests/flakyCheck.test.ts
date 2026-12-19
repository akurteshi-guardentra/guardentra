import { describe, expect, it } from 'vitest';
import { compareRuns, planFlakyCheck, readJestStyleReport, readPlaywrightReport, renderSummary } from '../../scripts/flaky-check.mjs';

const run = (label: string, exitCode: number, entries: Array<[string, string]> | null) => ({
  label,
  exitCode,
  results: entries ? new Map(entries) : null,
});

describe('planFlakyCheck', () => {
  it('runs only related Vitest tests for an ordinary source change', () => {
    const plan = planFlakyCheck(['src/lib/vendor/dueDate.ts', 'docs/release/STAGING_PROMOTION.md']);
    expect(plan.vitest).toBe('related');
    expect(plan.vitestFiles).toEqual(['src/lib/vendor/dueDate.ts']);
    expect(plan.browser).toBe(true);
    expect(plan.jest).toBe(false);
    expect(plan.e2eUnit).toBe(false);
  });

  it('repeats the whole Vitest suite when shared config, setup or the lockfile changes', () => {
    for (const f of ['package-lock.json', 'vite.config.ts', 'src/tests/vitest.setup.ts', 'src/tests/fixtures/a.json', 'tsconfig.json']) {
      expect(planFlakyCheck([f]).vitest).toBe('full');
    }
  });

  it('skips everything for a docs-only change', () => {
    const plan = planFlakyCheck(['docs/agent-ops/PROJECT_STATE.md', 'AGENTS.md', '']);
    expect(plan).toMatchObject({ vitest: 'none', jest: false, e2eUnit: false, browser: false });
  });

  it('routes e2e harness changes to the e2e unit tests and the browser flows, not Vitest', () => {
    const plan = planFlakyCheck(['e2e/lib/targets.mjs']);
    expect(plan).toMatchObject({ vitest: 'none', e2eUnit: true, browser: true });
    expect(planFlakyCheck(['e2e/tests/smoke/s.spec.mjs']).browser).toBe(false);
  });

  it('does not treat a test-only change as an app change for the browser flows', () => {
    const plan = planFlakyCheck(['src/tests/dueDate.test.ts']);
    expect(plan).toMatchObject({ vitest: 'related', browser: false });
  });

  it('repeats the whole Vitest suite when a code file is deleted', () => {
    const plan = planFlakyCheck(['docs/x.md'], ['src/lib/vendor/old.ts']);
    expect(plan).toMatchObject({ vitest: 'full', deleted: ['src/lib/vendor/old.ts'], browser: true });
    expect(planFlakyCheck([], ['docs/old.md']).vitest).toBe('none');
  });

  it('runs Jest for server changes and normalises Windows paths', () => {
    const plan = planFlakyCheck(['server\\routes\\x.ts']);
    expect(plan.changed).toEqual(['server/routes/x.ts']);
    expect(plan.jest).toBe(true);
  });
});

describe('compareRuns', () => {
  it('passes when every run agrees', () => {
    const s = compareRuns([run('1', 0, [['a', 'passed'], ['b', 'skipped']]), run('2', 0, [['a', 'passed'], ['b', 'skipped']])]);
    expect(s).toMatchObject({ ok: true, tests: 2, flaky: [], failing: [], runErrors: [] });
  });

  it('flags a test whose result changes between runs', () => {
    const s = compareRuns([run('1', 0, [['a', 'passed']]), run('2', 1, [['a', 'failed']]), run('3', 0, [['a', 'passed']])]);
    expect(s.ok).toBe(false);
    expect(s.flaky).toEqual([{ id: 'a', statuses: ['passed', 'failed', 'passed'] }]);
  });

  it('flags a test that disappears in one run', () => {
    const s = compareRuns([run('1', 0, [['a', 'passed']]), run('2', 1, [['x :: (file)', 'failed']])]);
    expect(s.flaky.map((f: { id: string }) => f.id)).toEqual(['a', 'x :: (file)']);
  });

  it('reports a test that fails every time as failing, not flaky', () => {
    const s = compareRuns([run('1', 1, [['a', 'failed']]), run('2', 1, [['a', 'failed']])]);
    expect(s.flaky).toEqual([]);
    expect(s.failing).toHaveLength(1);
    expect(s.runErrors).toEqual([]);
  });

  it('treats a Playwright retried pass as flaky even when every run agrees', () => {
    const s = compareRuns([run('1', 0, [['a', 'flaky']]), run('2', 0, [['a', 'flaky']])]);
    expect(s.flaky).toHaveLength(1);
  });

  it('counts tests skipped in every run', () => {
    const s = compareRuns([run('1', 0, [['a', 'skipped'], ['b', 'passed']]), run('2', 0, [['a', 'skipped'], ['b', 'passed']])]);
    expect(s).toMatchObject({ ok: true, skipped: 1 });
    expect(renderSummary('Vitest', s)).toContain('1 skipped in every run');
  });

  it('ignores skips when deciding consistency', () => {
    expect(compareRuns([run('1', 0, [['a', 'skipped']]), run('2', 0, [['a', 'passed']])]).ok).toBe(true);
  });

  it('fails closed on a missing report or a non-zero exit with no failed test', () => {
    const s = compareRuns([run('1', 0, [['a', 'passed']]), run('2', 2, null), run('3', 1, [['a', 'passed']])]);
    expect(s.ok).toBe(false);
    expect(s.runErrors).toEqual(['2: exit 2, no report', '3: exit 1 with no failed test in its report']);
    expect(s.flaky[0].statuses).toEqual(['passed', 'no-report', 'passed']);
  });
});

describe('report readers', () => {
  it('reads Vitest/Jest JSON with nested titles and file load failures', () => {
    const map = readJestStyleReport(
      {
        testResults: [
          {
            name: '/repo/src/tests/a.test.ts',
            status: 'failed',
            assertionResults: [
              { ancestorTitles: ['group'], title: 'one', status: 'passed' },
              { ancestorTitles: [], title: 'two', status: 'pending' },
            ],
          },
          { name: '/repo/src/tests/b.test.ts', status: 'failed', assertionResults: [] },
        ],
      },
      '/repo',
    );
    expect([...map.entries()]).toEqual([
      ['src/tests/a.test.ts :: group > one', 'passed'],
      ['src/tests/a.test.ts :: two', 'skipped'],
      ['src/tests/b.test.ts :: (file)', 'failed'],
    ]);
  });

  it('reads Playwright JSON suites, describes and projects', () => {
    const map = readPlaywrightReport({
      suites: [
        {
          title: 'local/core-flows.spec.mjs',
          file: 'local/core-flows.spec.mjs',
          specs: [{ title: 'L1', file: 'local/core-flows.spec.mjs', tests: [{ projectName: 'emulator-flows', status: 'expected' }] }],
          suites: [
            {
              title: 'group',
              file: 'local/core-flows.spec.mjs',
              specs: [{ title: 'L2', file: 'local/core-flows.spec.mjs', tests: [{ projectName: 'emulator-flows', status: 'unexpected' }] }],
            },
          ],
        },
      ],
      errors: [{ message: 'boom' }],
    });
    expect([...map.entries()]).toEqual([
      ['local/core-flows.spec.mjs :: L1 [emulator-flows]', 'passed'],
      ['local/core-flows.spec.mjs :: group > L2 [emulator-flows]', 'failed'],
      ['(playwright) :: global errors', 'failed'],
    ]);
  });
});

describe('renderSummary', () => {
  it('names flaky tests and escapes table pipes', () => {
    const text = renderSummary('Vitest', compareRuns([run('1', 0, [['a | b', 'passed']]), run('2', 1, [['a | b', 'failed']])]));
    expect(text).toContain('FAIL: 1 test(s) x 2 run(s); 1 flaky');
    expect(text).toContain('a \\| b');
  });
});
