import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiKeysCard } from '../components/ApiKeysCard';
import { apiKeyDay, fetchApiKeys, parseApiKeyRows } from '../lib/publicApi/apiKeysClient';

const auth = vi.hoisted(() => ({ role: 'admin' }));
vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({ user: null, profile: { organizationId: 'org-home', role: auth.role }, loading: false }),
}));
vi.mock('../lib/authHeaders', () => ({
  authHeaders: async (extra: Record<string, string> = {}) => ({ Authorization: 'Bearer test', ...extra }),
}));

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const row = {
  id: 'a'.repeat(32), name: 'Reporting system', hint: 'Zx9Q', createdAt: '2027-01-10T10:00:00.000Z',
  expiresAt: '2028-01-10T10:00:00.000Z', revokedAt: null, lastUsedOn: null, mine: true, active: true, creatorActive: true,
};

type Call = { url: string; method: string; body: unknown };

function stubFetch(list: () => Response, post: (call: Call) => Response = () => json(200, {})) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const call = { url, method: init.method || 'GET', body: init.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    return call.method === 'GET' ? list() : post(call);
  }));
  return calls;
}

beforeEach(() => { auth.role = 'admin'; });
afterEach(() => { vi.unstubAllGlobals(); });

describe('#529 API keys card', () => {
  it('shows nothing while the server has no API, and nothing to people who are not administrators', async () => {
    const calls = stubFetch(() => json(404, { error: 'Not found' }));
    const { container, unmount } = render(<ApiKeysCard />);
    await waitFor(() => expect(calls).toHaveLength(1));
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    unmount();

    auth.role = 'member';
    const memberCalls = stubFetch(() => json(200, { keys: [row], maxActive: 5 }));
    const member = render(<ApiKeysCard />);
    expect(member.container).toBeEmptyDOMElement();
    expect(memberCalls).toEqual([]);
  });

  it('without API access in the plan: no create form, but existing keys are listed and can be revoked', async () => {
    stubFetch(() => json(200, { keys: [{ ...row, creatorActive: false }], maxActive: 5, canCreate: false }));
    render(<ApiKeysCard />);
    expect(await screen.findByTestId('api-keys-not-in-plan')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create key' })).toBeNull();
    expect(screen.getByText(/Not working: the person who created it is no longer an administrator/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revoke Reporting system' })).toBeInTheDocument();
  });

  it('creates a key, shows it once, and hides it when the person has saved it', async () => {
    let keys: unknown[] = [];
    const calls = stubFetch(
      () => json(200, { keys, maxActive: 5, canCreate: true }),
      () => { keys = [row]; return json(201, { key: 'gek_new_key_value', record: row }); },
    );
    render(<ApiKeysCard />);
    expect(await screen.findByText('No key has been created.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Give the key a name');
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);

    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Reporting system' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
    expect(await screen.findByText('gek_new_key_value')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ url: '/api/org/api-keys', body: { name: 'Reporting system' } });
    expect(await screen.findByText(/ends in Zx9Q/)).toBeInTheDocument();
    expect(screen.getByText(/not used yet/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'I have saved it' }));
    expect(screen.queryByText('gek_new_key_value')).toBeNull();
  });

  it('revokes only after a second, explicit press', async () => {
    let keys: unknown[] = [row];
    const calls = stubFetch(
      () => json(200, { keys, maxActive: 5, canCreate: true }),
      () => { keys = [{ ...row, revokedAt: '2027-01-12T00:00:00.000Z', active: false }]; return json(200, { revoked: true }); },
    );
    render(<ApiKeysCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke Reporting system' }));
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, revoke' }));
    expect(await screen.findByText(/^Revoked /)).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ url: '/api/org/api-keys/revoke', body: { keyId: row.id } });
    expect(screen.queryByRole('button', { name: 'Revoke Reporting system' })).toBeNull();
  });

  it('offers no create form when the workspace has its five working keys, and shows a server refusal', async () => {
    stubFetch(() => json(200, { keys: Array.from({ length: 5 }, (_, i) => ({ ...row, id: `${i}`.repeat(32), name: `Key ${i}` })), maxActive: 5, canCreate: true }));
    const full = render(<ApiKeysCard />);
    expect(await screen.findByText(/the most it can have/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create key' })).toBeNull();
    full.unmount();

    stubFetch(() => json(200, { keys: [], maxActive: 5, canCreate: true }), () => json(403, { error: 'Confirm your email address before creating an API key.', code: 'email_unverified' }));
    render(<ApiKeysCard />);
    fireEvent.change(await screen.findByLabelText(/Name/), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Confirm your email address');
  });
});

describe('#529 API keys client', () => {
  it('reads odd answers defensively: only an exact true is a working key', () => {
    expect(parseApiKeyRows('nope')).toEqual([]);
    expect(parseApiKeyRows([null, 5, {}, { id: 'k', active: 'true', mine: 1 }])).toEqual([
      { id: 'k', name: 'API key', hint: '', createdAt: '', expiresAt: '', revokedAt: null, lastUsedOn: null, mine: false, active: false, creatorActive: true },
    ]);
    expect(apiKeyDay('2027-01-10T23:30:00.000Z', 'en-GB')).toBe('10 Jan 2027');
    expect(apiKeyDay('2027-01-10', 'en-GB')).toBe('10 Jan 2027');
    expect(apiKeyDay('soon')).toBe('');
    expect(apiKeyDay(null)).toBe('');
  });

  it('tells the four states apart and reports a failure as a failure', async () => {
    const f = (res: Response) => (async () => res) as unknown as typeof fetch;
    expect(await fetchApiKeys(f(json(404, {})))).toEqual({ state: 'off' });
    expect(await fetchApiKeys(f(json(403, { code: 'not_admin' })))).toEqual({ state: 'not_admin' });
    expect(await fetchApiKeys(f(json(200, { keys: [row] })))).toMatchObject({ state: 'ok', maxActive: 5, canCreate: false, keys: [{ id: row.id }] });
    await expect(fetchApiKeys(f(json(503, { error: 'API keys are temporarily unavailable.' })))).rejects.toThrow('temporarily unavailable');
    await expect(fetchApiKeys(f(json(403, { error: 'Something else' })))).rejects.toThrow('Something else');
  });
});
