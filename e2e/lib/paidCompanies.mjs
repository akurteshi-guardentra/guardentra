/**
 * Two made-up staging companies that stay on a paid plan, so features held to a plan can be
 * proven there while the regression account stays on Free. This file only says who they are;
 * paidCompaniesRound.mjs opens their accounts in a browser.
 * The plan itself is set by an operator outside the app (docs/PLAN_FEATURES.md, #541).
 *
 * No password is stored or printed. Each is derived from the staging admin's password (a
 * staging-e2e environment secret). If that secret changes, these two need a password reset.
 */
import { createHmac } from 'node:crypto';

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
