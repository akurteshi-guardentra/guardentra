import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const h = vi.hoisted(() => ({
  auth: { user: null as unknown, profile: null as unknown, loading: false, profileError: null as unknown },
  ready: false,
  settle: null as null | (() => void),
  whenReady: vi.fn(),
  warm: vi.fn(() => () => {}),
  signIn: vi.fn(),
  signUp: vi.fn(),
}));

vi.mock('../lib/AuthContext', () => ({ useAuth: () => h.auth }));
vi.mock('../lib/googleSignInWarmup', () => ({
  isGoogleSignInReady: () => h.ready,
  whenGoogleSignInReady: h.whenReady,
  warmGoogleSignIn: h.warm,
}));
vi.mock('../lib/firebase-utils', () => ({
  signInWithGoogle: h.signIn,
  signInWithEmail: vi.fn(),
  signUpWithEmail: h.signUp,
  resetPassword: vi.fn(),
}));

import { Login } from '../pages/Login';

const renderLogin = () =>
  render(
    <MemoryRouter>
      <Login />
    </MemoryRouter>,
  );
const googleButton = () => screen.getByRole('button', { name: 'Google' });

beforeEach(() => {
  h.auth = { user: null, profile: null, loading: false, profileError: null };
  h.ready = false;
  h.settle = null;
  h.whenReady.mockReset().mockImplementation(() => new Promise<void>((resolve) => (h.settle = resolve)));
  h.warm.mockClear();
  h.signIn.mockReset();
  h.signUp.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('Google button on the sign-in screen', () => {
  it('is enabled from the first paint where the browser needs no warm-up (desktop)', () => {
    h.ready = true;
    h.whenReady.mockResolvedValue(undefined);
    renderLogin();
    expect(googleButton()).toBeEnabled();
  });

  it('waits on phones and Safari, with the email form usable meanwhile, then enables when ready', async () => {
    renderLogin();
    expect(googleButton()).toBeDisabled();
    expect(googleButton()).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByPlaceholderText('Email Address')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Sign In' })).toBeEnabled();

    await act(async () => h.settle?.());
    expect(googleButton()).toBeEnabled();
    expect(googleButton()).toHaveAttribute('aria-busy', 'false');
  });

  it('enables when the wait ends without a loaded frame (failure or the three-second cap)', async () => {
    renderLogin();
    // whenGoogleSignInReady resolves on failure and on the cap alike; the
    // frame is still not ready.
    await act(async () => h.settle?.());
    expect(h.ready).toBe(false);
    expect(googleButton()).toBeEnabled();
  });

  it('does not start the warm-up while the session is still unknown', () => {
    h.auth = { ...h.auth, loading: true };
    renderLogin();
    expect(h.whenReady).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Google' })).toBeNull();
  });

  it('says to tap again when the popup was refused because sign-in was not ready yet', async () => {
    renderLogin();
    await act(async () => h.settle?.());
    // The attempt itself finishes loading the frame before it is refused.
    h.signIn.mockImplementation(async () => {
      h.ready = true;
      throw Object.assign(new Error('Firebase: Error (auth/popup-blocked).'), { code: 'auth/popup-blocked' });
    });
    fireEvent.click(googleButton());
    await waitFor(() =>
      expect(screen.getByText('Google sign-in was still getting ready. Tap Google again.')).toBeInTheDocument(),
    );
    expect(screen.queryByText(/allow popups/)).toBeNull();
    expect(googleButton()).toBeEnabled();
  });

  it('keeps the allow-popups message when sign-in was ready and the browser still refused', async () => {
    h.ready = true;
    h.whenReady.mockResolvedValue(undefined);
    renderLogin();
    h.signIn.mockRejectedValue(
      Object.assign(new Error('Firebase: Error (auth/popup-blocked).'), { code: 'auth/popup-blocked' }),
    );
    fireEvent.click(googleButton());
    await waitFor(() => expect(screen.getByText(/Login popup blocked/)).toBeInTheDocument());
  });

  it('starts the warm-up on pointer down and on focus as well', async () => {
    renderLogin();
    await act(async () => h.settle?.());
    fireEvent.pointerDown(googleButton());
    fireEvent.focus(googleButton());
    expect(h.warm).toHaveBeenCalledTimes(2);
  });
});

describe('sign-up link from the public pages', () => {
  it('opens the create-account form for /login?signup=1 and the sign-in form otherwise', () => {
    h.ready = true;
    h.whenReady.mockResolvedValue(undefined);
    const first = render(
      <MemoryRouter initialEntries={['/login?signup=1']}>
        <Login />
      </MemoryRouter>,
    );
    expect(screen.getByRole('button', { name: 'Create Account' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Full Name')).toBeInTheDocument();
    first.unmount();

    renderLogin();
    expect(screen.getByRole('button', { name: 'Sign In' })).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Full Name')).toBeNull();
  });

  it('asks for the company name at sign-up and passes it on', async () => {
    h.ready = true;
    h.whenReady.mockResolvedValue(undefined);
    render(
      <MemoryRouter initialEntries={['/login?signup=1']}>
        <Login />
      </MemoryRouter>,
    );
    const company = screen.getByLabelText('Company name');
    expect(company).toBeRequired();
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Dana Smith' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'dana@example.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'synthetic-pass' } });

    // Spaces only: stopped before any account is created.
    fireEvent.change(company, { target: { value: '   ' } });
    fireEvent.submit(company.closest('form')!);
    expect(await screen.findByText('Company name is required for registration')).toBeInTheDocument();
    expect(h.signUp).not.toHaveBeenCalled();

    fireEvent.change(company, { target: { value: ' Northwind Health ' } });
    fireEvent.submit(company.closest('form')!);
    await waitFor(() =>
      expect(h.signUp).toHaveBeenCalledWith('dana@example.test', 'synthetic-pass', 'Dana Smith', 'Northwind Health'),
    );
  });
});

describe('Google sign-in inside the iPhone home-screen app', () => {
  const standalone = (value: boolean) =>
    Object.defineProperty(window.navigator, 'standalone', { value, configurable: true });
  afterEach(() => { delete (window.navigator as { standalone?: boolean }).standalone; });
  const email = () => screen.getByRole('button', { name: 'Sign In' });

  it('keeps email sign-in and a second try possible while an attempt never ends', async () => {
    standalone(true);
    h.ready = true;
    h.whenReady.mockResolvedValue(undefined);
    let end: (err: unknown) => void = () => {};
    h.signIn.mockImplementationOnce(() => new Promise((_, reject) => { end = reject; }))
      .mockImplementationOnce(() => new Promise(() => {}));
    renderLogin();
    fireEvent.click(googleButton());
    expect(email()).toBeEnabled();
    fireEvent.click(googleButton());
    expect(h.signIn).toHaveBeenCalledTimes(2);
    // The second try ends the first one; that is no error to show.
    await act(async () => end(Object.assign(new Error('cancelled popup'), { code: 'auth/cancelled-popup-request' })));
    expect(screen.queryByText(/popup/i)).toBeNull();
  });

  it('locks the form during an attempt everywhere else, as before', () => {
    h.ready = true;
    h.whenReady.mockResolvedValue(undefined);
    h.signIn.mockImplementationOnce(() => new Promise(() => {}));
    renderLogin();
    fireEvent.click(googleButton());
    expect(googleButton()).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Sign In' })).toBeNull();
  });
});
