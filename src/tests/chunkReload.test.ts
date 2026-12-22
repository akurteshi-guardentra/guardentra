import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHUNK_RELOAD_KEY,
  RELOAD_WINDOW_MS,
  claimChunkReload,
  isChunkLoadError,
  isLeavingPage,
  reloadOnceForChunkError,
  __resetChunkReloadForTests,
} from '../lib/chunkReload';

function memoryStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? (m.get(k) as string) : null),
    setItem: (k: string, v: string) => void m.set(k, v),
  };
}

describe('isChunkLoadError', () => {
  it('matches stale-chunk failures from Chrome, Firefox, Safari and Vite', () => {
    for (const msg of [
      'Failed to fetch dynamically imported module: https://x/assets/VendorRisk-abc.js',
      'error loading dynamically imported module',
      'Importing a module script failed.',
      'Unable to preload CSS for /assets/index-abc.css',
      'Loading chunk 12 failed.',
    ]) {
      expect(isChunkLoadError(new TypeError(msg)), msg).toBe(true);
    }
    expect(isChunkLoadError({ name: 'ChunkLoadError', message: '' })).toBe(true);
    // Module link errors from version skew (Chrome, Firefox, Safari wording).
    for (const msg of [
      "The requested module '/assets/firebase-abc.js' does not provide an export named 't'",
      'ambiguous indirect export: t',
      "Importing binding name 't' is not found.",
      'import not found: t',
    ]) {
      expect(isChunkLoadError(new SyntaxError(msg)), msg).toBe(true);
    }
    expect(isChunkLoadError(new SyntaxError("Unexpected token '<'"))).toBe(true);
  });

  it('treats a script file that arrived cut off as a stale chunk (staging, 19 Dec 2026)', () => {
    for (const msg of [
      'Unexpected end of input', // Chrome
      'Invalid or unexpected token', // Chrome, cut inside a string
      'Unexpected end of script', // Safari
      'Unexpected EOF', // Safari
      'expected expression, got end of script', // Firefox
      'unterminated string literal', // Firefox
      'Unterminated template literal', // Chrome, cut inside a template
      'unterminated regular expression literal', // Firefox
    ]) {
      expect(isChunkLoadError(new SyntaxError(msg)), msg).toBe(true);
      // Only as a SyntaxError: the same words in another error are not a module parse failure.
      expect(isChunkLoadError(new Error(msg)), `Error: ${msg}`).toBe(false);
    }
  });

  it('does not treat JSON or regex syntax errors as stale chunks', () => {
    expect(isChunkLoadError(new SyntaxError('Unexpected token \'<\', "<!doctype "... is not valid JSON'))).toBe(false);
    expect(isChunkLoadError(new SyntaxError('Unexpected end of JSON input'))).toBe(false);
    expect(isChunkLoadError(new SyntaxError('Invalid regular expression: /(/: Unterminated group'))).toBe(false);
    expect(isChunkLoadError(new SyntaxError('Unexpected token < in JSON at position 0'))).toBe(false);
    expect(isChunkLoadError(new SyntaxError("JSON Parse error: Unrecognized token '<'"))).toBe(false);
    expect(isChunkLoadError(new SyntaxError('JSON.parse: unexpected character at line 1 column 1 of the JSON data'))).toBe(false);
    // Cut-off JSON (an API response) is never a stale chunk.
    expect(isChunkLoadError(new SyntaxError('JSON Parse error: Unexpected EOF'))).toBe(false);
    expect(isChunkLoadError(new SyntaxError('JSON.parse: unexpected end of data at line 1 column 1 of the JSON data'))).toBe(false);
    expect(isChunkLoadError(new SyntaxError('JSON Parse error: Unterminated string'))).toBe(false);
    // A DOMException SyntaxError (invalid selector) is an app bug, not a load failure.
    expect(isChunkLoadError({ name: 'SyntaxError', message: "Failed to execute 'querySelector' on 'Document': 'a[' is not a valid selector." })).toBe(false);
    // Only HTML-looking or cut-off module bodies, not any parse error (e.g. eval of bad code).
    expect(isChunkLoadError(new SyntaxError("Unexpected token '}'"))).toBe(false);
    // Generic sentences are not module link errors.
    expect(isChunkLoadError(new Error('Vendor import not found'))).toBe(false);
  });

  it('does not match ordinary errors (no reload for app bugs or API failures)', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch'))).toBe(false);
    expect(isChunkLoadError(new Error('permission-denied'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});

describe('claimChunkReload loop guard', () => {
  it('allows one reload, then refuses inside the window, then allows again after it', () => {
    const s = memoryStore();
    const t0 = 1_000_000;
    expect(claimChunkReload(s, t0)).toBe(true);
    expect(s.getItem(CHUNK_RELOAD_KEY)).toBe(String(t0));
    expect(claimChunkReload(s, t0 + 1_000)).toBe(false);
    expect(claimChunkReload(s, t0 + RELOAD_WINDOW_MS - 1)).toBe(false);
    expect(claimChunkReload(s, t0 + RELOAD_WINDOW_MS)).toBe(true);
  });

  it('never reloads without working storage (no guard means no auto reload)', () => {
    expect(claimChunkReload(null)).toBe(false);
    const broken = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceeded');
      },
    };
    expect(claimChunkReload(broken)).toBe(false);
  });

  it('treats a garbage or future timestamp safely', () => {
    const s = memoryStore();
    s.setItem(CHUNK_RELOAD_KEY, 'not-a-number');
    expect(claimChunkReload(s, 5_000)).toBe(true);
    s.setItem(CHUNK_RELOAD_KEY, String(10_000_000));
    // Clock moved backwards: do not get stuck forever.
    expect(claimChunkReload(s, 5_000)).toBe(true);
  });
});

describe('reloadOnceForChunkError', () => {
  const reload = vi.fn();
  beforeEach(() => {
    sessionStorage.clear();
    __resetChunkReloadForTests();
    reload.mockReset();
    vi.stubGlobal('location', { ...window.location, reload, href: 'http://localhost/vendors' });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reloads once for a chunk error; later failures in the same page do not reload again', () => {
    const err = new TypeError('Failed to fetch dynamically imported module: /assets/x.js');
    expect(reloadOnceForChunkError(err)).toBe(true);
    // Same page, reload still in flight: reports "reloading", no second reload.
    expect(reloadOnceForChunkError(err)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    // Next page load inside the window: guard refuses.
    __resetChunkReloadForTests();
    expect(reloadOnceForChunkError(err)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('still reloads once for a route that fails while a chunk warm-up is pending', () => {
    // boot-recovery.js is muted during warm-ups (routePreload.ts); the boundary path is not.
    const w = window as Window & { __guardentraWarmups?: number };
    w.__guardentraWarmups = 2;
    try {
      const err = new TypeError('Failed to fetch dynamically imported module: /assets/AppAuthenticated-x.js');
      expect(reloadOnceForChunkError(err)).toBe(true);
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      delete w.__guardentraWarmups;
    }
  });

  it('does not reload for other errors', () => {
    expect(reloadOnceForChunkError(new Error('boom'))).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not reload while the page is being left, and keeps the one automatic reload for later', () => {
    // Safari cancels running chunk downloads when the person navigates away and reports
    // each as a failed import (staging, 22 Dec 2026). A reload would cancel their navigation.
    const w = window as Window & { __guardentraBootRecovery?: { isLeaving?: () => boolean } };
    let leaving = true;
    w.__guardentraBootRecovery = { isLeaving: () => leaving };
    try {
      const err = new TypeError('Importing a module script failed.');
      expect(isLeavingPage()).toBe(true);
      expect(reloadOnceForChunkError(err)).toBe(false);
      expect(reload).not.toHaveBeenCalled();
      expect(sessionStorage.getItem(CHUNK_RELOAD_KEY)).toBeNull();
      // The page stayed after all (or this is a later failure): recovery works as before.
      leaving = false;
      expect(reloadOnceForChunkError(err)).toBe(true);
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      delete w.__guardentraBootRecovery;
    }
  });

  it('treats a missing or broken boot script as "not leaving"', () => {
    const w = window as Window & { __guardentraBootRecovery?: unknown };
    expect(isLeavingPage()).toBe(false);
    w.__guardentraBootRecovery = {
      isLeaving: () => {
        throw new Error('boom');
      },
    };
    try {
      expect(isLeavingPage()).toBe(false);
    } finally {
      delete w.__guardentraBootRecovery;
    }
  });
});

describe('public/boot-recovery.js', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../../public/boot-recovery.js'), 'utf8');
  const html = fs.readFileSync(path.resolve(__dirname, '../../index.html'), 'utf8');

  type Listener = (e: unknown) => void;
  // Each load() is a fresh page; pass the previous store to model a reload in the same tab.
  function load(prev?: { store: ReturnType<typeof memoryStore>; reload: ReturnType<typeof vi.fn> }) {
    const listeners: Record<string, Listener[]> = {};
    const reload = prev?.reload ?? vi.fn();
    const store = prev?.store ?? memoryStore();
    const fakeWindow = {
      sessionStorage: store,
      location: { href: 'https://app.example/vendors', reload },
      document,
      addEventListener: (type: string, fn: Listener) => {
        (listeners[type] ||= []).push(fn);
      },
    } as Record<string, unknown>;
    // The file is a classic IIFE over `window`.
    new Function('window', src)(fakeWindow);
    const fire = (type: string, event: unknown) => (listeners[type] || []).forEach((fn) => fn(event));
    return { fakeWindow, reload, store, fire, listeners };
  }

  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('is loaded as a same-origin classic script before the app bundle (CSP script-src self)', () => {
    const boot = html.indexOf('<script src="/boot-recovery.js"></script>');
    const app = html.indexOf('<script type="module"');
    expect(boot).toBeGreaterThan(-1);
    expect(boot).toBeLessThan(app);
    expect(src).not.toMatch(/\bon(click|error|load)\s*=/);
    expect(src).not.toMatch(/\beval\(/);
  });

  it('does not reload or show a notice when a font preload fails', () => {
    const { reload, fire } = load();
    const font = document.createElement('link');
    font.rel = 'preload';
    font.setAttribute('as', 'font');
    font.href = 'https://app.example/assets/inter-latin-wght-normal-abc.woff2';
    fire('error', { target: font });
    expect(reload).not.toHaveBeenCalled();
    expect(document.getElementById('guardentra-boot-recovery')).toBeNull();
  });

  it('still reloads when a stylesheet or modulepreload link under /assets fails', () => {
    for (const rel of ['stylesheet', 'modulepreload']) {
      const { reload, fire } = load();
      const link = document.createElement('link');
      link.rel = rel;
      link.href = 'https://app.example/assets/index-abc.css';
      fire('error', { target: link });
      expect(reload).toHaveBeenCalledTimes(1);
    }
  });

  it('ignores load failures while the app is only warming up chunks, and acts again afterwards', () => {
    const { reload, fire, fakeWindow, store } = load();
    const failure = { payload: new TypeError('Failed to fetch dynamically imported module: /assets/Login-abc.js') };
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    link.href = 'https://app.example/assets/Login-abc.js';
    fakeWindow.__guardentraWarmups = 2;
    fire('vite:preloadError', failure);
    fire('error', { target: link });
    expect(reload).not.toHaveBeenCalled();
    // The one automatic reload was not spent.
    expect(store.getItem('guardentra_chunk_reload_at')).toBeNull();
    expect(document.getElementById('guardentra-boot-recovery')).toBeNull();
    fakeWindow.__guardentraWarmups = 0;
    fire('vite:preloadError', failure);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads once when a hashed /assets script fails, then shows a manual Reload notice', () => {
    const page1 = load();
    const script = document.createElement('script');
    script.src = 'https://app.example/assets/index-abc.js';
    page1.fire('error', { target: script });
    expect(page1.reload).toHaveBeenCalledTimes(1);
    // After the reload (same tab, same sessionStorage) it fails again.
    const { reload, fire } = load(page1);
    fire('error', { target: script });
    expect(reload).toHaveBeenCalledTimes(1);
    const notice = document.getElementById('guardentra-boot-recovery');
    expect(notice?.textContent).toMatch(/could not finish loading/);
    (notice?.querySelector('button') as HTMLButtonElement).click();
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('handles the burst of failures from one stale load with one reload and no notice', () => {
    const { reload, fire } = load();
    for (const name of ['index-abc.js', 'react-vendor-abc.js']) {
      const script = document.createElement('script');
      script.src = `https://app.example/assets/${name}`;
      fire('error', { target: script });
    }
    const preload = {
      payload: new TypeError('Failed to fetch dynamically imported module: /assets/AppAuthenticated-x.js'),
      preventDefault: vi.fn(),
    };
    fire('vite:preloadError', preload);
    expect(reload).toHaveBeenCalledTimes(1);
    // Never cancelled: the rejection must reach React (see boot-recovery.js).
    expect(preload.preventDefault).not.toHaveBeenCalled();
    expect(document.getElementById('guardentra-boot-recovery')).toBeNull();
  });

  it('does not add its notice when React already rendered (the boundary card covers it)', () => {
    const page1 = load();
    const script = document.createElement('script');
    script.src = 'https://app.example/assets/index-abc.js';
    page1.fire('error', { target: script });
    const rootEl = document.createElement('div');
    rootEl.id = 'root';
    rootEl.appendChild(document.createElement('main'));
    document.body.appendChild(rootEl);
    const page2 = load(page1);
    page2.fire('error', { target: script });
    expect(page1.reload).toHaveBeenCalledTimes(1);
    expect(document.getElementById('guardentra-boot-recovery')).toBeNull();
  });

  describe('while the page is being left', () => {
    const cancelled = new TypeError('Importing a module script failed.');
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-22T09:00:00Z'));
    });
    afterEach(() => vi.useRealTimers());

    it.each(['beforeunload', 'pagehide'])('ignores cancelled downloads after %s', (signal) => {
      const { reload, fire, store, fakeWindow } = load();
      const script = document.createElement('script');
      script.src = 'https://app.example/assets/Settings-abc.js';
      fire(signal, {});
      const api = fakeWindow.__guardentraBootRecovery as { isLeaving: () => boolean };
      expect(api.isLeaving()).toBe(true);
      fire('unhandledrejection', { reason: cancelled });
      fire('vite:preloadError', { payload: cancelled });
      fire('error', { target: script });
      expect(reload).not.toHaveBeenCalled();
      // The one automatic reload was not spent, and no notice was added.
      expect(store.getItem('guardentra_chunk_reload_at')).toBeNull();
      expect(document.getElementById('guardentra-boot-recovery')).toBeNull();
    });

    it('recovers again when the page stayed: after a few seconds, or when it comes back from the page cache', () => {
      const first = load();
      first.fire('beforeunload', {});
      first.fire('unhandledrejection', { reason: cancelled });
      expect(first.reload).not.toHaveBeenCalled();
      vi.advanceTimersByTime(5000);
      first.fire('unhandledrejection', { reason: cancelled });
      expect(first.reload).toHaveBeenCalledTimes(1);

      const second = load();
      second.fire('pagehide', {});
      // The first pageshow of an ordinary load does not clear the mark; a page-cache restore does.
      second.fire('pageshow', { persisted: false });
      second.fire('unhandledrejection', { reason: cancelled });
      expect(second.reload).not.toHaveBeenCalled();
      second.fire('pageshow', { persisted: true });
      second.fire('unhandledrejection', { reason: cancelled });
      expect(second.reload).toHaveBeenCalledTimes(1);
    });

    it('recovers when the clock went backwards after the page announced leaving', () => {
      const { reload, fire } = load();
      fire('beforeunload', {});
      vi.setSystemTime(new Date('2026-12-22T08:00:00Z'));
      fire('unhandledrejection', { reason: cancelled });
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('its own reload comes first: failures after it started stay quiet even though the page is now leaving', () => {
      const { reload, fire, fakeWindow } = load();
      const stale = { payload: new TypeError('Failed to fetch dynamically imported module: /assets/Settings-old.js') };
      fire('vite:preloadError', stale);
      fire('beforeunload', {});
      const api = fakeWindow.__guardentraBootRecovery as { recover: (o?: unknown) => boolean };
      expect(api.recover({ reactHandles: true })).toBe(true);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('still reloads for a stale file after a rollout when nobody is leaving', () => {
      const { reload, fire } = load();
      fire('vite:preloadError', {
        payload: new TypeError('Failed to fetch dynamically imported module: /assets/Settings-old.js'),
      });
      expect(reload).toHaveBeenCalledTimes(1);
    });
  });

  it('reloads for an uncaught module export mismatch', () => {
    const { reload, fire } = load();
    fire('unhandledrejection', {
      reason: new SyntaxError("The requested module '/assets/firebase-abc.js' does not provide an export named 't'"),
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('ignores /assets files from another origin', () => {
    const { reload, fire } = load();
    const cdn = document.createElement('script');
    cdn.src = 'https://cdn.example/assets/x.js';
    fire('error', { target: cdn });
    expect(reload).not.toHaveBeenCalled();
  });

  it('waits for the DOM before showing the notice when the page is still parsing', () => {
    const { fakeWindow } = load();
    const api = fakeWindow.__guardentraBootRecovery as { recover: () => boolean };
    // Use up the guard, then simulate a still-loading document.
    (fakeWindow.sessionStorage as { setItem: (k: string, v: string) => void }).setItem(CHUNK_RELOAD_KEY, String(Date.now()));
    let ready: (() => void) | undefined;
    const fakeDoc = {
      readyState: 'loading',
      addEventListener: (t: string, fn: () => void) => { if (t === 'DOMContentLoaded') ready = fn; },
      body: document.body,
      getElementById: document.getElementById.bind(document),
      createElement: document.createElement.bind(document),
    };
    fakeWindow.document = fakeDoc;
    expect(api.recover()).toBe(false);
    expect(document.getElementById('guardentra-boot-recovery')).toBeNull();
    ready?.();
    expect(document.getElementById('guardentra-boot-recovery')).not.toBeNull();
  });

  it('matches exactly the same errors as the in-app guard', () => {
    const { fakeWindow } = load();
    const api = fakeWindow.__guardentraBootRecovery as { isChunkLoadError: (e: unknown) => boolean };
    for (const msg of [
      'Failed to fetch dynamically imported module: /assets/a.js',
      'error loading dynamically imported module',
      'Importing a module script failed.',
      'Unable to preload CSS for /assets/a.css',
      'Loading chunk 3 failed.',
      "The requested module '/assets/a.js' does not provide an export named 'x'",
      'Failed to fetch',
      'permission-denied',
      'Missing Firebase Web API key',
      "Unexpected token '<'",
      'Unexpected end of JSON input',
      'Unexpected end of input',
      'Invalid or unexpected token',
      'Unexpected end of script',
      'Unexpected EOF',
      'expected expression, got end of script',
      'unterminated string literal',
      "Unexpected token '}'",
      'Invalid regular expression: /(/: Unterminated group',
      'JSON Parse error: Unexpected EOF',
      'JSON.parse: unexpected end of data at line 1 column 1 of the JSON data',
    ]) {
      for (const e of [new TypeError(msg), new SyntaxError(msg)]) {
        expect(api.isChunkLoadError(e), `${e.name}: ${msg}`).toBe(isChunkLoadError(e));
      }
    }
  });

  it('replaces the cached /assets copies before the automatic reload (cut-off file kept as immutable)', async () => {
    const { fakeWindow, reload, fire } = load();
    const fetched: Array<{ url: string; cache?: string }> = [];
    fakeWindow.performance = {
      getEntriesByType: () => [
        { name: 'https://app.example/assets/Layout-abc.js' },
        { name: 'https://app.example/assets/Layout-abc.js' }, // duplicate
        { name: 'https://app.example/assets/index-abc.css' },
        { name: 'https://app.example/api/health' }, // not an asset
        { name: 'https://cdn.example/assets/other.js' }, // other origin
        { name: 'https://app.example/assets/logo.png' }, // not a script or stylesheet
      ],
    };
    fakeWindow.setTimeout = vi.fn();
    fakeWindow.fetch = vi.fn((url: string, init?: { cache?: string }) => {
      fetched.push({ url, cache: init?.cache });
      return Promise.resolve({ arrayBuffer: () => Promise.resolve(new ArrayBuffer(1)) });
    });
    fire('unhandledrejection', { reason: new SyntaxError('Unexpected end of input') });
    // The reload waits for the fresh copies.
    expect(reload).not.toHaveBeenCalled();
    expect(fetched).toEqual([
      { url: '/assets/Layout-abc.js', cache: 'reload' },
      { url: '/assets/index-abc.css', cache: 'reload' },
    ]);
    await new Promise((r) => setTimeout(r, 0));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('starts one refresh only, however often Reload is asked for, and reloads plainly without fetch', () => {
    const page = load();
    const api = page.fakeWindow.__guardentraBootRecovery as { reloadFresh: () => void };
    page.fakeWindow.performance = { getEntriesByType: () => [{ name: 'https://app.example/assets/a-1.js' }] };
    page.fakeWindow.setTimeout = vi.fn();
    page.fakeWindow.fetch = vi.fn(() => new Promise(() => {}));
    api.reloadFresh();
    api.reloadFresh();
    api.reloadFresh();
    expect(page.fakeWindow.fetch).toHaveBeenCalledTimes(1);
    expect(page.reload).not.toHaveBeenCalled();

    // No fetch available (very old browser): a plain reload, at once.
    const plain = load();
    (plain.fakeWindow.__guardentraBootRecovery as { reloadFresh: () => void }).reloadFresh();
    expect(plain.reload).toHaveBeenCalledTimes(1);
  });

  it('still reloads when a fresh copy cannot be fetched, and when the fetches hang', async () => {
    const failing = load();
    failing.fakeWindow.performance = { getEntriesByType: () => [{ name: 'https://app.example/assets/a-1.js' }] };
    failing.fakeWindow.setTimeout = vi.fn();
    failing.fakeWindow.fetch = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    failing.fire('unhandledrejection', { reason: new SyntaxError('Unexpected end of input') });
    await new Promise((r) => setTimeout(r, 0));
    expect(failing.reload).toHaveBeenCalledTimes(1);

    const hanging = load();
    let onTimeout: (() => void) | undefined;
    hanging.fakeWindow.performance = { getEntriesByType: () => [{ name: 'https://app.example/assets/a-1.js' }] };
    hanging.fakeWindow.setTimeout = vi.fn((fn: () => void) => { onTimeout = fn; });
    hanging.fakeWindow.fetch = vi.fn(() => new Promise(() => {}));
    hanging.fire('unhandledrejection', { reason: new SyntaxError('Unexpected end of input') });
    await new Promise((r) => setTimeout(r, 0));
    expect(hanging.reload).not.toHaveBeenCalled();
    onTimeout?.();
    onTimeout?.();
    expect(hanging.reload).toHaveBeenCalledTimes(1);
  });

  it('ignores errors from non-asset resources (images, third-party scripts)', () => {
    const { reload, fire } = load();
    const img = document.createElement('img');
    img.src = 'https://app.example/assets/logo.png';
    fire('error', { target: img });
    const ext = document.createElement('script');
    ext.src = 'https://apis.google.com/js/api.js';
    fire('error', { target: ext });
    fire('error', { target: window });
    expect(reload).not.toHaveBeenCalled();
  });

  it('handles vite:preloadError without ever cancelling it, and leaves the notice to React', () => {
    const page1 = load();
    const { reload, fire, store } = page1;
    const stale = new TypeError('Failed to fetch dynamically imported module: /assets/AppAuthenticated-x.js');
    // A lazy module that loaded but threw (app bug) must not trigger a reload.
    const appBug = { payload: new Error('Missing Firebase Web API key'), preventDefault: vi.fn() };
    fire('vite:preloadError', appBug);
    expect(reload).not.toHaveBeenCalled();
    expect(appBug.preventDefault).not.toHaveBeenCalled();
    const first = { payload: stale, preventDefault: vi.fn() };
    fire('vite:preloadError', first);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(first.preventDefault).not.toHaveBeenCalled();
    const page2 = load({ store, reload });
    const second = { payload: stale, preventDefault: vi.fn() };
    page2.fire('vite:preloadError', second);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(second.preventDefault).not.toHaveBeenCalled();
    // Guard spent: React's error card covers this path, so no second UI.
    expect(document.getElementById('guardentra-boot-recovery')).toBeNull();
  });

  it('reloads for an uncaught failed dynamic import but not for other rejections', () => {
    const { reload, fire } = load();
    fire('unhandledrejection', { reason: new Error('permission-denied') });
    expect(reload).not.toHaveBeenCalled();
    fire('unhandledrejection', { reason: new TypeError('Failed to fetch dynamically imported module: /assets/a.js') });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('shares the storage key and window with the in-app guard', () => {
    const { fakeWindow } = load();
    const api = fakeWindow.__guardentraBootRecovery as { KEY: string; RELOAD_WINDOW_MS: number };
    expect(api.KEY).toBe(CHUNK_RELOAD_KEY);
    expect(api.RELOAD_WINDOW_MS).toBe(RELOAD_WINDOW_MS);
  });
});
