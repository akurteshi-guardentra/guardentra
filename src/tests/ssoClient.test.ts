import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { linkWithPopup, SAMLAuthProvider, signInWithPopup } from 'firebase/auth';

vi.mock('../lib/authHeaders', () => ({ authHeaders: async (extra: Record<string, string> = {}) => ({ ...extra, Authorization: 'Bearer t' }) }));
vi.mock('../firebase', () => ({ auth: { currentUser: { uid: 'u1', providerData: [] } }, db: {} }));

import {
  companySignInErrorMessage,
  companySignInProfileMessage,
  completeCompanySignIn,
  connectCompanySignIn,
  findCompanySignIn,
  hasCompanySignIn,
  isCompanyProviderId,
  isCompanySignInSession,
  signInWithCompany,
} from '../lib/sso';

const PROVIDER = 'saml.ge-00000000000000aa';
const answer = (status: number, body: unknown) =>
  vi.fn(async () => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response);

beforeEach(() => {
  vi.mocked(signInWithPopup).mockReset();
  vi.mocked(linkWithPopup).mockReset();
  vi.mocked(SAMLAuthProvider).mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe('issue 532: company sign-in in the browser', () => {
  it('recognises only provider entries this application made', () => {
    expect(isCompanyProviderId(PROVIDER)).toBe(true);
    for (const other of ['google.com', 'password', 'saml.other', 'oidc.ge-00000000000000aa', `${PROVIDER}0`, null, 1]) {
      expect(isCompanyProviderId(other), String(other)).toBe(false);
    }
  });

  it('reads from the session how the person signed in', async () => {
    const session = (signInProvider: unknown) => ({ getIdTokenResult: async () => ({ signInProvider }) }) as never;
    expect(await isCompanySignInSession(session(PROVIDER))).toBe(true);
    expect(await isCompanySignInSession(session('password'))).toBe(false);
    expect(await isCompanySignInSession(session('google.com'))).toBe(false);
    // Not knowing is never "no": the caller would create a new workspace for a company person.
    await expect(isCompanySignInSession({ getIdTokenResult: async () => { throw new Error('offline'); } } as never)).rejects.toThrow('offline');
  });

  it('finds the entry for an address, and nothing where the server names none or is switched off', async () => {
    vi.stubGlobal('fetch', answer(200, { available: true, providerId: PROVIDER }));
    expect(await findCompanySignIn('dana@acme.example')).toBe(PROVIDER);
    expect(fetch).toHaveBeenCalledWith('/api/sso/discover', expect.objectContaining({ method: 'POST', body: JSON.stringify({ email: 'dana@acme.example' }) }));
    vi.stubGlobal('fetch', answer(200, { available: false }));
    expect(await findCompanySignIn('dana@acme.example')).toBeNull();
    // An entry this application did not make is never opened.
    vi.stubGlobal('fetch', answer(200, { available: true, providerId: 'saml.attacker' }));
    expect(await findCompanySignIn('dana@acme.example')).toBeNull();
    vi.stubGlobal('fetch', answer(404, { error: 'Not found' }));
    expect(await findCompanySignIn('dana@acme.example')).toBeNull();
    vi.stubGlobal('fetch', answer(429, {}));
    await expect(findCompanySignIn('dana@acme.example')).rejects.toThrow('Try again');
  });

  it('opens the window only for an entry of ours', async () => {
    await signInWithCompany(PROVIDER);
    expect(SAMLAuthProvider).toHaveBeenCalledWith(PROVIDER);
    expect(signInWithPopup).toHaveBeenCalledTimes(1);
    await expect(signInWithCompany('google.com')).rejects.toThrow();
    await expect(connectCompanySignIn('saml.attacker')).rejects.toThrow();
    expect(signInWithPopup).toHaveBeenCalledTimes(1);
    await connectCompanySignIn(PROVIDER);
    expect(linkWithPopup).toHaveBeenCalledWith(expect.objectContaining({ uid: 'u1' }), expect.anything());
  });

  it('knows whether the account already has it', () => {
    expect(hasCompanySignIn({ providerData: [{ providerId: 'password' }, { providerId: PROVIDER }] } as never, PROVIDER)).toBe(true);
    expect(hasCompanySignIn({ providerData: [{ providerId: 'password' }] } as never, PROVIDER)).toBe(false);
    expect(hasCompanySignIn(null, PROVIDER)).toBe(false);
    expect(hasCompanySignIn({ providerData: [{ providerId: PROVIDER }] } as never, null)).toBe(false);
  });

  it('passes on what the server decided, and throws when it could not be asked', async () => {
    for (const [status, outcome] of [[200, 'joined'], [200, 'member'], [409, 'no_seat'], [403, 'not_open'], [403, 'not_set_up'], [403, 'other_workspace']] as const) {
      vi.stubGlobal('fetch', answer(status, { outcome }));
      expect(await completeCompanySignIn()).toBe(outcome);
    }
    vi.stubGlobal('fetch', answer(404, { error: 'Not found' }));
    expect(await completeCompanySignIn()).toBe('not_set_up');
    vi.stubGlobal('fetch', answer(500, { error: 'x' }));
    await expect(completeCompanySignIn()).rejects.toThrow();
    vi.stubGlobal('fetch', answer(200, { outcome: 'admin' }));
    await expect(completeCompanySignIn()).rejects.toThrow();
  });

  it('has a plain sentence for every refusal and none for success', () => {
    expect(companySignInProfileMessage('joined')).toBeNull();
    expect(companySignInProfileMessage('member')).toBeNull();
    expect(companySignInProfileMessage('no_seat')).toContain('no free seat');
    expect(companySignInProfileMessage('not_open')).toContain('not switched on');
    expect(companySignInProfileMessage('not_set_up')).toContain('not set up');
    expect(companySignInProfileMessage('other_workspace')).toContain('not set up');
    expect(companySignInErrorMessage({ code: 'auth/popup-closed-by-user' })).toBeNull();
    expect(companySignInErrorMessage({ code: 'auth/popup-blocked' })).toContain('pop-ups');
    expect(companySignInErrorMessage({ code: 'auth/operation-not-allowed' })).toContain('switched off');
    expect(companySignInErrorMessage(new Error('internal detail'))).not.toContain('internal detail');
  });
});
