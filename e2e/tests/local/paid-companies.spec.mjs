import { expect, test } from '@playwright/test';
import { emulatorSignIn, getDocFields } from '../../lib/emulatorAdmin.mjs';
import { paidCompanyLogin } from '../../lib/paidCompanies.mjs';
import { WRONG_WORKSPACE, openPaidCompany } from '../../lib/paidCompaniesRound.mjs';
import { resolveTarget } from '../../lib/targets.mjs';

// Runs only against the app on the Firebase emulators (scripts/run-local-browser-tests.mjs).
const target = resolveTarget();
test.skip(target.name !== 'emulator', 'emulator-flows runs only against E2E_TARGET=emulator');

test('a made-up paid company is created once, only when asked, and signs in again', async ({ browser }) => {
  // One mailbox per run, so a repeat of this test starts without the account.
  const login = paidCompanyLogin('partner', { adminEmail: `paid-${Date.now().toString(36)}@example.test`, adminPassword: 'Synthetic-Pass-123!' });
  const contexts = [];
  const newPage = async () => {
    const context = await browser.newContext({ baseURL: target.baseURL });
    contexts.push(context);
    await context.addInitScript(() => localStorage.setItem('guardentra_guide_seen', 'true'));
    return context.newPage();
  };
  try {
    await expect(openPaidCompany(newPage, login, target)).rejects.toThrow('does not exist yet');
    await expect(emulatorSignIn(login.email, login.password)).rejects.toThrow(/sign-in failed/);

    expect(await openPaidCompany(newPage, login, target, { create: true })).toBe('created');
    const { uid } = await emulatorSignIn(login.email, login.password);
    const { organizationId } = await getDocFields(`users/${uid}`);
    // What the operator's scripts look for: the exact name on the sign-up plan.
    expect(await getDocFields(`organizations/${organizationId}`)).toMatchObject({
      name: 'E2E Paid Partner', planId: 'starter', vendorCap: 25, seatCap: 3, subscriptionStatus: 'none',
    });

    expect(await openPaidCompany(newPage, login, target, { create: true })).toBe('signed in');

    // A sign-up that was cut off leaves an account in a workspace of another name: that must not pass.
    await expect(openPaidCompany(newPage, { ...login, company: 'E2E Paid Enterprise' }, target)).rejects.toThrow(WRONG_WORKSPACE);
  } finally {
    for (const context of contexts) await context.close();
  }
});
