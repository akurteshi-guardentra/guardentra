import React, { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../lib/AuthContext';
import { isProfileBootstrapped } from '../lib/bootstrapGate';
import { signInWithGoogle, signInWithEmail, signUpWithEmail, resetPassword } from '../lib/firebase-utils';
import { isAppleHomeScreenApp } from '../lib/installApp';
import { BootstrapRecoveryPanel } from '../components/BootstrapRecoveryPanel';
import { ProfileLoadErrorPanel } from '../components/ProfileLoadErrorPanel';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Shield, Loader2, Mail, Lock, User, AlertCircle, Building2 } from 'lucide-react';
import { usePageTitle } from '../lib/pageTitle';
import { BRAND_SLOGAN } from '../lib/brand';
import { MIN_NEW_PASSWORD_LENGTH } from '../lib/passwordPolicy';
import type { MultiFactorResolver } from 'firebase/auth';
import { auth } from '../firebase';
import {
  finishTwoStepSignIn,
  normalizeTwoStepCode,
  resolverHasAuthenticator,
  twoStepErrorMessage,
  twoStepResolverFor,
  twoStepSignInExpired,
} from '../lib/twoStep';
import { isGoogleSignInReady, warmGoogleSignIn, whenGoogleSignInReady } from '../lib/googleSignInWarmup';
import { companySignInEnabled, companySignInErrorMessage, findCompanySignIn, signInWithCompany } from '../lib/sso';

