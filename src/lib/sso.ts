import { linkWithPopup, SAMLAuthProvider, signInWithPopup, type User } from 'firebase/auth';
import { auth } from '../firebase';
import { authHeaders } from './authHeaders';
import { FEATURES } from './featureFlags';

/**
 * Company sign-in (single sign-on, issue 532): what the browser does.
 *
 * The browser never decides which workspace a person belongs to. It opens the
 * company's sign-in window and then asks the server, which reads the verified
 * session and creates the member itself.
 */

export const companySignInEnabled = (): boolean => FEATURES.sso;

const PROVIDER_ID = /^saml\.ge-[0-9a-f]{16}$/;

export function isCompanyProviderId(value: unknown): value is string {
  return typeof value === 'string' && PROVIDER_ID.test(value);
}

/** Whether this session was opened through a company's sign-in provider. */
export async function isCompanySignInSession(user: Pick<User, 'getIdTokenResult'>): Promise<boolean> {
  // An error is passed on. Answering "no" here would let the caller create a new
  // workspace for a person who came through their company's provider.
  return isCompanyProviderId((await user.getIdTokenResult()).signInProvider);
}

/** The provider entry for this address's domain, or null when the company has none switched on. */
export async function findCompanySignIn(email: string): Promise<string | null> {
  const response = await fetch('/api/sso/discover', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('Company sign-in could not be looked up. Try again.');
  const body = (await response.json().catch(() => ({}))) as { available?: unknown; providerId?: unknown };
  return body.available === true && isCompanyProviderId(body.providerId) ? body.providerId : null;
}

/** Opens the company's sign-in window. Must be called straight from a click. */
export async function signInWithCompany(providerId: string): Promise<void> {
  if (!isCompanyProviderId(providerId)) throw new Error('Company sign-in is not set up for this address.');
  await signInWithPopup(auth, new SAMLAuthProvider(providerId));
}

/** Adds company sign-in to the account that is signed in now. Must be called straight from a click. */
export async function connectCompanySignIn(providerId: string): Promise<void> {
  const user = auth.currentUser;
  if (!user || !isCompanyProviderId(providerId)) throw new Error('Company sign-in is not available.');
  await linkWithPopup(user, new SAMLAuthProvider(providerId));
}

export function hasCompanySignIn(user: Pick<User, 'providerData'> | null | undefined, providerId: string | null): boolean {
  return Boolean(providerId && user?.providerData?.some((p) => p.providerId === providerId));
}

export type CompanySignInOutcome = 'joined' | 'member' | 'no_seat' | 'not_open' | 'not_set_up' | 'other_workspace';

const OUTCOMES: readonly CompanySignInOutcome[] = ['joined', 'member', 'no_seat', 'not_open', 'not_set_up', 'other_workspace'];

/**
 * Asks the server to put the signed-in person into their company's workspace.
 * Throws when the server could not be reached, so the caller can offer Retry.
 */
export async function completeCompanySignIn(): Promise<CompanySignInOutcome> {
  const response = await fetch('/api/sso/complete', { method: 'POST', headers: await authHeaders() });
  const body = (await response.json().catch(() => ({}))) as { outcome?: unknown };
  const outcome = OUTCOMES.find((o) => o === body.outcome);
  if (outcome) return outcome;
  if (response.status === 404) return 'not_set_up';
  throw new Error('Sign-in could not be completed.');
}

export const COMPANY_SIGN_IN_NO_SEAT_MESSAGE =
  'Your company has no free seat for you yet. Ask an administrator of your Guardentra workspace to free a seat or change the plan, then press Retry.';
export const COMPANY_SIGN_IN_NOT_OPEN_MESSAGE =
  'Your company has not switched on company sign-in for new people yet. Ask an administrator of your Guardentra workspace, then press Retry.';
export const COMPANY_SIGN_IN_NOT_SET_UP_MESSAGE =
  'Company sign-in is not set up for your email address. Sign out and use your password or Google, or ask an administrator of your Guardentra workspace.';

export function companySignInProfileMessage(outcome: CompanySignInOutcome): string | null {
  if (outcome === 'no_seat') return COMPANY_SIGN_IN_NO_SEAT_MESSAGE;
  if (outcome === 'not_open') return COMPANY_SIGN_IN_NOT_OPEN_MESSAGE;
  if (outcome === 'not_set_up' || outcome === 'other_workspace') return COMPANY_SIGN_IN_NOT_SET_UP_MESSAGE;
  return null;
}

/** Plain wording for what can go wrong in the sign-in window. Null: the person closed it, say nothing. */
export function companySignInErrorMessage(err: unknown): string | null {
  const code = String((err as { code?: unknown } | null)?.code || '');
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request' || code === 'auth/user-cancelled') {
    return null;
  }
  if (code === 'auth/account-exists-with-different-credential' || code === 'auth/email-already-in-use') {
    return 'You already have a Guardentra account with this email. Sign in with your password or Google, then connect company sign-in under Settings.';
  }
  if (code === 'auth/credential-already-in-use') {
    return 'This company account is already connected to another Guardentra account.';
  }
  if (code === 'auth/provider-already-linked') return 'Company sign-in is already connected to your account.';
  if (code === 'auth/popup-blocked') return 'The sign-in window was blocked. Allow pop-ups for this site, then try again.';
  if (code === 'auth/operation-not-allowed') return 'Company sign-in is switched off for your company right now.';
  if (code === 'auth/network-request-failed') return 'Network error. Check your connection and try again.';
  return 'Company sign-in did not work. Try again, or ask the person who manages sign-in at your company.';
}

export type CompanySignInAdminSettings = {
  isAdmin: true;
  included: boolean;
  domain: string | null;
  domainStatus: 'pending' | 'verified' | null;
  dnsRecord: { type: 'TXT'; host: string; value: string } | null;
  providerId: string | null;
  spEntityId: string | null;
  acsUrl: string | null;
  idpEntityId: string | null;
  ssoUrl: string | null;
  certificates: { fingerprint: string; expiresAt: string }[];
  state: 'ready' | 'on' | 'off' | null;
};
export type CompanySignInMemberSettings = { isAdmin: false; on: boolean; providerId: string | null };
export type CompanySignInSettings = CompanySignInAdminSettings | CompanySignInMemberSettings;

async function settingsCall(path: string, body?: unknown): Promise<CompanySignInSettings> {
  const response = await fetch(`/api/sso/settings${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: await authHeaders(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = (await response.json().catch(() => ({}))) as CompanySignInSettings & { error?: string };
  if (!response.ok) {
    throw Object.assign(new Error(data.error || 'Company sign-in settings could not be saved.'), { status: response.status });
  }
  return data;
}

export const loadCompanySignIn = () => settingsCall('');
export const saveCompanySignInDomain = (domain: string) => settingsCall('/domain', { domain });
export const checkCompanySignInDomain = () => settingsCall('/domain/check', {});
export const saveCompanySignInProvider = (details: { idpEntityId: string; ssoUrl: string; certificate: string }) =>
  settingsCall('/provider', details);
export const setCompanySignInState = (on: boolean) => settingsCall('/state', { on });
