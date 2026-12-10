import test from 'node:test';
import assert from 'node:assert/strict';
import { assertJourneyRun, PINNED_JOURNEY_SHA } from './journeyGuard.mjs';
import { cleanPdfBytes, eicarPdfBytes, EICAR_SIGNATURE } from './journeyFixtures.mjs';

const ok = {
  target: 'staging',
  sha: PINNED_JOURNEY_SHA,
  mailTo: 'synthetic@guardentra.com',
};

test('staging, the pinned SHA, and one company mailbox are accepted', () => {
  assert.equal(assertJourneyRun(ok).mailTo, 'synthetic@guardentra.com');
});

test('production is refused', () => {
  assert.throws(() => assertJourneyRun({ ...ok, target: 'prod' }), /staging only/);
});

test('any other SHA is refused', () => {
  assert.throws(() => assertJourneyRun({ ...ok, sha: 'a'.repeat(40) }), /pinned/);
});

test('a mailbox outside the company domain is refused', () => {
  assert.throws(() => assertJourneyRun({ ...ok, mailTo: 'person@example.com' }), /guardentra.com/);
});

test('the clean fixture does not contain the EICAR signature and the other fixture does', () => {
  assert.equal(cleanPdfBytes().includes(EICAR_SIGNATURE), false);
  assert.equal(eicarPdfBytes().includes(EICAR_SIGNATURE), true);
  assert.equal(cleanPdfBytes().subarray(0, 5).toString(), '%PDF-');
  assert.equal(eicarPdfBytes().toString('ascii'), EICAR_SIGNATURE);
  assert.equal(eicarPdfBytes().length, 68);
});
