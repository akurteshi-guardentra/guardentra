import test from 'node:test';
import assert from 'node:assert/strict';
import { differences, REAL_SITES } from './outsideChecksSites.mjs';

test('differences names each check that is not as expected, and only those', () => {
  const checks = [{ id: 'https', code: 'valid' }, { id: 'hsts', code: 'missing' }];
  assert.deepEqual(differences(checks, { https: 'valid' }), []);
  assert.deepEqual(differences(checks, { https: 'valid', hsts: 'present', spf: 'present' }), [
    'hsts: missing instead of present',
    'spf: nothing instead of present',
  ]);
  assert.deepEqual(differences(checks, { https: ['expired', 'valid'] }), []);
  assert.deepEqual(differences(null, { https: 'valid' }), ['https: nothing instead of valid']);
});

test('the real sites are plain public names', () => {
  for (const { website } of REAL_SITES) assert.match(website, /^[a-z0-9.-]+\.[a-z]+$/);
});
