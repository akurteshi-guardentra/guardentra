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

test('a review that read uploaded files adds file counts and never a file name', () => {
  const files = [
    { fileName: 'SECRET-NAME.pdf', status: 'read', pagesRead: 1, pagesTotal: 1 },
    { fileName: 'SECRET-NAME-2.pdf', status: 'read', pagesRead: 200, pagesTotal: 200 },
    { fileName: 'x.pdf', status: 'no_text', pagesRead: 0 },
    { fileName: 'y.pdf', status: 'over_budget', pagesRead: 0 },
    { fileName: 'z.pdf', status: 'made-up-state', pagesRead: -5 },
  ];
  const withFile = finding({ citations: [{ quote: 'q', field: 'file', fileName: 'SECRET-NAME.pdf' }] });
  const out = classifyAiReviewResponse(200, { review: { findings: [finding(), withFile], files, canRetryFiles: false } });
  assert.equal(out.result, 'PASS');
  assert.match(out.line, / files=5 read=2 no_text=1 unsupported_type=0 too_large=0 unreadable=0 try_again=0 over_budget=1 pages_read=201 file_findings=1 can_retry_files=false$/);
  assert.doesNotMatch(out.line, /SECRET/);
});

test('a review without files prints the line as before', () => {
  const out = classifyAiReviewResponse(200, { review: { findings: [finding()], files: [] } });
  assert.doesNotMatch(out.line, /files=/);
});
