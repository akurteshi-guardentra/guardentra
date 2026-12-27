import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const h = vi.hoisted(() => ({
  auth: { user: null as unknown, profile: null as unknown, loading: false, profileError: null as unknown },
  signInEmail: vi.fn(),
  signInGoogle: vi.fn(),
  signUp: vi.fn(),
  resolverFor: vi.fn(),
  hasAuthenticator: vi.fn(),
  finish: vi.fn(),
}));

vi.mock('../lib/AuthContext', () => ({ useAuth: () => h.auth }));
vi.mock('../lib/googleSignInWarmup', () => ({
  isGoogleSignInReady: () => true,
  whenGoogleSignInReady: () => Promise.resolve(),
  warmGoogleSignIn: () => () => {},
}));
vi.mock('../lib/firebase-utils', () => ({
  signInWithGoogle: h.signInGoogle,
  signInWithEmail: h.signInEmail,
  signUpWithEmail: h.signUp,
  resetPassword: vi.fn(),
}));
vi.mock('../lib/twoStep', async (original) => ({
  ...(await original<typeof import('../lib/twoStep')>()),
  twoStepResolverFor: h.resolverFor,
  resolverHasAuthenticator: h.hasAuthenticator,
  finishTwoStepSignIn: h.finish,
}));

import { Login } from '../pages/Login';

const renderLogin = (path = '/login') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Login />
    </MemoryRouter>,
  );
const resolver = { hints: [{ factorId: 'totp', uid: 'f1' }] };

async function signInNeedingCode() {
  h.signInEmail.mockRejectedValue({ code: 'auth/multi-factor-auth-required' });
  h.resolverFor.mockReturnValue(resolver);
  renderLogin();
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'dana@example.test' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'short1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
  return screen.findByLabelText('Code from your authenticator app');
}

beforeEach(() => {
  h.auth = { user: null, profile: null, loading: false, profileError: null };
  h.signInEmail.mockReset();
  h.signInGoogle.mockReset();
  h.signUp.mockReset().mockResolvedValue(undefined);
  h.resolverFor.mockReset().mockReturnValue(null);
  h.hasAuthenticator.mockReset().mockReturnValue(true);
  h.finish.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('sign-in: password length and the second step', () => {
  it('an existing short password can still sign in; the minimum is for new passwords only', async () => {
    h.signInEmail.mockResolvedValue({});
    renderLogin();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'dana@example.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'short1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    await waitFor(() => expect(h.signInEmail).toHaveBeenCalledWith('dana@example.test', 'short1'));
  });

  it('sign-up refuses a password under 12 characters before creating anything', async () => {
    renderLogin('/login?signup=1');
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Dana Smith' } });
    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Northwind' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'dana@example.test' } });
    const password = screen.getByLabelText('Password');
    fireEvent.change(password, { target: { value: 'elevenchars' } });
    fireEvent.submit(password.closest('form')!);
    expect(await screen.findByText('Choose a password with at least 12 characters.')).toBeInTheDocument();
    expect(h.signUp).not.toHaveBeenCalled();
    fireEvent.change(password, { target: { value: 'twelve chars' } });
    fireEvent.submit(password.closest('form')!);
    await waitFor(() => expect(h.signUp).toHaveBeenCalled());
  });

  it('asks for the authenticator code when the account has a second step, and finishes with it', async () => {
    const input = await signInNeedingCode();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(input, { target: { value: '12345' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('Type the six-digit code from your authenticator app.')).toBeInTheDocument();
    expect(h.finish).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '123 456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(h.finish).toHaveBeenCalledWith(resolver, '123456'));
  });

  it('a wrong code keeps the prompt open with a plain message', async () => {
    const input = await signInNeedingCode();
    h.finish.mockRejectedValue({ code: 'auth/invalid-verification-code' });
    fireEvent.change(input, { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('That code is not right. Check the app and type the current code.')).toBeInTheDocument();
    expect(screen.getByLabelText('Code from your authenticator app')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back to sign in' }));
    expect(screen.queryByLabelText('Code from your authenticator app')).toBeNull();
  });

  it('says so when the second step is of a kind this page cannot handle', async () => {
    h.signInEmail.mockRejectedValue({ code: 'auth/multi-factor-auth-required' });
    h.resolverFor.mockReturnValue({ hints: [{ factorId: 'phone', uid: 'p1' }] });
    h.hasAuthenticator.mockReturnValue(false);
    renderLogin();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'dana@example.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'short1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    expect(await screen.findByText(/needs a second sign-in step that this page does not support/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Code from your authenticator app')).toBeNull();
  });
  it('a Google sign-in on an account with a second step also asks for the code', async () => {
    h.signInGoogle.mockRejectedValue({ code: 'auth/multi-factor-auth-required' });
    h.resolverFor.mockReturnValue(resolver);
    renderLogin();
    fireEvent.click(screen.getByRole('button', { name: /Google/ }));
    fireEvent.change(await screen.findByLabelText('Code from your authenticator app'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(h.finish).toHaveBeenCalledWith(resolver, '123456'));
  });

  it('hides the other ways to sign in while the code is asked for', async () => {
    await signInNeedingCode();
    // jsdom loads no stylesheet, so check the class that hides them.
    const others = screen.getByTestId('other-sign-in-options');
    expect(others.className).toBe('hidden');
    expect(others.contains(screen.getByRole('button', { name: /Google/ }))).toBe(true);
    expect(others.contains(screen.getByRole('button', { name: 'Create one' }))).toBe(true);
  });

  it('an expired pending sign-in goes back to the sign-in form with a clear message', async () => {
    const input = await signInNeedingCode();
    h.finish.mockRejectedValue({ code: 'auth/invalid-multi-factor-session' });
    fireEvent.change(input, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/Sign in again and type the current code/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByLabelText('Code from your authenticator app')).toBeNull());
    expect(screen.getByTestId('other-sign-in-options').className).not.toBe('hidden');
  });

  it('in the iPhone home-screen app, a Google attempt that fails late does not disturb the code step', async () => {
    Object.defineProperty(window.navigator, 'standalone', { value: true, configurable: true });
    try {
      let failLate: (err: unknown) => void = () => {};
      h.signInGoogle.mockImplementation(() => new Promise((_, reject) => { failLate = reject; }));
      h.signInEmail.mockRejectedValue({ code: 'auth/multi-factor-auth-required' });
      h.resolverFor.mockReturnValue(resolver);
      renderLogin();
      fireEvent.click(await screen.findByRole('button', { name: 'Google' }));
      fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'dana@example.test' } });
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'short1' } });
      fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
      const code = await screen.findByLabelText('Code from your authenticator app');
      fireEvent.change(code, { target: { value: '123456' } });
      h.resolverFor.mockClear();
      await act(async () => failLate({ code: 'auth/multi-factor-auth-required', message: 'late' }));
      expect(h.resolverFor).not.toHaveBeenCalled();
      expect(screen.getByLabelText('Code from your authenticator app')).toHaveValue('123456');
      expect(screen.queryByText('late')).toBeNull();
    } finally {
      delete (window.navigator as { standalone?: boolean }).standalone;
    }
  });
});
