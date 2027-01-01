import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { auth, db } from '../firebase';
import { onAuthStateChanged, User } from 'firebase/auth';
import { doc, getDoc, onSnapshot } from 'firebase/firestore';
import { bootstrapUserProfile, claimInviteSeat, inviteWorkspaceIsFull } from './orgBootstrap';
import {
  acknowledgeOnboardingComplete,
  clearAllOnboardingAcks,
  clearOnboardingAck,
  hasOnboardingAck,
} from './onboardingAck';
import { clearLocallyOnboarded, setLocallyOnboarded } from './onboardingFlag';
import { isPortalUid } from './vendor/portalAuth';
import { DEMO_FIREBASE_PROJECT_ID } from './firebaseClientConfig';
import { OperationType, handleFirestoreError, isDbMissingError } from './firestoreError';
import {
  companySignInEnabled,
  companySignInProfileMessage,
  completeCompanySignIn,
  isCompanySignInSession,
} from './sso';

export interface UserProfile {
  email: string;
  displayName: string;
  role: string;
  organizationId: string;
  organizationName?: string;
  onboarded: boolean;
  subscriptionStatus?: string;
  stripeSubscriptionId?: string;
  stripeCustomerId?: string;
  /** False until the post-join seat claim commits. Omitted on older profiles. */
  seatCountApplied?: boolean;
}

export type VerificationRefreshResult =
  | 'verified'
  | 'unverified'
  | 'no-user'
  | 'anonymous'
  | 'unavailable'
  | 'stale';

export const VERIFICATION_REFRESH_ERROR =
  'Could not refresh verification status. Try again.';

interface AuthContextType {
  user: User | null;
  profile: UserProfile | null;
  loading: boolean;
  /** Set only when hosted profile load failed after bounded retries (no local_org fallback). */
  profileError: string | null;
  /** Re-attach the cloud users/{uid} listener after a recoverable hosted profile error. */
  retryProfileLoad: () => void;
  /**
   * Reload the current Firebase User and force a token refresh.
   * Does not copy the user into a plain object or set emailVerified locally.
   */
  refreshVerification: () => Promise<VerificationRefreshResult>;
  /** Recoverable message when the latest refresh for this session failed. */
  verificationRefreshError: string | null;
  /** Bumps after a refresh so listeners re-read the same User instance. */
  verificationRevision: number;
  /**
   * Call only after users/{uid}.onboarded=true has been durably persisted.
   * Optimistically marks the in-memory profile onboarded and records a
   * session ack so ProtectedRoute does not bounce to /onboarding before the
   * Firestore listener catches up.
   */
  acknowledgeDurableOnboarding: () => void;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  profile: null,
  loading: true,
  profileError: null,
  retryProfileLoad: () => {},
  refreshVerification: async () => 'no-user',
  verificationRefreshError: null,
  verificationRevision: 0,
  acknowledgeDurableOnboarding: () => {},
});

const LOCAL_PROFILE_KEY = 'guardentra.localProfile.v1';
const HOSTED_FIREBASE_PROJECT_IDS = new Set(['guardentra-staging', 'guardentra-prod']);

/** Hosted listener attach attempts before surfacing a recoverable error. */
export const HOSTED_PROFILE_MAX_ATTEMPTS = 3;
/** Base backoff (ms); delays are base * 2^(attempt-1). */
export const HOSTED_PROFILE_RETRY_BASE_MS = 400;

export const INVITE_EMAIL_UNVERIFIED_MESSAGE =
  'Your team has invited you. Verify your email address with the link we sent you, then press Retry to join.';

export const INVITE_NO_SEAT_MESSAGE =
  'Your team has no free seat for you yet. Ask the person who invited you to remove a member or change the plan, then press Retry.';

export const HOSTED_PROFILE_LOAD_ERROR =
  'Unable to load your profile from the cloud. Check your connection, then retry. You can also sign out.';

/**
 * Local profile fallback (local_org_*, onboarded often false) is for demo/local
 * only. Hosted staging/prod must treat users/{uid} as authoritative — a timeout
 * or transient error must not manufacture an incomplete profile that bounces a
 * completed cloud user to /onboarding after logout/login.
 */
