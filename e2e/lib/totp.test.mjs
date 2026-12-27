import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeBase32, msToNextCode, totpCode } from './totp.mjs';

// RFC 6238 appendix B (SHA-1), last six digits. The key is the RFC's own example.
const RFC_KEY = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

test('matches the RFC 6238 example codes', () => {
  assert.equal(decodeBase32(RFC_KEY).toString('ascii'), '12345678901234567890');
  for (const [seconds, code] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037']]) {
    assert.equal(totpCode(RFC_KEY, seconds * 1000), code);
  }
});

test('accepts the key as the page shows it, in groups of four', () => {
  assert.equal(totpCode('GEZD GNBV GY3T QOJQ GEZD GNBV GY3T QOJQ', 59_000), '287082');
});

test('a wrong key fails without repeating it', () => {
  assert.throws(() => decodeBase32('SECRET-1'), (e) => !e.message.includes('SECRET'));
});

test('waits into the next code', () => {
  assert.equal(msToNextCode(29_000), 2_000);
  assert.equal(msToNextCode(30_000), 31_000);
});
