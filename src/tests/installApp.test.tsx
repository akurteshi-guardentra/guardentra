import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { InstallApp } from '../components/InstallApp';
import { listenForInstallPrompt } from '../lib/installApp';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15';
const as = (userAgent: string, maxTouchPoints = 0) =>
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints });
const offer = () => {
  const prompt = vi.fn(async () => {});
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt });
  act(() => { window.dispatchEvent(event); });
  return { prompt, event };
};
const button = () => screen.queryByRole('button', { name: 'Install app' });

beforeAll(() => listenForInstallPrompt());
beforeEach(() => as('Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile'));
afterEach(() => {
  act(() => { window.dispatchEvent(new Event('appinstalled')); });
  vi.unstubAllGlobals();
});

describe('Install app', () => {
  it('appears once the browser offers it, asks once, and goes away', async () => {
    const onAsk = vi.fn();
    render(<InstallApp onAsk={onAsk} />);
    expect(button()).toBeNull();
    const { prompt, event } = offer();
    expect(event.defaultPrevented).toBe(true);
    fireEvent.click(button()!);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(onAsk).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(button()).toBeNull());
  });

  it('goes away when the app was installed another way', () => {
    render(<InstallApp />);
    offer();
    expect(button()).not.toBeNull();
    act(() => { window.dispatchEvent(new Event('appinstalled')); });
    expect(button()).toBeNull();
  });

  it('explains the Share menu on an iPhone and on an iPad that calls itself a Mac', () => {
    for (const [userAgent, touch] of [[IPHONE, 5], [MAC, 5]] as const) {
      as(userAgent, touch);
      const view = render(<InstallApp />);
      expect(screen.queryByText(/Add to Home Screen/)).toBeNull();
      fireEvent.click(button()!);
      expect(screen.getByRole('status')).toHaveTextContent('Add to Home Screen');
      view.unmount();
    }
  });

  it('is absent on a Mac, and inside the installed app', () => {
    as(MAC);
    const mac = render(<InstallApp />);
    expect(button()).toBeNull();
    mac.unmount();
    as(IPHONE, 5);
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(display-mode: standalone)' }));
    render(<InstallApp />);
    expect(button()).toBeNull();
  });
});
