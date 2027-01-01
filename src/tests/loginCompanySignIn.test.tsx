import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const h = vi.hoisted(() => ({
  enabled: true,
  find: vi.fn(),
  signIn: vi.fn(),
  resolverFor: vi.fn(),
}));

vi.mock('../lib/AuthContext', () => ({ useAuth: () => ({ user: null, profile: null, loading: false, profileError: null }) }));
vi.mock('../lib/googleSignInWarmup', () => ({
  isGoogleSignInReady: () => true,
  whenGoogleSignInReady: () => Promise.resolve(),
  warmGoogleSignIn: () => () => {},
}));
vi.mock('../lib/firebase-utils', () => ({
  signInWithGoogle: vi.fn(),
  signInWithEmail: vi.fn(),
  signUpWithEmail: vi.fn(),
  resetPassword: vi.fn(),
}));
vi.mock('../lib/twoStep', async (original) => ({
  ...(await original<typeof import('../lib/twoStep')>()),
  twoStepResolverFor: h.resolverFor,
  resolverHasAuthenticator: () => true,
}));
vi.mock('../lib/sso', async (original) => ({
  ...(await original<typeof import('../lib/sso')>()),
  companySignInEnabled: () => h.enabled,
  findCompanySignIn: h.find,
  signInWithCompany: h.signIn,
}));

import { Login } from '../pages/Login';

const PROVIDER = 'saml.ge-00000000000000aa';
const renderLogin = (path = '/login') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Login />
    </MemoryRouter>,
  );
const typeEmail = (value: string) => fireEvent.change(screen.getByLabelText('Email'), { target: { value } });
const findButton = () => screen.getByRole('button', { name: 'Company sign-in (SSO)' });

beforeEach(() => {
  h.enabled = true;
  h.find.mockReset().mockResolvedValue(PROVIDER);
  h.signIn.mockReset().mockResolvedValue(undefined);
  h.resolverFor.mockReset().mockReturnValue(null);
});

describe('issue 532: company sign-in on the sign-in page', () => {
  it('is not on the page while the feature is off', () => {
    h.enabled = false;
    renderLogin();
    expect(screen.queryByRole('button', { name: 'Company sign-in (SSO)' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign In' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Google' })).toBeTruthy();
  });

  it('is not offered while creating an account', () => {
    renderLogin('/login?signup=1');
    expect(screen.queryByRole('button', { name: 'Company sign-in (SSO)' })).toBeNull();
  });

  it('asks for the work email first and looks nothing up without one', async () => {
    renderLogin();
    fireEvent.click(findButton());
    expect((await screen.findByRole('alert')).textContent).toContain('Type your work email above first.');
    typeEmail('not-an-address');
    fireEvent.click(findButton());
    expect(h.find).not.toHaveBeenCalled();
  });

  it('says so when the company has none, and keeps password and Google usable', async () => {
    h.find.mockResolvedValue(null);
    renderLogin();
    typeEmail('dana@acme.example');
    fireEvent.click(findButton());
    expect((await screen.findByRole('alert')).textContent).toContain('Company sign-in is not set up for this address.');
    expect(h.find).toHaveBeenCalledWith('dana@acme.example');
    expect(screen.queryByTestId('company-sign-in')).toBeNull();
    expect((screen.getByRole('button', { name: 'Sign In' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('opens the company window only on a second click, straight from that click', async () => {
    renderLogin();
    typeEmail(' dana@acme.example ');
    fireEvent.click(findButton());
    const go = await screen.findByRole('button', { name: 'Continue to company sign-in' });
    expect(h.signIn).not.toHaveBeenCalled();
    fireEvent.click(go);
    // Called in the same turn as the click: nothing is awaited before the window opens.
    expect(h.signIn).toHaveBeenCalledWith(PROVIDER);
    await waitFor(() => expect((go as HTMLButtonElement).disabled).toBe(false));
  });

  it('forgets what it found when the address changes', async () => {
    renderLogin();
    typeEmail('dana@acme.example');
    fireEvent.click(findButton());
    await screen.findByRole('button', { name: 'Continue to company sign-in' });
    typeEmail('dana@other.example');
    expect(screen.queryByRole('button', { name: 'Continue to company sign-in' })).toBeNull();
    expect(findButton()).toBeTruthy();
  });

  it('tells a person with an existing account how to connect it', async () => {
    h.signIn.mockRejectedValue({ code: 'auth/account-exists-with-different-credential' });
    renderLogin();
    typeEmail('dana@acme.example');
    fireEvent.click(findButton());
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to company sign-in' }));
    expect((await screen.findByRole('alert')).textContent).toContain('then connect company sign-in under Settings');
  });

  it('says nothing when the person closes the window', async () => {
    h.signIn.mockRejectedValue({ code: 'auth/popup-closed-by-user' });
    renderLogin();
    typeEmail('dana@acme.example');
    fireEvent.click(findButton());
    const go = await screen.findByRole('button', { name: 'Continue to company sign-in' });
    fireEvent.click(go);
    await waitFor(() => expect((go as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('asks for the authenticator code when the account has two-step sign-in', async () => {
    h.signIn.mockRejectedValue({ code: 'auth/multi-factor-auth-required' });
    h.resolverFor.mockReturnValue({ hints: [{ factorId: 'totp', uid: 'f1' }] });
    renderLogin();
    typeEmail('dana@acme.example');
    fireEvent.click(findButton());
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to company sign-in' }));
    expect(await screen.findByLabelText('Code from your authenticator app')).toBeTruthy();
  });
});