export function shouldUseLocalProfileFallback(
  projectId: string = String(import.meta.env.VITE_FIREBASE_PROJECT_ID || ''),
): boolean {
  const id = projectId.trim();
  if (HOSTED_FIREBASE_PROJECT_IDS.has(id)) return false;
  return true;
}

function readLocalProfile(uid: string): UserProfile | null {
  try {
    const raw = localStorage.getItem(`${LOCAL_PROFILE_KEY}.${uid}`);
    if (!raw) return null;
    return JSON.parse(raw) as UserProfile;
  } catch {
    return null;
  }
}

function writeLocalProfile(uid: string, profile: UserProfile) {
  localStorage.setItem(`${LOCAL_PROFILE_KEY}.${uid}`, JSON.stringify(profile));
}

function buildLocalProfile(currentUser: User, opts?: { onboarded?: boolean }): UserProfile {
  const existing = readLocalProfile(currentUser.uid);
  if (existing?.organizationId) {
    return {
      ...existing,
      onboarded: opts?.onboarded ?? existing.onboarded ?? false,
    };
  }
  const profile: UserProfile = {
    email: currentUser.email || 'local@guardentra.dev',
    displayName: currentUser.displayName || 'Local User',
    role: 'admin',
    organizationId: `local_org_${currentUser.uid.slice(0, 8)}`,
    organizationName: 'Local Dev Organization',
    onboarded: opts?.onboarded ?? false,
  };
  writeLocalProfile(currentUser.uid, profile);
  return profile;
}

