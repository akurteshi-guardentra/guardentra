import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PAID_COMPANIES, paidCompanyLogin } from './paidCompanies.mjs';

const env = { adminEmail: 'Qa+e2e-regression@guardentra.com', adminPassword: 'Synthetic-Admin-Pass-1' };

test('each company gets its own address in the same mailbox and its own stable password', () => {
  const a = paidCompanyLogin('enterprise', env);
  const b = paidCompanyLogin('partner', env);
  assert.equal(a.email, 'qa+e2e-paid-enterprise@guardentra.com');
  assert.equal(b.email, 'qa+e2e-paid-partner@guardentra.com');
  assert.notEqual(a.password, b.password);
  assert.equal(a.password, paidCompanyLogin('enterprise', env).password);
  assert.notEqual(a.password, paidCompanyLogin('enterprise', { ...env, adminPassword: 'Synthetic-Admin-Pass-2' }).password);
  assert.ok(a.password.length >= 12 && !a.password.includes(env.adminPassword));
  assert.equal(a.company, 'E2E Paid Enterprise');
  assert.equal(b.company, 'E2E Paid Partner');
});

test('a missing secret or an unknown company stops before any value is made', () => {
  for (const bad of [{}, { ...env, adminPassword: '' }, { ...env, adminPassword: 'short' }, { ...env, adminEmail: '' }, { ...env, adminEmail: 'a@b.c, d@e.f' }]) {
    assert.throws(() => paidCompanyLogin('enterprise', bad), /E2E_ADMIN_/);
  }
  assert.throws(() => paidCompanyLogin('constructor', env), /Unknown made-up company/);
  assert.deepEqual(Object.keys(PAID_COMPANIES), ['enterprise', 'partner']);
});
