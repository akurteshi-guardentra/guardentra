/**
 * Two made-up staging companies that stay on a paid plan, so features held to a plan can be
 * proven there while the regression account stays on Free. This file only opens their accounts.
 * The plan itself is set by an operator outside the app (docs/PLAN_FEATURES.md, #541).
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

/** Firestore's own address for a target. The reads below go through the access rules as the signed-in person. */
function documentsUrl(target) {
  const host = target.name === 'emulator'
    ? `http://${process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080'}`
    : 'https://firestore.googleapis.com';
  return `${host}/v1/projects/${target.projectId}/databases/(default)/documents`;
}

/** The name of the workspace this person belongs to, or '' when it cannot be read. */
async function workspaceName(target, { idToken, localId }) {
  const read = async (path) => {
    const r = await fetch(`${documentsUrl(target)}/${path}`, { headers: { Authorization: `Bearer ${idToken}` }, signal: AbortSignal.timeout(30_000) });
    return r.ok ? (await r.json()).fields || {} : {};
  };
  const orgId = (await read(`users/${localId}`)).organizationId?.stringValue;
  return orgId ? (await read(`organizations/${orgId}`)).name?.stringValue || '' : '';
}

/** The dashboard greets the person by name only once their profile and company are stored. */
const greeted = (page, login) =>
  page.getByRole('heading', { level: 1 }).filter({ hasText: login.person.split(' ')[0] }).waitFor({ timeout: 90_000 });

export const NOT_THERE = 'The made-up company does not exist yet, or its password changed.';
export const WRONG_WORKSPACE = 'The account is not in the made-up company.';

/**
 * Signs in on a fresh page and proves the account is in its made-up company: a sign-up that was cut off
 * leaves an account whose workspace has another name. False = the sign-in service refuses the address
 * and password.
 */
export async function signInPaidCompany(page, login, target) {
  await page.goto('/login');
  await page.getByPlaceholder('Email Address').fill(login.email);
  await page.getByPlaceholder('Password').fill(login.password);
  const [answer] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('accounts:signInWithPassword') && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Sign In', exact: true }).click(),
  ]);
  const body = await answer.json().catch(() => ({}));
  if (!answer.ok()) {
    // Only this answer can mean "not there yet". A blocked or throttled sign-in must not lead to a sign-up.
    if (/^(INVALID_LOGIN_CREDENTIALS|EMAIL_NOT_FOUND)/.test(String(body?.error?.message || ''))) return false;
    throw new Error('The sign-in service refused for another reason.');
  }
  await page.waitForURL(/\/dashboard/, { timeout: 90_000 });
  await greeted(page, login);
  if ((await workspaceName(target, body)) !== login.company) throw new Error(WRONG_WORKSPACE);
  return true;
}

/**
 * Signs in, or signs the company up once when `create` is set. Returns 'signed in' or 'created'.
 * `newPage` gives a page in its own browser context, so a new account is proven by a second sign-in.
 */
export async function openPaidCompany(newPage, login, target, { create = false } = {}) {
  if (await signInPaidCompany(await newPage(), login, target)) return 'signed in';
  if (!create) throw new Error(NOT_THERE);
  const page = await newPage();
  await signUpCompany(page, { name: login.person, company: login.company, email: login.email, password: login.password });
  // Leaving earlier could cut the write of the company off.
  await greeted(page, login);
  if (!(await signInPaidCompany(await newPage(), login, target))) throw new Error('The new account does not sign in.');
  return 'created';
}
