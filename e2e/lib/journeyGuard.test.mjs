import test from 'node:test';
import assert from 'node:assert/strict';
import { assertJourneyRun, JOURNEY_REF } from './journeyGuard.mjs';

const SHA = 'c'.repeat(40);
import { cleanPdfBytes, eicarPdfBytes, EICAR_SIGNATURE } from './journeyFixtures.mjs';

const ok = {
  target: 'staging',
  sha: SHA,
  workflowSha: SHA,
  ref: JOURNEY_REF,
  mailTo: 'synthetic@guardentra.com',
};

test('staging, the workflow commit, deploy/staging and one company mailbox are accepted', () => {
  const run = assertJourneyRun(ok);
  assert.equal(run.mailTo, 'synthetic@guardentra.com');
  assert.equal(run.expectedSha, SHA);
});

test('any other branch is refused', () => {
  assert.throws(() => assertJourneyRun({ ...ok, ref: 'refs/heads/staging-e2e' }), /deploy\/staging/);
});

test('a missing or malformed SHA is refused', () => {
  assert.throws(() => assertJourneyRun({ ...ok, sha: '', workflowSha: '' }), /pinned/);
  assert.throws(() => assertJourneyRun({ ...ok, sha: 'abc', workflowSha: 'abc' }), /pinned/);
});

test('production is refused', () => {
  assert.throws(() => assertJourneyRun({ ...ok, target: 'prod' }), /staging only/);
});

test('a SHA other than the workflow commit is refused', () => {
  assert.throws(() => assertJourneyRun({ ...ok, sha: 'a'.repeat(40) }), /pinned/);
});

test('a mailbox outside the company domain is refused', () => {
  assert.throws(() => assertJourneyRun({ ...ok, mailTo: 'person@example.com' }), /guardentra.com/);
});

test('the clean fixture does not contain the EICAR signature and the other fixture does', () => {
  assert.equal(cleanPdfBytes().includes(EICAR_SIGNATURE), false);
  assert.equal(eicarPdfBytes().includes(EICAR_SIGNATURE), true);
  assert.equal(cleanPdfBytes().subarray(0, 5).toString(), '%PDF-');
  assert.equal(eicarPdfBytes().subarray(0, 5).toString(), '%PDF-');
});