export function Login() {
  usePageTitle('Sign in');
  const { user, profile, loading: authLoading, profileError } = useAuth();
  // "Start free" on the public pages links to /login?signup=1 so a new visitor
  // lands on the create-account form, not the sign-in form.
  const [searchParams] = useSearchParams();
  const [isSignUp, setIsSignUp] = useState(() => searchParams.get('signup') === '1');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [company, setCompany] = useState('');
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [resetMessage, setResetMessage] = useState('');
  /** Raised by every sign-in attempt, so an older one that fails late is not heard. */
  const latestAttempt = useRef(0);
  // Set while a sign-in waits for the code from the person's authenticator app.
  const [twoStep, setTwoStep] = useState<MultiFactorResolver | null>(null);
  const [twoStepCode, setTwoStepCode] = useState('');
  // Company sign-in (single sign-on): the provider entry found for the typed address.
  const [companyProvider, setCompanyProvider] = useState<string | null>(null);
  const isInIframe = window.self !== window.top;

  // Phones and Safari only allow the Google popup when it opens straight from
  // the tap, which needs Google's sign-in frame loaded beforehand. Load it in
  // the background once the form is the thing on screen.
  // Until it has loaded (three seconds at most) only the Google button waits;
  // the email form is usable at once.
  const showsSignInForm = !authLoading && !user;
  const [googleReady, setGoogleReady] = useState(() => isGoogleSignInReady());
  useEffect(() => {
    if (!showsSignInForm) return;
    let active = true;
    void whenGoogleSignInReady().then(() => {
      if (active) setGoogleReady(true);
    });
    return () => {
      active = false;
    };
  }, [showsSignInForm]);

  if (user && profileError && !profile) {
    return <ProfileLoadErrorPanel />;
  }

  // Wait until auth + durable tenant bootstrap (#61). Issue #67: incomplete
  // optional setup does not block Dashboard — progressive checklist lives there.
  if (authLoading || (user && !profile)) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center">
        <Loader2 className="h-8 w-8 text-blue-500 animate-spin" />
      </div>
    );
  }

  if (user && profile) {
    // Never grant Dashboard without organizationId; show recovery instead.
    if (!isProfileBootstrapped(profile)) {
      return <BootstrapRecoveryPanel />;
    }
    return <Navigate to="/dashboard" replace />;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setResetMessage('');

    if (!email.trim()) {
      setError('Email is required');
      return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      setError('Please enter a valid email address');
      return;
    }

    if (!password) {
      setError('Password is required');
      return;
    }

    // The minimum applies to new passwords only: people who already have a
    // shorter password must still be able to sign in.
    if (isSignUp && password.length < MIN_NEW_PASSWORD_LENGTH) {
      setError(`Choose a password with at least ${MIN_NEW_PASSWORD_LENGTH} characters.`);
      return;
    }

    if (isSignUp && !name.trim()) {
      setError('Full name is required for registration');
      return;
    }

    if (isSignUp && !company.trim()) {
      setError('Company name is required for registration');
      return;
    }

    latestAttempt.current += 1;
    setIsLoading(true);

    try {
      if (isSignUp) {
        await signUpWithEmail(email.trim(), password, name.trim(), company.trim());
      } else {
        await signInWithEmail(email.trim(), password);
      }
    } catch (err: any) {
      if (askForTwoStepCode(err)) return;
      console.error('Auth Error:', err);
      const code = err?.code || '';
      if (
        code === 'auth/invalid-credential' ||
        code === 'auth/wrong-password' ||
        code === 'auth/user-not-found' ||
        code === 'auth/invalid-email'
      ) {
        setError('Invalid email or password.');
      } else if (code === 'auth/email-already-in-use') {
        setError('An account with this email already exists. Sign in instead, or use Forgot password.');
      } else if (code === 'auth/weak-password') {
        setError(`Choose a password with at least ${MIN_NEW_PASSWORD_LENGTH} characters.`);
      } else if (code === 'auth/operation-not-allowed') {
        setError(
          'Email/password sign-in is not enabled for this project. Enable it in Firebase Console → Authentication → Sign-in method.'
        );
      } else if (code === 'auth/too-many-requests') {
        setError('Too many attempts. Please wait a moment and try again.');
      } else if (code === 'auth/network-request-failed') {
        setError('Network error. Check your connection and try again.');
      } else {
        setError(err?.message || 'Sign-in failed. Please try again.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  /** True when the account has a second step; the form then asks for the code. */
  const askForTwoStepCode = (err: unknown): boolean => {
    const resolver = twoStepResolverFor(auth, err);
    if (!resolver) return false;
    if (!resolverHasAuthenticator(resolver)) {
      setError('This account needs a second sign-in step that this page does not support. Contact support.');
      return true;
    }
    setTwoStepCode('');
    setTwoStep(resolver);
    return true;
  };

  const handleTwoStepSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!twoStep) return;
    setError('');
    const digits = normalizeTwoStepCode(twoStepCode);
    if (!digits) {
      setError('Type the six-digit code from your authenticator app.');
      return;
    }
    setIsLoading(true);
    try {
      await finishTwoStepSignIn(twoStep, digits);
      setTwoStep(null);
    } catch (err) {
      setError(twoStepErrorMessage(err));
      if (twoStepSignInExpired(err)) {
        // The pending sign-in is gone; go back to the sign-in form.
        setTwoStep(null);
        setTwoStepCode('');
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError('');
    // In the iPhone home-screen app the sign-in library is never told that its window
    // was closed, so the attempt can stay open for ever: the form must stay usable.
    const mayNeverEnd = isAppleHomeScreenApp();
    latestAttempt.current += 1;
    const attempt = latestAttempt.current;
    if (!mayNeverEnd) setIsLoading(true);
    // Read before the attempt: the attempt itself finishes loading the frame.
    const wasReady = isGoogleSignInReady();
    try {
      await signInWithGoogle();
    } catch (err: any) {
      if (attempt !== latestAttempt.current) return;
      if (askForTwoStepCode(err)) return;
      console.error('Google Auth Error:', err);
      if (err?.code === 'auth/popup-blocked' && !wasReady) {
        // The browser refused the popup because Google sign-in had not finished
        // loading. It is loading now; a second tap opens it.
        warmGoogleSignIn();
        setError('Google sign-in was still getting ready. Tap Google again.');
      } else if (err.message?.includes('popup') || err.code?.includes('popup')) {
        setError('Login popup blocked. Please allow popups for this site, or open the app in a new tab.');
      } else {
        setError(err?.message || 'Google Sign-In failed. Please try again.');
      }
    } finally {
      if (!mayNeverEnd) setIsLoading(false);
    }
  };

  // Two clicks on purpose. The first asks the server whether the address's company has its own
  // sign-in; the second opens the window straight from the click, which phones and Safari require.
  const handleFindCompanySignIn = async () => {
    setError('');
    setResetMessage('');
    const typed = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed)) {
      setError('Type your work email above first.');
      return;
    }
    setIsLoading(true);
    try {
      const providerId = await findCompanySignIn(typed);
      if (providerId) {
        warmGoogleSignIn();
        setCompanyProvider(providerId);
      } else {
        setError('Company sign-in is not set up for this address. Use your password or Google.');
      }
    } catch (err: any) {
      setError(err?.message || 'Company sign-in could not be looked up. Try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleCompanySignIn = async () => {
    if (!companyProvider) return;
    setError('');
    latestAttempt.current += 1;
    const attempt = latestAttempt.current;
    const mayNeverEnd = isAppleHomeScreenApp();
    if (!mayNeverEnd) setIsLoading(true);
    try {
      await signInWithCompany(companyProvider);
    } catch (err) {
      if (attempt !== latestAttempt.current) return;
      if (askForTwoStepCode(err)) return;
      const message = companySignInErrorMessage(err);
      if (message) setError(message);
    } finally {
      if (!mayNeverEnd) setIsLoading(false);
    }
  };

  const handleForgotPassword = async () => {
    setError('');
    setResetMessage('');
    if (!email.trim()) {
      setError('Enter your email above first, then click "Forgot password?"');
      return;
    }
    setIsLoading(true);
    try {
      await resetPassword(email.trim());
      setResetMessage('Password reset email sent — check your inbox.');
    } catch (err: any) {
      if (err.code === 'auth/user-not-found') {
        setResetMessage('If an account exists for that email, a reset link has been sent.');
      } else {
        setError(err.message || 'Could not send reset email.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <main className="min-h-screen bg-background flex flex-col items-center justify-center p-4 relative overflow-hidden">
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[800px] h-[800px] bg-blue-900/20 rounded-full blur-[120px] pointer-events-none" />

      <div className="glass-panel p-8 rounded-2xl max-w-md w-full text-center relative z-10 border-blue-500/30">
        <div className="flex justify-center mb-6">
          <div className="p-4 bg-blue-500/20 rounded-2xl border border-blue-500/30">
            <Shield className="h-12 w-12 text-blue-400" aria-hidden="true" />
          </div>
        </div>
        <h1 className="text-3xl font-bold text-white font-display mb-2">Guardentra</h1>
        <p className="text-slate-400 mb-8">{BRAND_SLOGAN}</p>

        {isInIframe && (
          <div className="mb-6 p-4 bg-amber-500/10 border border-amber-500/20 rounded-xl text-amber-400 text-xs text-left flex gap-3">
            <AlertCircle className="h-5 w-5 flex-shrink-0" />
            <div>
              <p className="font-bold mb-1 uppercase tracking-wider">Browser Security Restriction</p>
              <p>
                Google Login may be blocked in this preview iframe. For the best experience, please open the app in a new
                tab using the external link icon (top-right corner) before signing in.
              </p>
            </div>
          </div>
        )}

        {error && (
          <div role="alert" className="mb-6 p-3 bg-red-500/10 border border-red-500/20 rounded-lg text-red-300 text-sm text-left">
            {error}
          </div>
        )}

        {resetMessage && (
          <div role="status" className="mb-6 p-3 bg-emerald-500/10 border border-emerald-500/20 rounded-lg text-emerald-300 text-sm text-left">
            {resetMessage}
          </div>
        )}

        {twoStep && (
          <form onSubmit={handleTwoStepSubmit} className="space-y-4 mb-6 text-left" data-testid="two-step-form">
            <div>
              <label htmlFor="login-two-step-code" className="mb-1.5 block text-sm font-medium text-slate-200">
                Code from your authenticator app
              </label>
              <Input
                id="login-two-step-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                placeholder="123 456"
                value={twoStepCode}
                onChange={(e) => setTwoStepCode(e.target.value)}
                className="h-10 bg-black/20 border-input text-white"
              />
              <p className="mt-1.5 text-xs text-slate-400">
                Your account has two-step sign-in. Open the app and type the six-digit code for Guardentra.
              </p>
            </div>
            <Button type="submit" disabled={isLoading} className="w-full h-10 bg-primary text-white">
              {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Continue'}
            </Button>
            <button
              type="button"
              className="text-sm text-slate-300 underline"
              onClick={() => {
                setTwoStep(null);
                setTwoStepCode('');
                setError('');
              }}
            >
              Back to sign in
            </button>
          </form>
        )}

        <form method="post" action="/login" onSubmit={handleSubmit} className={twoStep ? 'hidden' : 'space-y-4 mb-6 text-left'} autoComplete="on">
          {isSignUp && (
            <div>
              <label htmlFor="login-name" className="mb-1.5 block text-sm font-medium text-slate-200">
                Full name
              </label>
              <div className="relative">
                <User className="absolute left-3 top-2.5 h-5 w-5 text-slate-400" aria-hidden="true" />
                <Input
                  id="login-name"
                  type="text"
                  name="name"
                  autoComplete="name"
                  placeholder="Full Name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="pl-10 h-10 bg-black/20 border-input text-white"
                  required={isSignUp}
                />
              </div>
            </div>
          )}
          {isSignUp && (
            <div>
              <label htmlFor="login-company" className="mb-1.5 block text-sm font-medium text-slate-200">
                Company name
              </label>
              <div className="relative">
                <Building2 className="absolute left-3 top-2.5 h-5 w-5 text-slate-400" aria-hidden="true" />
                <Input
                  id="login-company"
                  type="text"
                  name="organization"
                  autoComplete="organization"
                  placeholder="Company name"
                  value={company}
                  maxLength={120}
                  onChange={(e) => setCompany(e.target.value)}
                  aria-describedby="login-company-hint"
                  className="pl-10 h-10 bg-black/20 border-input text-white"
                  required={isSignUp}
                />
              </div>
              <p id="login-company-hint" className="mt-1.5 text-xs text-slate-400">
                Vendors see this name on questionnaires, emails and reports. If a teammate invited you, you join
                their workspace and this is not used.
              </p>
            </div>
          )}
          <div>
            <label htmlFor="login-email" className="mb-1.5 block text-sm font-medium text-slate-200">
              Email
            </label>
            <div className="relative">
              <Mail className="absolute left-3 top-2.5 h-5 w-5 text-slate-400" aria-hidden="true" />
              <Input
                id="login-email"
                type="email"
                name="username"
                autoComplete="username"
                inputMode="email"
                placeholder="Email Address"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  // What was found belongs to the address it was found for.
                  setCompanyProvider(null);
                }}
                className="pl-10 h-10 bg-black/20 border-input text-white"
                required
              />
            </div>
          </div>
          <div>
            <label htmlFor="login-password" className="mb-1.5 block text-sm font-medium text-slate-200">
              Password
            </label>
            <div className="relative">
              <Lock className="absolute left-3 top-2.5 h-5 w-5 text-slate-400" aria-hidden="true" />
              <Input
                id="login-password"
                type="password"
                name="password"
                autoComplete={isSignUp ? 'new-password' : 'current-password'}
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="pl-10 h-10 bg-black/20 border-input text-white"
                required
                minLength={isSignUp ? MIN_NEW_PASSWORD_LENGTH : undefined}
                aria-describedby={isSignUp ? 'login-password-hint' : undefined}
              />
            </div>
            {isSignUp && (
              <p id="login-password-hint" className="mt-1.5 text-xs text-slate-400">
                At least {MIN_NEW_PASSWORD_LENGTH} characters. A short sentence works well.
              </p>
            )}
          </div>
          {!isSignUp && (
            <div className="text-right">
              <button
                type="button"
                onClick={handleForgotPassword}
                className="text-xs text-blue-400 hover:text-blue-300 font-medium transition-colors"
              >
                Forgot password?
              </button>
            </div>
          )}
          <Button type="submit" className="w-full bg-blue-600 hover:bg-blue-700 text-white h-11" disabled={isLoading}>
            {isLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : isSignUp ? 'Create Account' : 'Sign In'}
          </Button>
        </form>

        <div className={twoStep ? 'hidden' : undefined} data-testid="other-sign-in-options">
        <div className="relative mb-6">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-white/10"></div>
          </div>
          <div className="relative flex justify-center text-sm">
            <span className="px-2 bg-card text-slate-400">Or continue with</span>
          </div>
        </div>

        <Button
          type="button"
          onClick={handleGoogleSignIn}
          onPointerDown={() => warmGoogleSignIn()}
          onFocus={() => warmGoogleSignIn()}
          disabled={isLoading || !googleReady}
          aria-busy={!googleReady}
          className="w-full bg-white text-black hover:bg-slate-200 h-11 text-base font-medium mb-6"
        >
          <svg className="w-5 h-5 mr-2" viewBox="0 0 24 24">
            <path
              fill="currentColor"
              d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
            />
            <path
              fill="#34A853"
              d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
            />
            <path
              fill="#FBBC05"
              d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
            />
            <path
              fill="#EA4335"
              d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
            />
          </svg>
          Google
        </Button>

        {companySignInEnabled() && !isSignUp && (
          companyProvider ? (
            <div className="mb-6 space-y-2" data-testid="company-sign-in">
              <p className="text-sm text-slate-300">Your company uses its own sign-in.</p>
              <Button
                type="button"
                onClick={handleCompanySignIn}
                disabled={isLoading || !googleReady}
                className="w-full bg-blue-600 hover:bg-blue-700 text-white h-11 text-base font-medium"
              >
                <Building2 className="h-5 w-5 mr-2" aria-hidden="true" />
                Continue to company sign-in
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="outline"
              onClick={handleFindCompanySignIn}
              disabled={isLoading}
              className="w-full h-11 text-base font-medium mb-6 border-white/20 text-white hover:bg-white/10"
            >
              <Building2 className="h-5 w-5 mr-2" aria-hidden="true" />
              Company sign-in (SSO)
            </Button>
          )
        )}

        <p className="text-slate-400 text-sm">
          {isSignUp ? 'Already have an account?' : "Don't have an account?"}{' '}
          <button
            type="button"
            onClick={() => {
              setIsSignUp(!isSignUp);
              setError('');
              setResetMessage('');
            }}
            className="text-blue-400 hover:text-blue-300 font-medium transition-colors"
          >
            {isSignUp ? 'Sign In' : 'Create one'}
          </button>
        </p>
        </div>
      </div>
      <Link to="/" className="relative z-10 mt-6 text-sm text-slate-400 hover:text-white">
        ← Back to home
      </Link>
    </main>
  );
}
