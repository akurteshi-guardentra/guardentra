import React from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { Button } from './ui/button';
import { INVITE_EMAIL_UNVERIFIED_MESSAGE, INVITE_NO_SEAT_MESSAGE, useAuth } from '../lib/AuthContext';
import { logOut, resendVerificationEmail } from '../lib/firebase-utils';
import {
  COMPANY_SIGN_IN_NO_SEAT_MESSAGE,
  COMPANY_SIGN_IN_NOT_OPEN_MESSAGE,
  COMPANY_SIGN_IN_NOT_SET_UP_MESSAGE,
} from '../lib/sso';

/**
 * Recoverable hosted profile failure UI.
 * Shown only when cloud users/{uid} could not be loaded after bounded retries.
 * Never invents onboarded=false / local_org_* / onboarding redirects.
 */
export function ProfileLoadErrorPanel() {
  const { profileError, retryProfileLoad, refreshVerification, loading } = useAuth();
  const [resendNote, setResendNote] = React.useState<string | null>(null);

  if (!profileError) return null;
  const awaitingInviteVerification = profileError === INVITE_EMAIL_UNVERIFIED_MESSAGE;

  const retry = async () => {
    // After the user clicks the verification link, a fresh token carries email_verified.
    if (awaitingInviteVerification) await refreshVerification();
    retryProfileLoad();
  };

  const resend = async () => {
    try {
      const r = await resendVerificationEmail();
      setResendNote(
        r.status === 'already-verified'
          ? 'Your email is already verified. Press Retry.'
          : 'Verification email sent. Check your inbox.',
      );
    } catch {
      setResendNote('Could not send the email. Try again in a minute.');
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 flex items-center justify-center p-6">
      <div
        role="alert"
        className="max-w-md w-full rounded-xl border border-slate-800 bg-slate-900/80 p-6 text-slate-100 shadow-lg"
      >
        <div className="flex items-start gap-3">
          <AlertCircle className="h-6 w-6 text-amber-400 shrink-0 mt-0.5" aria-hidden />
          <div className="space-y-3">
            <h1 className="text-lg font-semibold tracking-tight">
              {awaitingInviteVerification
                ? 'Verify your email to join your team'
                : profileError === INVITE_NO_SEAT_MESSAGE || profileError === COMPANY_SIGN_IN_NO_SEAT_MESSAGE
                  ? 'No free seat in your team'
                  : profileError === COMPANY_SIGN_IN_NOT_OPEN_MESSAGE || profileError === COMPANY_SIGN_IN_NOT_SET_UP_MESSAGE
                    ? 'Company sign-in is not ready for you'
                    : 'Profile could not be loaded'}
            </h1>
            <p className="text-sm text-slate-300 leading-relaxed">{profileError}</p>
            {resendNote && <p className="text-xs text-slate-400">{resendNote}</p>}
            <div className="flex flex-wrap gap-2 pt-1">
              <Button
                type="button"
                onClick={() => {
                  void retry();
                }}
                disabled={loading}
                className="bg-blue-600 hover:bg-blue-500"
              >
                {loading ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin mr-2" />
                    Retrying…
                  </>
                ) : (
                  'Retry'
                )}
              </Button>
              {awaitingInviteVerification && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    void resend();
                  }}
                  className="border-slate-600 text-slate-200"
                >
                  Resend email
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  void logOut('/login');
                }}
                className="border-slate-600 text-slate-200"
              >
                Sign out
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
