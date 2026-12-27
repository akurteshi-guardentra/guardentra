import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  user: null as unknown,
  factors: [] as unknown[],
  start: vi.fn(),
  finishSetup: vi.fn(),
  remove: vi.fn(),
}));

vi.mock('../firebase', () => ({
  auth: {
    get currentUser() {
      return h.user;
    },
  },
}));
vi.mock('../lib/twoStep', async (original) => ({
  ...(await original<typeof import('../lib/twoStep')>()),
  authenticatorFactors: () => [...h.factors],
  startTwoStepSetup: h.start,
  finishTwoStepSetup: h.finishSetup,
  removeTwoStep: h.remove,
}));

import { TwoStepSignInCard } from '../components/TwoStepSignInCard';

const setup = { secret: {}, key: 'ABCD EFGH', uri: 'otpauth://totp/x' };
const factor = { uid: 'f1', factorId: 'totp' };

beforeEach(() => {
  h.user = { emailVerified: true, providerData: [{ providerId: 'password' }] };
  h.factors = [];
  h.start.mockReset().mockResolvedValue(setup);
  h.finishSetup.mockReset().mockImplementation(async () => {
    h.factors = [factor];
  });
  h.remove.mockReset().mockImplementation(async () => {
    h.factors = [];
  });
});

async function beginSetup() {
  render(<TwoStepSignInCard />);
  fireEvent.click(screen.getByRole('button', { name: 'Set up an authenticator app' }));
  return screen.findByLabelText(/Type the six-digit code/);
}

describe('Settings: two-step sign-in card', () => {
  it('shows nothing when nobody is signed in', () => {
    h.user = null;
    const { container } = render(<TwoStepSignInCard />);
    expect(container.innerHTML).toBe('');
  });

  it('sets up an authenticator app: shows the key, takes the code, then says it is on', async () => {
    const input = await beginSetup();
    expect(screen.getByText('ABCD EFGH')).toBeTruthy();
    fireEvent.change(input, { target: { value: '123 456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(h.finishSetup).toHaveBeenCalledWith(h.user, setup, '123456'));
    expect(await screen.findByText('Two-step sign-in is on for your account.')).toBeTruthy();
    expect(screen.queryByText('ABCD EFGH')).toBeNull();
  });

  it('draws the setup address as a QR code in the page, and removes it on cancel', async () => {
    await beginSetup();
    const code = await screen.findByRole('img', { name: /QR code to set up two-step sign-in/ });
    expect(code.tagName.toLowerCase()).toBe('svg');
    expect(document.querySelector('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('img', { name: /QR code/ })).toBeNull());
  });

  it('does not call Firebase for a code that is not six digits', async () => {
    const input = await beginSetup();
    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(await screen.findByText('Type the six-digit code from the app.')).toBeTruthy();
    expect(h.finishSetup).not.toHaveBeenCalled();
  });

  it('a wrong code keeps the setup open with a plain message', async () => {
    h.finishSetup.mockRejectedValue({ code: 'auth/invalid-verification-code' });
    const input = await beginSetup();
    fireEvent.change(input, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(await screen.findByText(/That code is not right/)).toBeTruthy();
    expect(screen.getByText('ABCD EFGH')).toBeTruthy();
  });

  it('cancel removes the setup key from the page', async () => {
    await beginSetup();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('ABCD EFGH')).toBeNull());
    expect(screen.getByText('Two-step sign-in is off for your account.')).toBeTruthy();
  });

  it('turning it off asks once more, then removes every authenticator', async () => {
    h.factors = [factor];
    render(<TwoStepSignInCard />);
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    expect(h.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button', { name: 'Turn off' })[0]);
    await waitFor(() => expect(h.remove).toHaveBeenCalledWith(h.user, factor));
    expect(await screen.findByText('Two-step sign-in is off for your account.')).toBeTruthy();
  });

  it('turning it off after a long session asks the person to sign in again and stays on', async () => {
    h.factors = [factor];
    h.remove.mockRejectedValue({ code: 'auth/requires-recent-login' });
    render(<TwoStepSignInCard />);
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Turn off' })[0]);
    expect(await screen.findByText(/sign out, sign in again/)).toBeTruthy();
    expect(screen.getByText('Two-step sign-in is on for your account.')).toBeTruthy();
  });
});
