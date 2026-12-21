import {
  getMultiFactorResolver,
  multiFactor,
  TotpMultiFactorGenerator,
  type Auth,
  type MultiFactorError,
  type MultiFactorInfo,
  type MultiFactorResolver,
  type TotpSecret,
  type User,
} from 'firebase/auth';

/**
 * Optional two-step sign-in with an authenticator app (time-based codes).
 *
 * The Settings card is shown only when VITE_TWO_STEP_SIGN_IN is "1", which is
 * set once the Firebase project has authenticator codes switched on. The
 * sign-in prompt needs no flag: it only appears for an account that has a
 * second step.
 */
export const TWO_STEP_ISSUER = 'Guardentra';
export const TWO_STEP_FACTOR_NAME = 'Authenticator app';

export function twoStepSettingsEnabled(flag: unknown = import.meta.env.VITE_TWO_STEP_SIGN_IN): boolean {
  return flag === '1' || flag === 'true';
}

/** A six-digit code, with the spaces people type removed. Empty when it is not one. */
export function normalizeTwoStepCode(raw: string): string {
  const digits = raw.replace(/[\s-]/g, '');
  return /^\d{6}$/.test(digits) ? digits : '';
}

export function authenticatorFactors(user: User): MultiFactorInfo[] {
  return multiFactor(user).enrolledFactors.filter((f) => f.factorId === TotpMultiFactorGenerator.FACTOR_ID);
}

export type TwoStepSetup = {
  secret: TotpSecret;
  /** The key to type into the authenticator app, in groups of four. */
  key: string;
  /** otpauth:// address: opens the authenticator app on a phone. */
  uri: string;
};

export async function startTwoStepSetup(user: User): Promise<TwoStepSetup> {
  const session = await multiFactor(user).getSession();
  const secret = await TotpMultiFactorGenerator.generateSecret(session);
  return {
    secret,
    key: secret.secretKey.replace(/(.{4})/g, '$1 ').trim(),
    uri: secret.generateQrCodeUrl(user.email || undefined, TWO_STEP_ISSUER),
  };
}

export async function finishTwoStepSetup(user: User, setup: TwoStepSetup, code: string): Promise<void> {
  const assertion = TotpMultiFactorGenerator.assertionForEnrollment(setup.secret, code);
  await multiFactor(user).enroll(assertion, TWO_STEP_FACTOR_NAME);
}

export async function removeTwoStep(user: User, factor: MultiFactorInfo): Promise<void> {
  await multiFactor(user).unenroll(factor);
}

/** The pending sign-in when the account has a second step, otherwise null. */
export function twoStepResolverFor(auth: Auth, error: unknown): MultiFactorResolver | null {
  if ((error as { code?: unknown } | null)?.code !== 'auth/multi-factor-auth-required') return null;
  return getMultiFactorResolver(auth, error as MultiFactorError);
}

/** True when the pending sign-in can be finished with an authenticator code. */
export function resolverHasAuthenticator(resolver: MultiFactorResolver): boolean {
  return resolver.hints.some((h) => h.factorId === TotpMultiFactorGenerator.FACTOR_ID);
}

export async function finishTwoStepSignIn(resolver: MultiFactorResolver, code: string): Promise<void> {
  const hint = resolver.hints.find((h) => h.factorId === TotpMultiFactorGenerator.FACTOR_ID);
  if (!hint) throw new Error('This account has no authenticator app set up.');
  await resolver.resolveSignIn(TotpMultiFactorGenerator.assertionForSignIn(hint.uid, code));
}

/** True when the pending sign-in itself has expired: another code cannot finish it. */
export function twoStepSignInExpired(error: unknown): boolean {
  const code = String((error as { code?: unknown } | null)?.code || '');
  return code === 'auth/invalid-multi-factor-session' || code === 'auth/missing-multi-factor-session';
}

/** A sentence for the person, for the errors this flow can produce. */
export function twoStepErrorMessage(error: unknown): string {
  const code = String((error as { code?: unknown } | null)?.code || '');
  switch (code) {
    case 'auth/invalid-verification-code':
      return 'That code is not right. Check the app and type the current code.';
    case 'auth/code-expired':
      return 'That took too long. Start again and type the current code.';
    case 'auth/invalid-multi-factor-session':
    case 'auth/missing-multi-factor-session':
      return 'That took too long. Sign in again and type the current code.';
    case 'auth/requires-recent-login':
      return 'For your security, sign out, sign in again, and then repeat this step.';
    case 'auth/unverified-email':
      return 'Verify your email address first, then set up two-step sign-in.';
    case 'auth/operation-not-allowed':
    case 'auth/admin-restricted-operation':
      return 'Two-step sign-in is not available yet.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Wait a moment and try again.';
    case 'auth/network-request-failed':
      return 'Network error. Check your connection and try again.';
    default:
      return 'That did not work. Try again.';
  }
}
