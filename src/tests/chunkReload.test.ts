import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHUNK_RELOAD_KEY,
  RELOAD_WINDOW_MS,
  claimChunkReload,
  isChunkLoadError,
  reloadOnceForChunkError,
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
    reload.mockReset();
    vi.stubGlobal('location', { ...window.location, reload, href: 'http://localhost/vendors' });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reloads once for a chunk error and not again on the next failure', () => {
    const err = new TypeError('Failed to fetch dynamically imported module: /assets/x.js');
    expect(reloadOnceForChunkError(err)).toBe(true);
    expect(reloadOnceForChunkError(err)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload for other errors', () => {
    expect(reloadOnceForChunkError(new Error('boom'))).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('public/boot-recovery.js', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../../public/boot-recovery.js'), 'utf8');
  const html = fs.readFileSync(path.resolve(__dirname, '../../index.html'), 'utf8');

  type Listener = (e: unknown) => void;
  function load() {
    const listeners: Record<string, Listener[]> = {};
    const reload = vi.fn();
    const store = memoryStore();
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

  it('reloads once when a hashed /assets script fails, then shows a manual Reload notice', () => {
    const { reload, fire } = load();
    const script = document.createElement('script');
    script.src = 'https://app.example/assets/index-abc.js';
    fire('error', { target: script });
    expect(reload).toHaveBeenCalledTimes(1);
    fire('error', { target: script });
    expect(reload).toHaveBeenCalledTimes(1);
    const notice = document.getElementById('guardentra-boot-recovery');
    expect(notice?.textContent).toMatch(/could not finish loading/);
    (notice?.querySelector('button') as HTMLButtonElement).click();
    expect(reload).toHaveBeenCalledTimes(2);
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

  it('handles vite:preloadError and suppresses the throw only when it reloads', () => {
    const { reload, fire } = load();
    const stale = new TypeError('Failed to fetch dynamically imported module: /assets/AppAuthenticated-x.js');
    // A lazy module that loaded but threw (app bug) must not trigger a reload.
    const appBug = { payload: new Error('Missing Firebase Web API key'), preventDefault: vi.fn() };
    fire('vite:preloadError', appBug);
    expect(reload).not.toHaveBeenCalled();
    expect(appBug.preventDefault).not.toHaveBeenCalled();
    const first = { payload: stale, preventDefault: vi.fn() };
    fire('vite:preloadError', first);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(first.preventDefault).toHaveBeenCalled();
    const second = { payload: stale, preventDefault: vi.fn() };
    fire('vite:preloadError', second);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(second.preventDefault).not.toHaveBeenCalled();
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
