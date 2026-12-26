import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiFileReadingCard } from '../components/AiFileReadingCard';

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

describe('#437: Settings card for AI reading of uploaded files', () => {
  beforeEach(() => {
    authState.profile = { organizationId: 'org-synthetic', role: 'admin' };
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows nothing where the deployment does not read files, and nothing when the state cannot be loaded', async () => {
    for (const state of [{ available: false, enabled: false }, { available: false, enabled: true }, 'fail'] as const) {
      const calls = serve(state);
      const { container, unmount } = render(<AiFileReadingCard />);
      await waitFor(() => expect(calls).toHaveLength(1));
      await Promise.resolve();
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it('is off until an administrator turns it on, and says what is sent in each state', async () => {
    const calls = serve({ available: true, enabled: false });
    render(<AiFileReadingCard />);
    const state = await screen.findByTestId('ai-file-reading-state');
    expect(state).toHaveTextContent('Off.');
    expect(state).toHaveTextContent('sends no text from the vendor’s uploaded files');
    // What the provider does with the content is said on the card where the choice is made.
    const provider = screen.getByTestId('ai-file-reading-provider');
    expect(provider).toHaveTextContent('Our AI provider is Google (Gemini API).');
    expect(provider).toHaveTextContent('keeps a copy for up to 55 days');
    expect(provider).toHaveTextContent('any country where Google or its agents operate facilities');

    fireEvent.click(screen.getByRole('button', { name: 'Turn on file reading' }));
    await waitFor(() => expect(screen.getByTestId('ai-file-reading-state')).toHaveTextContent('On.'));
    expect(calls[1]).toEqual({ url: '/api/org/settings', method: 'POST', body: { aiFileReading: true } });
    expect(screen.getByRole('status')).toHaveTextContent('AI reviews can now read uploaded files.');

    fireEvent.click(screen.getByRole('button', { name: 'Turn off file reading' }));
    await waitFor(() => expect(screen.getByTestId('ai-file-reading-state')).toHaveTextContent('Off.'));
    expect(calls[2].body).toEqual({ aiFileReading: false });
  });

  it('keeps the shown state when the save is refused', async () => {
    serve({ available: true, enabled: false }, 403);
    render(<AiFileReadingCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on file reading' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Only an admin');
    expect(screen.getByTestId('ai-file-reading-state')).toHaveTextContent('Off.');
  });

  it('a member sees the state and cannot change it', async () => {
    authState.profile = { organizationId: 'org-synthetic', role: 'member' };
    const calls = serve({ available: true, enabled: true });
    render(<AiFileReadingCard />);
    const button = await screen.findByRole('button', { name: 'Turn off file reading' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(calls).toHaveLength(1);
    expect(screen.getByText('Only organization admins can change this setting.')).toBeInTheDocument();
  });
});
