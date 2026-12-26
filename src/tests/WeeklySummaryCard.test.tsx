import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WeeklySummaryCard } from '../components/WeeklySummaryCard';

const authState = vi.hoisted(() => ({
  profile: { organizationId: 'org-synthetic', role: 'admin' } as { organizationId?: string; role?: string },
}));

vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({ user: null, profile: authState.profile, loading: false }),
}));

vi.mock('../lib/authHeaders', () => ({
  authHeaders: async (extra: Record<string, string> = {}) => ({ ...extra, Authorization: 'Bearer t' }),
}));

type Call = { url: string; method: string; body: unknown };

function serve(state: { available: boolean; enabled: boolean } | 'fail', saveStatus = 200) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method || 'GET';
      calls.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : undefined });
      if (method === 'GET') {
        if (state === 'fail') return { ok: false, status: 500, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => state };
      }
      return { ok: saveStatus === 200, status: saveStatus, json: async () => ({ error: 'refused' }) };
    }),
  );
  return calls;
}

describe('#436 B9: Settings card for the weekly summary email', () => {
  beforeEach(() => {
    authState.profile = { organizationId: 'org-synthetic', role: 'admin' };
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows nothing where the deployment sends no weekly summary, and nothing when the state cannot be loaded', async () => {
    for (const state of [{ available: false, enabled: false }, { available: false, enabled: true }, 'fail'] as const) {
      const calls = serve(state);
      const { container, unmount } = render(<WeeklySummaryCard />);
      await waitFor(() => expect(calls).toHaveLength(1));
      await Promise.resolve();
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it('is on until an administrator turns it off, and can be turned on again', async () => {
    const calls = serve({ available: true, enabled: true });
    render(<WeeklySummaryCard />);
    const state = await screen.findByTestId('weekly-summary-state');
    expect(calls[0]).toEqual({ url: '/api/org/settings/weekly-summary', method: 'GET', body: undefined });
    expect(state).toHaveTextContent('On.');
    expect(state).toHaveTextContent('In a week with nothing to report, no email is sent.');

    fireEvent.click(screen.getByRole('button', { name: 'Turn off the weekly summary' }));
    await waitFor(() => expect(screen.getByTestId('weekly-summary-state')).toHaveTextContent('Off.'));
    expect(calls[1]).toEqual({ url: '/api/org/settings', method: 'POST', body: { weeklySummaryEmail: false } });
    expect(screen.getByRole('status')).toHaveTextContent('The weekly summary email is off.');

    fireEvent.click(screen.getByRole('button', { name: 'Turn on the weekly summary' }));
    await waitFor(() => expect(screen.getByTestId('weekly-summary-state')).toHaveTextContent('On.'));
    expect(calls[2].body).toEqual({ weeklySummaryEmail: true });
  });

  it('keeps the shown state when the save is refused', async () => {
    serve({ available: true, enabled: true }, 403);
    render(<WeeklySummaryCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off the weekly summary' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Only an admin');
    expect(screen.getByTestId('weekly-summary-state')).toHaveTextContent('On.');
  });

  it('a member sees the state and cannot change it', async () => {
    authState.profile = { organizationId: 'org-synthetic', role: 'member' };
    const calls = serve({ available: true, enabled: true });
    render(<WeeklySummaryCard />);
    const button = await screen.findByRole('button', { name: 'Turn off the weekly summary' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(calls).toHaveLength(1);
    expect(screen.getByText('Only admins of this workspace can change this setting.')).toBeInTheDocument();
  });
});
