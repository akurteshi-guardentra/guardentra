import { initializeApp } from 'firebase/app';
import {
  initializeAuth,
  browserLocalPersistence,
  browserSessionPersistence,
  indexedDBLocalPersistence,
  browserPopupRedirectResolver,
  connectAuthEmulator,
} from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { getStorage, connectStorageEmulator } from 'firebase/storage';
import demoConfig from '../firebase-applet-config.json';
import { resolveFirebaseClientConfig } from './lib/firebaseClientConfig';
import { deferPopupResolver } from './lib/deferredPopupResolver';
import { assertLocalEmulatorAllowed, LOCAL_EMULATOR_ENDPOINTS } from './lib/localEmulatorGuard';

/**
 * Prefer a complete VITE_FIREBASE_* set per environment.
 * Production builds fail closed — no field-by-field demo JSON merge
 * (see docs/ENVIRONMENTS.md).
 */
const firebaseConfig = resolveFirebaseClientConfig(import.meta.env, demoConfig, {
  log: (message) => {
    // Safe diagnostics only (projectId + environment) — never API keys.
    console.info(message);
  },
});

const app = initializeApp(firebaseConfig);
export const db = firebaseConfig.firestoreDatabaseId
  ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
  : getFirestore(app);
// Same result as the old `getAuth` + `setPersistence(browserLocalPersistence)`:
// the session lives in local storage (an existing session found in the other
// stores is moved there), so nobody is signed out by this change. The resolver
// is wrapped so start-up does not wait for Google's sign-in frame; the sign-in
// screen loads that frame itself (see lib/deferredPopupResolver.ts).
export const auth = initializeAuth(app, {
  persistence: [browserLocalPersistence, indexedDBLocalPersistence, browserSessionPersistence],
  popupRedirectResolver: deferPopupResolver(browserPopupRedirectResolver),
});
export const storage = getStorage(app);

if (
  assertLocalEmulatorAllowed({
    dev: Boolean(import.meta.env.DEV),
    flag: import.meta.env.VITE_USE_LOCAL_EMULATORS,
    projectId: firebaseConfig.projectId,
  })
) {
  connectAuthEmulator(auth, LOCAL_EMULATOR_ENDPOINTS.authUrl, { disableWarnings: true });
  connectFirestoreEmulator(db, LOCAL_EMULATOR_ENDPOINTS.firestoreHost, LOCAL_EMULATOR_ENDPOINTS.firestorePort);
  connectStorageEmulator(storage, LOCAL_EMULATOR_ENDPOINTS.storageHost, LOCAL_EMULATOR_ENDPOINTS.storagePort);
  console.info('Guardentra local synthetic emulators attached. Not staging or production.');
}
