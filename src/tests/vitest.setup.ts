import '@testing-library/jest-dom';
import { vi } from 'vitest';

// Dummy key so importing src/firebase.ts in component tests does not throw.
// Must look like a real Web API key shape (AIza…, length > 20); never a live secret.
vi.stubEnv('VITE_FIREBASE_API_KEY', 'AIzaSyDummyVitestFirebaseKey000');

// Mock Firebase
vi.mock('firebase/app', () => ({
  initializeApp: vi.fn(() => ({ name: '[DEFAULT]' })),
  getApp: vi.fn(() => ({ name: '[DEFAULT]' })),
}));

vi.mock('firebase/auth', () => ({
  getAuth: vi.fn(() => ({
    currentUser: { uid: 'test-user', email: 'test@example.com' },
  })),
  initializeAuth: vi.fn(() => ({
    currentUser: { uid: 'test-user', email: 'test@example.com' },
  })),
  indexedDBLocalPersistence: 'indexedDBLocalPersistence',
  browserSessionPersistence: 'browserSessionPersistence',
  browserPopupRedirectResolver: undefined,
  onAuthStateChanged: vi.fn((auth, cb) => {
    cb({ uid: 'test-user', email: 'test@example.com' });
    return vi.fn();
  }),
  signInWithPopup: vi.fn(),
  signInAnonymously: vi.fn(() => Promise.resolve({ user: { uid: 'anon' } })),
  signOut: vi.fn(),
  sendEmailVerification: vi.fn(async () => undefined),
  GoogleAuthProvider: vi.fn(),
  // Company sign-in (issue 532).
  SAMLAuthProvider: vi.fn(),
  linkWithPopup: vi.fn(),
  setPersistence: vi.fn(() => Promise.resolve()),
  browserLocalPersistence: 'browserLocalPersistence',
}));

vi.mock('firebase/firestore', () => ({
  getFirestore: vi.fn(),
  collection: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
  onSnapshot: vi.fn((ref, optsOrCb, maybeCb) => {
    // Real signature allows onSnapshot(ref, options, onNext, onError).
    const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb;
    // Default snapshot for users
    if (ref && ref.path && ref.path.includes('users')) {
      cb({ 
        exists: () => true, 
        data: () => ({ 
          organizationId: 'test-org',
          onboarded: true,
          role: 'admin',
          displayName: 'Test User',
          email: 'test@example.com'
        }) 
      });
    } else {
      cb({ docs: [], size: 0, forEach: (fn: any) => [] });
    }
    return vi.fn();
  }),
  addDoc: vi.fn(),
  setDoc: vi.fn(() => Promise.resolve()),
  updateDoc: vi.fn(() => Promise.resolve()),
  // The vendor portal saves one field per changed question (#436 B8).
  FieldPath: class FieldPath {
    segments: string[];
    constructor(...segments: string[]) {
      this.segments = segments;
    }
  },
  deleteField: vi.fn(() => ({ __deleteField: true })),
  doc: vi.fn((db, coll, id) => ({ id, collection: coll, path: `${coll}/${id}` })),
  getDocs: vi.fn(() => Promise.resolve({ docs: [], size: 0, empty: true })),
  getDocsFromServer: vi.fn(() => Promise.resolve({ docs: [], size: 0, empty: true })),
  getDoc: vi.fn(() => Promise.resolve({ exists: () => true, data: () => ({}) })),
  getDocFromServer: vi.fn(() => Promise.resolve({ exists: () => false, data: () => ({}) })),
  getDocFromCache: vi.fn(() => Promise.resolve({ exists: () => false, data: () => ({}) })),
  deleteDoc: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  // Sprint 3d/4c added writeBatch-based org/profile bootstrap (src/lib/orgBootstrap.ts)
  // — this was missing entirely before, though harmless since the onSnapshot mock
  // above always returns exists:()=>true for users/*, so that code path never
  // actually ran under the default mock. Still incomplete: collection/query/where
  // are bare stubs (return undefined), so a future test exercising the pending-invite
  // lookup in bootstrapUserProfile will need those fleshed out too, not just this.
  writeBatch: vi.fn(() => ({
    set: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    commit: vi.fn(() => Promise.resolve()),
  })),
}));

vi.mock('firebase/storage', () => ({
  getStorage: vi.fn(() => ({})),
  ref: vi.fn(),
  uploadBytes: vi.fn(),
  getDownloadURL: vi.fn(() => Promise.resolve('https://example.com/file.pdf')),
}));

/**
 * Mock @google/genai — deliberately minimal.
 *
 * This used to carry an elaborate `getGenerativeModel` / `models.generateContent`
 * implementation with prompt-keyed canned responses. All of it was dead, and
 * misleadingly so (docs/KNOWN_ISSUES.md #2): Sprint 0 moved 15 of the 16 components
 * that called Gemini onto `fetch('/api/ai/generate')`, which the fetch mock below
 * intercepts instead. The one remaining client-side consumer is LiveAssistant.tsx,
 * and it calls `ai.live.connect()` — the Live API — which that mock never provided.
 * So it simultaneously mocked things nothing calls and failed to mock the thing
 * something does.
 *
 * What is actually imported from this package on the client:
 *   LiveAssistant.tsx → GoogleGenAI, LiveServerMessage (type only), Modality
 *
 * No test currently renders LiveAssistant, so this exists to keep the import
 * resolvable and give a future test a seam to work against. `live.connect` resolves
 * to a session stub rather than throwing, so rendering the component will not blow up.
 */
vi.mock('@google/genai', () => ({
  GoogleGenAI: vi.fn().mockImplementation(() => ({
    live: {
      connect: vi.fn(() =>
        Promise.resolve({
          sendRealtimeInput: vi.fn(),
          sendClientContent: vi.fn(),
          close: vi.fn(),
        }),
      ),
    },
  })),
  Modality: {
    AUDIO: 'AUDIO',
    TEXT: 'TEXT',
    IMAGE: 'IMAGE',
  },
}));

// Mock /api/ai/generate — Sprint 0 moved ~15 components off the direct @google/genai
// client-side call (mocked above) onto this server proxy instead. Same canned
// responses as the @google/genai mock, keyed on the same prompt substrings, so
// existing tests (e.g. Dashboard.test.tsx's "Mocked AI Briefing" expectation) keep
// working against the new call path. See docs/KNOWN_ISSUES.md #2.
const realFetch = global.fetch;
global.fetch = vi.fn((input: any, init?: any) => {
  const url = typeof input === 'string' ? input : input?.url || '';
  if (!url.includes('/api/ai/generate')) {
    return realFetch ? realFetch(input, init) : Promise.reject(new Error(`Unmocked fetch: ${url}`));
  }

  const body = init?.body ? JSON.parse(init.body) : {};
  const p = String(body.prompt || '').toLowerCase();
  let text = '';
  if (p.includes('brief')) {
    text = JSON.stringify({ briefing: 'Mocked AI Briefing', priorities: ['Fix tests', 'Build UI'] });
  } else if (p.includes('incident response playbook')) {
    text = JSON.stringify({ incident_type: 'Security Breach', severity: 'High', steps: [], communications: [], evidence_to_collect: [] });
  } else if (p.includes('predict 4 high-probability')) {
    text = JSON.stringify([{ title: 'AI Risk 1', severity: 'High', impact: 'Significant', likelihood: 'Frequent', category: 'Operational' }]);
  } else {
    text = JSON.stringify({ result: 'Generic AI response' });
  }

  return Promise.resolve({
    ok: true,
    status: 200,
    json: () => Promise.resolve({ text }),
  } as Response);
}) as typeof fetch;
