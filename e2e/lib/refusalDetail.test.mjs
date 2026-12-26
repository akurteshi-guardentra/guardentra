import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeRefusal } from './refusalDetail.mjs';

test('prints the status, the server code, plain message words and the time taken', () => {
  assert.equal(
    describeRefusal({ tokenCaptured: true, status: 403, body: { error: 'Portal is closed', code: 'PORTAL_CLOSED' }, ms: 212.6 }),
    'portal token captured=true status=403 code=PORTAL_CLOSED message="Portal is closed" body=JSON ms=213',
  );
});

test('an answer that is not JSON, such as a gateway error page, is named as such', () => {
  assert.equal(
    describeRefusal({ tokenCaptured: true, status: 503, body: null, ms: 2100 }),
    'portal token captured=true status=503 code=none message="" body=not JSON ms=2100',
  );
});

test('a missing portal token is visible', () => {
  assert.match(describeRefusal({ tokenCaptured: '', status: 401, body: { error: 'Authentication required' }, ms: 40 }), /^portal token captured=false status=401 code=none message="Authentication required"/);
});

test('ids, paths, addresses and token-like text in the answer are never printed', () => {
  const line = describeRefusal({
    tokenCaptured: true,
    status: 400,
    body: {
      error: 'Assessment aB3xYz9Qk2LmN0pR at portal/aB3xYz9Qk2LmN0pR/report.pdf for vendor@example.com with eyJhbGciOiJSUzI1NiJ9.payload not found',
      code: 'portal/aB3xYz9Qk2LmN0pR',
    },
    ms: 90,
  });
  assert.equal(line, 'portal token captured=true status=400 code=other message="Assessment at for with not found" body=JSON ms=90');
  for (const secret of ['aB3xYz9Qk2LmN0pR', 'report', 'example', 'eyJ', 'payload', '/']) assert.equal(line.includes(secret), false, secret);
});

test('a long message is cut to twelve words', () => {
  const line = describeRefusal({ tokenCaptured: true, status: 500, body: { error: Array(40).fill('word').join(' ') }, ms: 1 });
  assert.equal(line.match(/word/g).length, 12);
});
