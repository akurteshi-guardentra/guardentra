import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyAiReviewResponse } from './aiReviewProbe.mjs';

const finding = (extra = {}) => ({
  id: 'f1', title: 'SECRET TITLE', detail: 'SECRET DETAIL',
  citations: [{ quote: 'SECRET QUOTE from the vendor' }], decision: null, ...extra,
});

test('a completed review with cited findings passes and prints counts only', () => {
  const out = classifyAiReviewResponse(200, { reused: false, review: { findings: [finding(), finding({ id: 'f2' })], discarded: 3, stale: false, locked: false } });
  assert.equal(out.result, 'PASS');
  assert.equal(out.line, 'AI_REVIEW PASS status=200 findings=2 uncited=0 discarded=3 decided=0 reused=false stale=false locked=false');
  assert.doesNotMatch(out.line, /SECRET/);
});

test('a completed review with no findings still passes', () => {
  const out = classifyAiReviewResponse(200, { reused: true, review: { findings: [], discarded: 0 } });
  assert.equal(out.result, 'PASS');
  assert.match(out.line, /findings=0 .* reused=true/);
});

test('a finding without a quote fails', () => {
  for (const citations of [undefined, [], [{ quote: '   ' }], [{ quote: 'ok quote here' }, {}]]) {
    const out = classifyAiReviewResponse(200, { review: { findings: [finding({ citations })] } });
    assert.equal(out.result, 'FAIL');
    assert.match(out.line, /uncited=1/);
  }
});

test('a stale review fails', () => {
  assert.equal(classifyAiReviewResponse(200, { review: { findings: [], stale: true } }).result, 'FAIL');
});

test('budget and model-unavailable answers are reported as unavailable', () => {
  assert.deepEqual(classifyAiReviewResponse(429, { error: 'SECRET' }), { result: 'UNAVAILABLE', line: 'AI_REVIEW UNAVAILABLE status=429' });
  assert.deepEqual(classifyAiReviewResponse(503, { code: 'manual_review' }), { result: 'UNAVAILABLE', line: 'AI_REVIEW UNAVAILABLE status=503' });
  for (const status of [502, 504]) assert.equal(classifyAiReviewResponse(status, { error: 'SECRET' }).line, `AI_REVIEW UNAVAILABLE status=${status}`);
});

test('anything else fails without echoing the body', () => {
  for (const [status, body] of [[500, { error: 'SECRET' }], [200, { review: null }], [200, 'SECRET'], [403, null], [NaN, null], [0, undefined]]) {
    const out = classifyAiReviewResponse(status, body);
    assert.equal(out.result, 'FAIL');
    assert.match(out.line, /^AI_REVIEW FAIL status=\d+$/);
  }
});

test('odd counts never print free text', () => {
  const out = classifyAiReviewResponse(200, { reused: 'SECRET', review: { findings: [], discarded: 'SECRET', stale: 'SECRET', locked: 'SECRET' } });
  assert.equal(out.line, 'AI_REVIEW PASS status=200 findings=0 uncited=0 discarded=0 decided=0 reused=false stale=false locked=false');
});