function applyLocalProfileFallback(
  currentUser: User,
  opts?: { onboarded?: boolean },
): UserProfile | null {
  if (!shouldUseLocalProfileFallback()) {
    console.warn(
      'AuthContext: Cloud profile unavailable; refusing local profile fallback for hosted Firebase project ' +
        `(${String(import.meta.env.VITE_FIREBASE_PROJECT_ID || DEMO_FIREBASE_PROJECT_ID)}).`,
    );
    return null;
  }
  return buildLocalProfile(currentUser, opts);
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [verificationRefreshError, setVerificationRefreshError] = useState<string | null>(null);
  const [verificationRevision, setVerificationRevision] = useState(0);
  const retryProfileLoadRef = useRef<(() => void) | null>(null);
  const refreshGeneration = useRef(0);
  const disposedRef = useRef(false);

  const refreshVerification = useCallback(async (): Promise<VerificationRefreshResult> => {
    const generation = ++refreshGeneration.current;
    const current = auth.currentUser;
    if (!current) return 'no-user';
    if (current.isAnonymous || !current.email) return 'anonymous';
    try {
      await current.reload();
      if (
        disposedRef.current ||
        generation !== refreshGeneration.current ||
        auth.currentUser !== current
      ) {
        return 'stale';
      }
      await current.getIdToken(true);
    } catch {
      if (
        disposedRef.current ||
        generation !== refreshGeneration.current ||
        auth.currentUser !== current
      ) {
        return 'stale';
      }
      setVerificationRefreshError(VERIFICATION_REFRESH_ERROR);
      return 'unavailable';
    }
    if (
      disposedRef.current ||
      generation !== refreshGeneration.current ||
      auth.currentUser !== current
    ) {
      return 'stale';
    }
    setVerificationRefreshError(null);
    setVerificationRevision((revision) => revision + 1);
    return current.emailVerified ? 'verified' : 'unverified';
  }, []);

  const acknowledgeDurableOnboarding = useCallback(() => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    acknowledgeOnboardingComplete(uid);
    setLocallyOnboarded(uid);
    setProfile((prev) => (prev && prev.onboarded ? prev : prev ? { ...prev, onboarded: true } : prev));
  }, []);

  const retryProfileLoad = useCallback(() => {
    retryProfileLoadRef.current?.();
  }, []);

  useEffect(() => {
    // StrictMode replays setup → cleanup → setup and preserves this ref.
    // Cleanup marks the previous lifetime disposed; setup must adopt the new one.
    // refreshGeneration still rejects work that started before this setup.
    disposedRef.current = false;
    let profileUnsubscribe: (() => void) | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let retryId: ReturnType<typeof setTimeout> | null = null;
    let sawCloudProfile = false;
    let bootstrapping = false;
    let lastAppliedProfileJson: string | null = null;
    let previousUid: string | null = null;
    let attempt = 0;
    let disposed = false;
    let activeUser: User | null = null;

    const clearProfileTimeout = () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
    };

    const clearRetryTimer = () => {
      if (retryId) {
        clearTimeout(retryId);
        retryId = null;
      }
    };

    const detachProfileListener = () => {
      if (profileUnsubscribe) {
        profileUnsubscribe();
        profileUnsubscribe = null;
      }
    };

    const applyCloudProfile = (currentUser: User, data: UserProfile) => {
      sawCloudProfile = true;
      attempt = 0;
      setProfileError(null);
      if (data.onboarded) {
        clearOnboardingAck(currentUser.uid);
        setLocallyOnboarded(currentUser.uid);
        setProfile(data);
      } else if (hasOnboardingAck(currentUser.uid)) {
        setProfile({ ...data, onboarded: true });
      } else {
        clearLocallyOnboarded(currentUser.uid);
        setProfile(data);
      }
      setLoading(false);
    };

    const scheduleHostedRetry = (currentUser: User, reason: string) => {
      if (disposed || activeUser?.uid !== currentUser.uid) return;
      attempt += 1;
      if (attempt >= HOSTED_PROFILE_MAX_ATTEMPTS) {
        console.error(`AuthContext: hosted profile load failed after ${attempt} attempts (${reason}).`);
        if (!sawCloudProfile) {
          // No known-good cloud profile — surface recoverable error (not onboarding).
          setProfileError(HOSTED_PROFILE_LOAD_ERROR);
          setLoading(false);
        }
        // If we already have a cloud profile, keep it usable; do not wipe it.
        return;
      }
      const delay = HOSTED_PROFILE_RETRY_BASE_MS * 2 ** (attempt - 1);
      console.warn(
        `AuthContext: hosted profile listener issue (${reason}); retry ${attempt}/${HOSTED_PROFILE_MAX_ATTEMPTS} in ${delay}ms`,
      );
      if (!sawCloudProfile) {
        setLoading(true);
        setProfileError(null);
      }
      clearRetryTimer();
      retryId = setTimeout(() => {
        attachProfileListener(currentUser);
      }, delay);
    };

    const attachProfileListener = (currentUser: User) => {
      if (disposed || activeUser?.uid !== currentUser.uid) return;
      detachProfileListener();
      clearProfileTimeout();

      try {
        if (!sawCloudProfile) {
          timeoutId = setTimeout(() => {
            if (disposed || activeUser?.uid !== currentUser.uid || sawCloudProfile) return;
            if (!shouldUseLocalProfileFallback()) {
              console.warn(
                'AuthContext: Firestore profile still pending after timeout — keeping cloud-authoritative wait (no local_org fallback).',
              );
              return;
            }
            console.warn('AuthContext: Firestore profile timeout — using local profile fallback.');
            const local = buildLocalProfile(currentUser);
            setProfile(local);
            setLoading(false);
          }, 4000);
        }

        const userRef = doc(db, 'users', currentUser.uid);
        profileUnsubscribe = onSnapshot(
          userRef,
          // Metadata changes are needed to see a local-only profile become server-confirmed
          // (hasPendingWrites true -> false); without them that transition emits nothing.
          { includeMetadataChanges: true },
          async (userSnap) => {
            if (disposed || activeUser?.uid !== currentUser.uid) return;
            clearProfileTimeout();
            const pendingWrite = userSnap.metadata?.hasPendingWrites === true;
            console.log(
              'AuthContext: userRef snapshot received. Exists:',
              userSnap.exists(),
              pendingWrite ? '(pending local write)' : '',
            );
            if (!sawCloudProfile && (pendingWrite || (bootstrapping && !userSnap.exists()))) {
              // New-workspace race (#124 retest 2026-11-01): the bootstrap writeBatch is
              // applied to the local cache before the server commits it. Publishing that
              // optimistic profile let Dashboard query vendors/assessments/org while the
              // server still had no users/{uid}, so every rule's get(users/uid) failed and
              // the first load showed "Dashboard data could not be loaded". Only a
              // server-confirmed profile may unlock tenant reads. Rollback snapshots
              // (exists=false) seen while our own bootstrap is in flight are ignored too;
              // the bootstrap result decides the next step.
              return;
            }
            if (userSnap.exists()) {
              if (sawCloudProfile && pendingWrite === false && lastAppliedProfileJson !== null) {
                const json = JSON.stringify(userSnap.data());
                if (json === lastAppliedProfileJson) return; // metadata-only change
              }
              const cloudProfile = userSnap.data() as UserProfile;
              // An unclaimed invite can read the org only to finish the seat
              // transaction. Publishing the profile first let the app query
              // tenant data while seatCount was still short.
              if (cloudProfile.seatCountApplied === false && cloudProfile.organizationId) {
                if (pendingWrite) return;
                try {
                  await claimInviteSeat(currentUser.uid, cloudProfile.organizationId);
                  if (disposed || activeUser?.uid !== currentUser.uid) return;
                  const fresh = await getDoc(userRef);
                  if (disposed || activeUser?.uid !== currentUser.uid) return;
                  if (!fresh.exists()) return;
                  const settled = fresh.data() as UserProfile;
                  if (settled.seatCountApplied === false) {
                    throw new Error('seat claim left the marker false');
                  }
                  lastAppliedProfileJson = JSON.stringify(settled);
                  applyCloudProfile(currentUser, settled);
                } catch (claimErr) {
                  console.error('AuthContext: seat claim failed', claimErr);
                  if (!sawCloudProfile) {
                    // Every seat taken is not a connection fault: retrying cannot help,
                    // and "check your connection" sent the person the wrong way.
                    const full = await inviteWorkspaceIsFull(cloudProfile.organizationId);
                    if (disposed || activeUser?.uid !== currentUser.uid) return;
                    if (full) {
                      setProfileError(INVITE_NO_SEAT_MESSAGE);
                      setLoading(false);
                      return;
                    }
                    scheduleHostedRetry(currentUser, 'seat-claim-failed');
                  }
                }
                return;
              }
              lastAppliedProfileJson = JSON.stringify(cloudProfile);
              applyCloudProfile(currentUser, cloudProfile);
            } else if (sawCloudProfile) {
              console.warn('AuthContext: Cloud profile disappeared after load — clearing session profile.');
              clearOnboardingAck(currentUser.uid);
              sawCloudProfile = false;
              lastAppliedProfileJson = null;
              setProfile(null);
              setLoading(false);
            } else {
              console.log('AuthContext: Profile missing for authenticated user, attempting auto-initialization...');
              bootstrapping = true;
              // Company sign-in (issue 532): a person who came through their company's provider is
              // put into that company's workspace by the server. This browser must not create a
              // new workspace for them, also not when the server says no.
              let companySession = false;
              if (companySignInEnabled()) {
                try {
                  companySession = await isCompanySignInSession(currentUser);
                } catch {
                  // Not known how this session was opened: try again, create nothing.
                  bootstrapping = false;
                  if (disposed || activeUser?.uid !== currentUser.uid) return;
                  scheduleHostedRetry(currentUser, 'company-sign-in-failed');
                  return;
                }
              }
              if (companySession) {
                try {
                  const outcome = await completeCompanySignIn();
                  if (disposed || activeUser?.uid !== currentUser.uid) return;
                  const refusal = companySignInProfileMessage(outcome);
                  if (refusal) {
                    bootstrapping = false;
                    setProfileError(refusal);
                    setLoading(false);
                    return;
                  }
                  // The server may have confirmed the address; the rules read that from a fresh token.
                  await currentUser.getIdToken(true).catch(() => undefined);
                  bootstrapping = false;
                  if (!disposed && activeUser?.uid === currentUser.uid && !sawCloudProfile) {
                    attachProfileListener(currentUser);
                  }
                } catch {
                  bootstrapping = false;
                  if (disposed || activeUser?.uid !== currentUser.uid) return;
                  scheduleHostedRetry(currentUser, 'company-sign-in-failed');
                }
                return;
              }
              try {
                await bootstrapUserProfile(currentUser.uid, {
                  email: currentUser.email,
                  displayName: currentUser.displayName || 'New User',
                  emailVerified: currentUser.emailVerified,
                });
                bootstrapping = false;
                console.log('AuthContext: Auto-created/joined organization + user profile successfully');
                // Normally the server-confirmed doc arrives on this listener as a snapshot
                // with hasPendingWrites=false (includeMetadataChanges above). If it has not
                // been published yet, re-attach: the commit is acknowledged, so a fresh
                // listener reads the committed profile instead of waiting forever.
                if (!disposed && activeUser?.uid === currentUser.uid && !sawCloudProfile) {
                  attachProfileListener(currentUser);
                }
              } catch (initErr: any) {
                bootstrapping = false;
                if (disposed || activeUser?.uid !== currentUser.uid) return;
                if (initErr?.code === 'invite-email-unverified') {
                  // Not a failure to retry: the user must verify, then press Retry.
                  setProfileError(INVITE_EMAIL_UNVERIFIED_MESSAGE);
                  setLoading(false);
                  return;
                }
                console.error('AuthContext: Auto-initialization failed:', initErr);
                if (initErr?.code === 'permission-denied') {
                  try {
                    handleFirestoreError(initErr, OperationType.WRITE, 'profile_auto_init');
                  } catch {
                    /* logged above; intentionally not re-thrown */
                  }
                }
                if (shouldUseLocalProfileFallback()) {
                  const local = applyLocalProfileFallback(currentUser, { onboarded: false });
                  setProfile(local);
                  setLoading(false);
                } else {
                  scheduleHostedRetry(currentUser, 'bootstrap-failed');
                }
              }
            }
          },
          (error) => {
            if (disposed || activeUser?.uid !== currentUser.uid) return;
            console.error('AuthContext: Snapshot listener error:', error);
            clearProfileTimeout();
            if (shouldUseLocalProfileFallback()) {
              if (isDbMissingError(error) || error.code === 'permission-denied') {
                const local = applyLocalProfileFallback(currentUser);
                setProfile(local);
              }
              setLoading(false);
              return;
            }
            // Hosted: never invent local_org_*. Preserve last good cloud profile.
            scheduleHostedRetry(currentUser, error?.code || 'listener-error');
          },
        );
      } catch (error) {
        console.error('Error setting up profile listener:', error);
        if (shouldUseLocalProfileFallback()) {
          const local = applyLocalProfileFallback(currentUser);
          setProfile(local);
          setLoading(false);
        } else {
          scheduleHostedRetry(currentUser, 'attach-failed');
        }
      }
    };

    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      clearProfileTimeout();
      clearRetryTimer();
      detachProfileListener();
      attempt = 0;
      sawCloudProfile = false;
      bootstrapping = false;
      lastAppliedProfileJson = null;

      refreshGeneration.current += 1;
      setVerificationRefreshError(null);
      const nextUid = currentUser?.uid ?? null;
      if (previousUid && previousUid !== nextUid) {
        clearOnboardingAck(previousUid);
      }
      if (!nextUid) {
        clearAllOnboardingAcks();
      }
      previousUid = nextUid;
      activeUser = currentUser;

      setUser(currentUser);
      setProfileError(null);
      retryProfileLoadRef.current = null;

      if (currentUser) {
        if (isPortalUid(currentUser.uid)) {
          setProfile(null);
          setLoading(false);
          return;
        }
        setProfile(null);
        setLoading(true);
        retryProfileLoadRef.current = () => {
          if (disposed || activeUser?.uid !== currentUser.uid) return;
          attempt = 0;
          setProfileError(null);
          if (!sawCloudProfile) {
            setLoading(true);
          }
          clearRetryTimer();
          attachProfileListener(currentUser);
        };
        attachProfileListener(currentUser);
      } else {
        setProfile(null);
        setLoading(false);
      }
    });

    return () => {
      disposed = true;
      disposedRef.current = true;
      refreshGeneration.current += 1;
      unsubscribe();
      detachProfileListener();
      clearProfileTimeout();
      clearRetryTimer();
      retryProfileLoadRef.current = null;
      clearAllOnboardingAcks();
    };
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        loading,
        profileError,
        retryProfileLoad,
        refreshVerification,
        verificationRefreshError,
        verificationRevision,
        acknowledgeDurableOnboarding,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
