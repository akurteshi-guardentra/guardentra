/**
 * Two made-up staging companies that stay on a paid plan, so features held to a plan can be
 * proven there while the regression account stays on Free. This file only opens their accounts.
 * The plan itself is set by an operator outside the app (docs/PLAN_FEATURES.md).
 *
 * No password is stored or printed. Each is derived from the staging admin's password (a
 * staging-e2e environment secret). If that secret changes, these two need a password reset.
 */
import { createHmac } from 'node:crypto';
import { signUpCompany } from './switchOnRounds.mjs';

/** The operator's scripts look the companies up by exactly these names and address tags. */
export const PAID_COMPANIES = {
  enterprise: { company: 'E2E Paid Enterprise', person: 'E2E Paid Enterprise Person', tag: 'e2e-paid-enterprise' },
  partner: { company: 'E2E Paid Partner', person: 'E2E Paid Partner Person', tag: 'e2e-paid-partner' },
};

/** Sign-in values of one company. Never print the result: the logs of this repository are public. */
export function paidCompanyLogin(which, { adminEmail, adminPassword } = {}) {
  const known = Object.hasOwn(PAID_COMPANIES, which) ? PAID_COMPANIES[which] : null;
  if (!known) throw new Error(`Unknown made-up company. Use ${Object.keys(PAID_COMPANIES).join(' or ')}.`);
  const mailbox = /^([^@\s+]+)(?:\+[^@\s]*)?@([^@\s]+)$/.exec(String(adminEmail || '').trim());
  if (!mailbox) throw new Error('E2E_ADMIN_EMAIL is missing or not one address.');
  // An empty key would give a password anyone can work out from this file.
  if (String(adminPassword || '').length < 12) throw new Error('E2E_ADMIN_PASSWORD is missing or shorter than 12 characters.');
  return {
    ...known,
    email: `${mailbox[1]}+${known.tag}@${mailbox[2]}`.toLowerCase(),
    password: `E2e-${createHmac('sha256', adminPassword).update(known.tag).digest('base64url')}`,
  };
}

/** Signs in on a fresh page. False = the sign-in service knows no such address and password. */
export async function signInPaidCompany(page, login) {
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(login.email);
  await page.getByPlaceholder('Password').fill(login.password);
  const [answer] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('accounts:signInWithPassword') && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Sign In', exact: true }).click(),
  ]);
  if (!answer.ok()) {
    const reason = String((await answer.json().catch(() => ({})))?.error?.message || '');
    // Only this answer can mean "not there yet". A blocked or throttled sign-in must not lead to a sign-up.
    if (/^(INVALID_LOGIN_CREDENTIALS|EMAIL_NOT_FOUND)/.test(reason)) return false;
    throw new Error('The sign-in service refused for another reason.');
  }
  await page.waitForURL(/\/dashboard/, { timeout: 90_000 });
  return true;
}

/**
 * Signs in, or signs the company up once when `create` is set. Returns 'signed in' or 'created'.
 * `newPage` gives a page in its own browser context, so a new account is proven by a second sign-in.
 */
export async function openPaidCompany(newPage, login, { create = false } = {}) {
  if (await signInPaidCompany(await newPage(), login)) return 'signed in';
  if (!create) throw new Error('The made-up company does not exist yet.');
  const page = await newPage();
  await signUpCompany(page, { name: login.person, company: login.company, email: login.email, password: login.password });
  // The greeting names the person only once the company is stored; leaving earlier could cut that write off.
  await page.getByRole('heading', { level: 1 }).filter({ hasText: login.person.split(' ')[0] }).waitFor({ timeout: 90_000 });
  if (!(await signInPaidCompany(await newPage(), login))) throw new Error('The new account does not sign in.');
  return 'created';
}
