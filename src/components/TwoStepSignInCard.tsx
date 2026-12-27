import React, { lazy, Suspense, useState } from 'react';
import type { MultiFactorInfo } from 'firebase/auth';
import { KeyRound, Loader2 } from 'lucide-react';
import { auth } from '../firebase';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Input } from './ui/input';
import {
  authenticatorFactors,
  finishTwoStepSetup,
  normalizeTwoStepCode,
  removeTwoStep,
  startTwoStepSetup,
  twoStepErrorMessage,
  type TwoStepSetup,
} from '../lib/twoStep';

// Loaded only when someone starts the setup.
// If it cannot be loaded, the typed key below it still works, so nothing is shown in its place.
const QrCode = lazy(() => import('./QrCode').catch(() => ({ default: () => null })));

/** Settings card: a person adds or removes an authenticator app for their own sign-in. */
export function TwoStepSignInCard() {
  const user = auth.currentUser;
  const [factors, setFactors] = useState<MultiFactorInfo[]>(() => (user ? authenticatorFactors(user) : []));
  const [setup, setSetup] = useState<TwoStepSetup | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);

  if (!user) return null;
  const passwordAccount = user.providerData.some((p) => p.providerId === 'password');

  const run = async (work: () => Promise<void>) => {
    setError('');
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError(twoStepErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const begin = () => run(async () => setSetup(await startTwoStepSetup(user)));
  const confirm = () => {
    const digits = normalizeTwoStepCode(code);
    if (!digits) {
      setError('Type the six-digit code from the app.');
      return;
    }
    void run(async () => {
      if (!setup) return;
      await finishTwoStepSetup(user, setup, digits);
      setSetup(null);
      setCode('');
      setFactors(authenticatorFactors(user));
    });
  };
  const remove = () =>
    run(async () => {
      try {
        for (const factor of factors) await removeTwoStep(user, factor);
        setConfirmRemove(false);
      } finally {
        // Also after a failure part-way: show what is really still set up.
        setFactors(authenticatorFactors(user));
      }
    });

  return (
    <Card className="bg-slate-900/50 border-white/10 backdrop-blur-xl">
      <CardHeader className="border-b border-white/5">
        <CardTitle className="text-lg flex items-center gap-2">
          <KeyRound className="h-5 w-5 text-primary-text" />
          Two-step sign-in
        </CardTitle>
        <CardDescription>
          Add a code from an authenticator app as a second step when you sign in. This protects your own account;
          each teammate sets up their own.
        </CardDescription>
      </CardHeader>
      <CardContent className="p-6 space-y-4 text-sm">
        {factors.length > 0 ? (
          <>
            <p className="text-emerald-400">Two-step sign-in is on for your account.</p>
            {confirmRemove ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-slate-300">Turn off two-step sign-in?</span>
                <Button size="sm" disabled={busy} onClick={remove} className="bg-rose-600 text-white hover:bg-rose-500">
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Turn off'}
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmRemove(false)}>
                  Cancel
                </Button>
              </div>
            ) : (
              <Button size="sm" variant="outline" onClick={() => setConfirmRemove(true)}>
                Turn off
              </Button>
            )}
          </>
        ) : setup ? (
          <div className="space-y-3">
            <p className="text-slate-300">1. In your authenticator app, add an account and scan this code:</p>
            <Suspense fallback={<div className="h-48 w-48 rounded-lg bg-white/10" />}>
              <QrCode value={setup.uri} label="QR code to set up two-step sign-in in an authenticator app" />
            </Suspense>
            <p className="text-slate-400">
              Cannot scan it? Type this key into the app instead, or on a phone{' '}
              <a className="text-primary-text underline" href={setup.uri}>
                open the authenticator app
              </a>
              .
            </p>
            <p
              data-testid="two-step-key"
              className="rounded-lg border border-white/10 bg-black/20 px-3 py-2 font-mono text-slate-100 break-all select-all"
            >
              {setup.key}
            </p>
            <p className="text-slate-400">Keep the code and the key to yourself: they create your sign-in codes.</p>
            <label htmlFor="two-step-code" className="block text-slate-300">
              2. Type the six-digit code the app shows:
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id="two-step-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123 456"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                className="bg-black/20 border-input text-white sm:max-w-[10rem]"
              />
              <Button onClick={confirm} disabled={busy} className="bg-primary text-white">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Turn on'}
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setSetup(null);
                  setCode('');
                  setError('');
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <>
            <p className="text-slate-300">Two-step sign-in is off for your account.</p>
            {!user.emailVerified ? (
              <p className="text-amber-400">Verify your email address first.</p>
            ) : (
              <Button onClick={begin} disabled={busy} className="bg-primary text-white">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Set up an authenticator app'}
              </Button>
            )}
            {!passwordAccount && (
              <p className="text-slate-400">
                You sign in with Google. Google's own two-step verification already protects that sign-in; this adds a
                second code in Guardentra as well.
              </p>
            )}
          </>
        )}
        {error && (
          <p className="text-rose-400" role="alert">
            {error}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
