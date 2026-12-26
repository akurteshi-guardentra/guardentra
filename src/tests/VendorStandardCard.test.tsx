import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VendorStandardCard } from '../components/VendorStandardCard';

const authState = vi.hoisted(() => ({
  profile: { organizationId: 'org-synthetic', role: 'admin' } as { organizationId?: string; role?: string },
}));

vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({ user: null, profile: authState.profile, loading: false }),
}));
vi.mock('../lib/authHeaders', () => ({
  authHeaders: async (extra: Record<string, string> = {}) => ({ ...extra, Authorization: 'Bearer t' }),
}));

type Call = { url: string; method: string; body: any };
const view = (over: Record<string, unknown> = {}) => ({
  available: true,
  aiAvailable: false,
  canEdit: true,
  version: 2,
  updatedAt: '2026-12-20T09:00:00.000Z',
  updatedByName: 'Ada Admin',
  requirements: [
    { id: 'r-mfa', text: 'All staff with access to our data use two-step sign-in.' },
    { id: 'r-breach', text: 'We are told about a security incident within 72 hours.' },
  ],
  ...over,
});

function serve(get: unknown | 'fail', post?: (body: any) => { status: number; body: unknown }) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method || 'GET';
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (method === 'GET') {
        if (get === 'fail') return { ok: false, status: 500, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => get };
      }
      const answer = post ? post(body) : { status: 200, body: {} };
      return { ok: answer.status === 200, status: answer.status, json: async () => answer.body };
    }),
  );
  return calls;
}

describe('#436 B11: Settings card "Your vendor standard"', () => {
  beforeEach(() => {
    authState.profile = { organizationId: 'org-synthetic', role: 'admin' };
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows nothing where the feature is off, and nothing when it cannot be loaded', async () => {
    for (const get of [view({ available: false, requirements: [], version: 0 }), 'fail'] as const) {
      const calls = serve(get);
      const { container, unmount } = render(<VendorStandardCard />);
      await waitFor(() => expect(calls).toHaveLength(1));
      await Promise.resolve();
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it('an administrator rewords, adds and removes, and the save carries stored ids and the version seen', async () => {
    const calls = serve(view(), (body) => ({
      status: 200,
      body: { changed: true, standard: view({ version: 3, requirements: [{ id: 'r-mfa', text: body.requirements[0].text }, { id: 'new', text: body.requirements[1].text }] }) },
    }));
    render(<VendorStandardCard />);
    const first = await screen.findByLabelText('Requirement 1');
    expect(screen.getByTestId('vendor-standard-version')).toHaveTextContent('Version 2, last changed by Ada Admin');
    const saveButton = screen.getByRole('button', { name: 'Save standard' });
    expect(saveButton).toBeDisabled();

    fireEvent.change(first, { target: { value: 'All staff use two-step sign-in with a hardware key.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove requirement 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add a requirement' }));
    fireEvent.change(screen.getByLabelText('Requirement 2'), { target: { value: 'Backups are tested every year.' } });
    expect(saveButton).toBeEnabled();
    fireEvent.click(saveButton);

    await screen.findByText('Saved as version 3. Reviewers see it when they review a vendor’s answers.');
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.url).toBe('/api/org/standard');
    expect(post.body).toEqual({
      expectedVersion: 2,
      requirements: [
        { id: 'r-mfa', text: 'All staff use two-step sign-in with a hardware key.' },
        { text: 'Backups are tested every year.' },
      ],
    });
    expect(screen.getByRole('button', { name: 'Save standard' })).toBeDisabled();
  });

  it('an edit that only adds spaces is not a change, and an unchanged save does not claim a new version', async () => {
    const calls = serve(view(), () => ({ status: 200, body: { changed: false, standard: view() } }));
    render(<VendorStandardCard />);
    const first = (await screen.findByLabelText('Requirement 1')) as HTMLTextAreaElement;
    const saveButton = screen.getByRole('button', { name: 'Save standard' });
    fireEvent.change(first, { target: { value: first.value.replace(' ', '   ') } });
    expect(saveButton).toBeDisabled();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('offers examples for an empty standard and says the AI note only where the AI is on', async () => {
    serve(view({ version: 0, requirements: [], updatedAt: '', updatedByName: '', aiAvailable: true }));
    render(<VendorStandardCard />);
    expect(await screen.findByTestId('vendor-standard-empty')).toHaveTextContent('No requirements yet');
    expect(screen.queryByTestId('vendor-standard-version')).toBeNull();
    expect(screen.getByTestId('vendor-standard-ai-note')).toHaveTextContent('sent to our AI provider, Google');
    fireEvent.click(screen.getByRole('button', { name: /Our data is encrypted when stored and when sent\./ }));
    expect(screen.getByLabelText('Requirement 1')).toHaveValue('Our data is encrypted when stored and when sent.');
  });

  it('a member reads the standard and cannot change it', async () => {
    authState.profile = { organizationId: 'org-synthetic', role: 'member' };
    serve(view({ canEdit: false }));
    render(<VendorStandardCard />);
    expect(await screen.findByText('We are told about a security incident within 72 hours.')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save standard' })).toBeNull();
    expect(screen.getByText('Only organization admins can change the vendor standard.')).toBeInTheDocument();
    expect(screen.queryByTestId('vendor-standard-ai-note')).toBeNull();
  });

  it('shows the server’s reason when a requirement is refused, and the newer standard when someone else saved first', async () => {
    let answer: { status: number; body: unknown } = { status: 400, body: { error: 'Requirement 1 is too short to judge a vendor against. Write a full sentence.' } };
    serve(view(), () => answer);
    render(<VendorStandardCard />);
    const first = await screen.findByLabelText('Requirement 1');
    fireEvent.change(first, { target: { value: 'MFA' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save standard' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Requirement 1 is too short');
    expect(screen.getByLabelText('Requirement 1')).toHaveValue('MFA');

    answer = {
      status: 409,
      body: { error: 'Someone else changed the standard while you were editing.', code: 'conflict', standard: view({ version: 7, requirements: [{ id: 'r-x', text: 'Their newer requirement stands here.' }] }) },
    };
    fireEvent.click(screen.getByRole('button', { name: 'Save standard' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Someone else changed the standard'));
    expect(screen.getByLabelText('Requirement 1')).toHaveValue('Their newer requirement stands here.');
    expect(screen.getByTestId('vendor-standard-version')).toHaveTextContent('Version 7');
  });
});
