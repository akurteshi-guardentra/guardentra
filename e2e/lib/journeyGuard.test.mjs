import test from 'node:test';
import assert from 'node:assert/strict';
import { assertJourneyRun, journeyHoldMinutes, journeyUploadsRehearsal, remediationRoundMode, JOURNEY_REF } from './journeyGuard.mjs';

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

test('hold minutes: blank is no pause, 0 to 10 accepted, anything else refused', () => {
  assert.equal(journeyHoldMinutes(undefined), 0);
  assert.equal(journeyHoldMinutes(''), 0);
  assert.equal(journeyHoldMinutes('0'), 0);
  assert.equal(journeyHoldMinutes(' 6 '), 6);
  assert.equal(journeyHoldMinutes('10'), 10);
  for (const bad of ['11', '-1', '1.5', 'six', '6m', '100']) {
    assert.throws(() => journeyHoldMinutes(bad), /hold_minutes/);
  }
});

test('uploads rehearsal: blank or false is the normal journey, only true switches it on', () => {
  assert.equal(journeyUploadsRehearsal(undefined), false);
  assert.equal(journeyUploadsRehearsal(''), false);
  assert.equal(journeyUploadsRehearsal('false'), false);
  assert.equal(journeyUploadsRehearsal(' TRUE '), true);
  for (const bad of ['1', 'yes', 'on', 'truee']) {
    assert.throws(() => journeyUploadsRehearsal(bad), /uploads_rehearsal/);
  }
});

test('the remediation run is full by default, can leave one, and can finish a named one', () => {
  assert.deepEqual(remediationRoundMode(undefined), { mode: 'full' });
  assert.deepEqual(remediationRoundMode(' leave '), { mode: 'leave' });
  assert.deepEqual(remediationRoundMode('asm_abc123:51976467820-1'), {
    mode: 'finish', assessmentId: 'asm_abc123', stamp: '51976467820-1',
  });
});

test('any other remediation input is refused', () => {
  for (const bad of ['yes', 'asm_abc123', 'asm/abc123:1-1', 'asm_abc123:E2E', ':1-1']) {
    assert.throws(() => remediationRoundMode(bad), /remediation_round/);
  }
});
