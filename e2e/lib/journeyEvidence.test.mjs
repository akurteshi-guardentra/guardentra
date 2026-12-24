import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeJourneyEvidence } from './journeyEvidence.mjs';

const external = new Set(['6', '7', '14']);
const full = () => ({
  observedSha: 'c'.repeat(40),
  expectedSha: 'c'.repeat(40),
  workflowSha: 'c'.repeat(40),
  steps: ['16a', ...Array.from({ length: 16 }, (_, i) => String(i + 1)), '5a']
    .map((id) => ({ id, status: external.has(id) ? 'EXTERNAL' : 'PASS' })),
});

test('automated completion never claims release acceptance, and records the expected app SHA', () => {
  const result = makeJourneyEvidence(full());
  assert.equal(result.automatedChecks, 'COMPLETE');
  assert.equal(result.releaseGate, 'HOLD');
  assert.deepEqual(result.steps.slice(5, 8).map(({ id }) => id), ['5', '5a', '6']);
  assert.equal(result.pinnedSha, result.observedSha);
  assert.deepEqual(result.steps.filter((step) => step.status === 'EXTERNAL').map(({ id }) => id), [...external]);
});

test('missing, duplicate, or relabelled required evidence never reports complete', () => {
  for (const mutate of [
    (x) => { x.steps.pop(); },
    (x) => { x.steps.push(x.steps[1]); },
    (x) => { x.steps.find(({ id }) => id === '6').status = 'PASS'; },
    (x) => { x.steps.find(({ id }) => id === '15').status = 'EXTERNAL'; },
    (x) => { x.observedSha = 'a'.repeat(40); },
    (x) => { x.aborted = true; },
    (x) => { x.expectedSha = undefined; },
  ]) {
    const input = full();
    mutate(input);
    assert.equal(makeJourneyEvidence(input).automatedChecks, 'INCOMPLETE_OR_FAILED');
  }
});

test('public report discards private strings even when included in input', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'journey-summary-'));
  try {
    const file = join(workspace, 'result.json');
    const marker = 'synthetic-private-marker';
    const input = full();
    input.workflowSha = marker;
    Object.assign(input.steps[0], { name: marker, detail: marker });
    input.steps.push({ id: marker, status: 'PASS' });
    writeFileSync(file, JSON.stringify(input));
    const script = fileURLToPath(new URL('../scripts/journey-summary.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [script, file], { encoding: 'utf8' });
    assert.equal(result.status, 0);
    assert.doesNotMatch(result.stdout, new RegExp(marker));
    assert.match(result.stdout, /Release acceptance: \*\*HOLD\*\*/);
    assert.match(result.stdout, /\| 6 .* \| EXTERNAL \|/);
    const missing = spawnSync(process.execPath, [script, file + '.missing'], { encoding: 'utf8' });
    assert.match(missing.stdout, /INCOMPLETE_OR_FAILED/);
    assert.match(missing.stdout, /\| 1 .* \| NOT_RUN \|/);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('scanner rehearsal relabels only steps 9, 10 and 12, and the summary keeps the labels', () => {
  const steps = makeJourneyEvidence({}).steps.map((s) => ({ id: s.id, status: ['6', '7', '14'].includes(s.id) ? 'EXTERNAL' : 'PASS' }));
  const sha = 'a'.repeat(40);
  const normal = makeJourneyEvidence({ steps, observedSha: sha, expectedSha: sha });
  const rehearsal = makeJourneyEvidence({ steps, observedSha: sha, expectedSha: sha, uploads: true });
  assert.equal(rehearsal.uploadsRehearsal, true);
  assert.equal(normal.uploadsRehearsal, false);
  assert.equal(rehearsal.automatedChecks, 'COMPLETE');
  for (const step of rehearsal.steps) {
    const before = normal.steps.find((s) => s.id === step.id).name;
    if (step.id === '9' || step.id === '10') {
      assert.match(step.name, /^Uploads on: /);
      assert.match(before, /^Uploads off: /);
    } else if (step.id === '12') {
      assert.match(step.name, /^Approval recorded /);
      assert.match(before, /conditional decision/);
    } else {
      assert.equal(step.name, before);
    }
  }
  // journey-summary.mjs feeds the written evidence back in.
  assert.deepEqual(makeJourneyEvidence(rehearsal).steps.map((s) => s.name), rehearsal.steps.map((s) => s.name));
});
