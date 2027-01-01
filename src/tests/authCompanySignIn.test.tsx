import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { onAuthStateChanged } from 'firebase/auth';
import { onSnapshot } from 'firebase/firestore';
import { AuthProvider, useAuth } from '../lib/AuthContext';
import { bootstrapUserProfile } from '../lib/orgBootstrap';

const h = vi.hoisted(() => ({
  enabled: true,
  complete: vi.fn(),
  authCb: null as null | ((user: unknown) => void),
  snapshots: [] as ((snap: unknown) => void | Promise<void>)[],
}));

vi.mock('../lib/orgBootstrap', () => ({
  bootstrapUserProfile: vi.fn(async () => undefined),
  inviteWorkspaceIsFull: vi.fn(async () => false),
  claimInviteSeat: vi.fn(async () => undefined),
}));
vi.mock('../lib/sso', async (original) => ({
  ...(await original<typeof import('../lib/sso')>()),
  companySignInEnabled: () => h.enabled,
  completeCompanySignIn: h.complete,
}));

const PROVIDER = 'saml.ge-00000000000000aa';
const person = (signInProvider: string) => ({
  uid: 'new-1',
  email: 'dana@acme.example',
  displayName: 'Dana',
  emailVerified: false,
  getIdTokenResult: vi.fn(async () => ({ signInProvider })),
  getIdToken: vi.fn(async () => 'token'),
});
const missing = { exists: () => false, data: () => undefined, metadata: { hasPendingWrites: false } };
const profile = {
  exists: () => true,
  data: () => ({ email: 'dana@acme.example', displayName: 'Dana', role: 'member', organizationId: 'org-acme', onboarded: true }),
  metadata: { hasPendingWrites: false },
};

function Probe() {
  const { user, profile: p, profileError, loading } = useAuth();
  if (!user) return <div>LoggedOut</div>;
  if (profileError) return <div>Error: {profileError}</div>;
  if (!p) return <div>{loading ? 'Loading' : 'NoProfile'}</div>;
  return <div>Profile org={p.organizationId} role={p.role}</div>;
}

async function start(user: unknown) {
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
  await act(async () => {
    h.authCb?.(user);
  });
}
const emit = (snap: unknown) =>
  act(async () => {
    await h.snapshots[h.snapshots.length - 1]?.(snap);
  });

beforeEach(() => {
  h.enabled = true;
  h.complete.mockReset().mockResolvedValue('joined');
  h.snapshots = [];
  vi.mocked(bootstrapUserProfile).mockClear();
  vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'guardentra-staging');
  vi.mocked(onAuthStateChanged).mockImplementation(((_auth: unknown, cb: (user: unknown) => void) => {
    h.authCb = cb;
    return vi.fn();
  }) as never);
  vi.mocked(onSnapshot).mockImplementation(((_ref: unknown, ...args: unknown[]) => {
    if (args[0] && typeof args[0] === 'object') args.shift();
    h.snapshots.push(args[0] as (snap: unknown) => void | Promise<void>);
    return vi.fn();
  }) as never);
});

describe('issue 532: a first sign-in through the company provider', () => {
  it('asks the server to place the person and never creates a workspace in the browser', async () => {
    const user = person(PROVIDER);
    await start(user);
    await emit(missing);
    expect(h.complete).toHaveBeenCalledTimes(1);
    expect(bootstrapUserProfile).not.toHaveBeenCalled();
    // A fresh token, so the rules see the confirmed address.
    expect(user.getIdToken).toHaveBeenCalledWith(true);
    // The profile the server created arrives on a fresh listener.
    expect(h.snapshots.length).toBe(2);
    await emit(profile);
    expect(screen.getByText('Profile org=org-acme role=member')).toBeTruthy();
  });

  it.each([
    ['no_seat', 'no free seat'],
    ['not_open', 'not switched on'],
    ['not_set_up', 'not set up'],
    ['other_workspace', 'not set up'],
  ])('shows why when the server says %s, and still creates no workspace', async (outcome, words) => {
    h.complete.mockResolvedValue(outcome);
    await start(person(PROVIDER));
    await emit(missing);
    expect(screen.getByText(new RegExp(`Error: .*${words}`))).toBeTruthy();
    expect(bootstrapUserProfile).not.toHaveBeenCalled();
  });

  it('retries instead of creating a workspace when the server cannot be reached', async () => {
    h.complete.mockRejectedValue(new Error('offline'));
    await start(person(PROVIDER));
    await emit(missing);
    expect(bootstrapUserProfile).not.toHaveBeenCalled();
    expect(screen.getByText('Loading')).toBeTruthy();
  });

  it('creates nothing when it cannot tell how the person signed in', async () => {
    const user = person(PROVIDER);
    user.getIdTokenResult.mockRejectedValue(new Error('offline'));
    await start(user);
    await emit(missing);
    expect(h.complete).not.toHaveBeenCalled();
    expect(bootstrapUserProfile).not.toHaveBeenCalled();
  });

  it('leaves password and Google sign-ups exactly as they were', async () => {
    for (const provider of ['password', 'google.com']) {
      vi.mocked(bootstrapUserProfile).mockClear();
      h.complete.mockClear();
      await start(person(provider));
      await emit(missing);
      expect(bootstrapUserProfile, provider).toHaveBeenCalledTimes(1);
      expect(h.complete, provider).not.toHaveBeenCalled();
    }
  });

  it('with the feature off, does not even look at how the person signed in', async () => {
    h.enabled = false;
    const user = person(PROVIDER);
    await start(user);
    await emit(missing);
    expect(user.getIdTokenResult).not.toHaveBeenCalled();
    expect(h.complete).not.toHaveBeenCalled();
    expect(bootstrapUserProfile).toHaveBeenCalledTimes(1);
  });
});
