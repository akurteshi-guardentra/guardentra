import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Auth, PopupRedirectResolver } from 'firebase/auth';
import {
  deferPopupResolver,
  isPopupFrameReady,
  isPopupResolverDeferred,
  popupNeedsWarmFrame,
  resetDeferredPopupResolverForTests,
  warmPopupResolver,
} from '../lib/deferredPopupResolver';
import fs from 'node:fs';
import path from 'node:path';

const auth = { name: 'synthetic' } as unknown as Auth;

function fakeStock(proactive: boolean) {
  const initialize = vi.fn(async () => 'manager');
  class Stock {
    _initialize = initialize;
    get _shouldInitProactively() {
      return proactive;
    }
  }
  // The SDK's member lives on the prototype; mirror that.
  (Stock.prototype as unknown as { _initialize: unknown })._initialize = initialize;
  return { Stock: Stock as unknown as PopupRedirectResolver, initialize };
}

function instantiate(resolver: PopupRedirectResolver | undefined) {
  return new (resolver as unknown as new () => { _shouldInitProactively: boolean })();
}

afterEach(() => resetDeferredPopupResolverForTests());

describe('deferPopupResolver', () => {
  it('stops auth start-up from loading the Google frame, on phones too', () => {
    const { Stock, initialize } = fakeStock(true);
    const wrapped = deferPopupResolver(Stock);
    expect(wrapped).not.toBe(Stock);
    expect(instantiate(wrapped)._shouldInitProactively).toBe(false);
    expect(initialize).not.toHaveBeenCalled();
    expect(isPopupResolverDeferred()).toBe(true);
  });

  it('keeps every other member of the stock resolver', () => {
    const { Stock, initialize } = fakeStock(true);
    const instance = instantiate(deferPopupResolver(Stock)) as unknown as { _initialize: unknown };
    expect(instance._initialize).toBe(initialize);
    expect(instance).toBeInstanceOf(Stock as unknown as new () => object);
  });

  it.each([
    ['undefined', undefined],
    ['a plain object', {} as PopupRedirectResolver],
    ['a class without _initialize', class { get _shouldInitProactively() { return true; } } as unknown as PopupRedirectResolver],
    ['a class without the start-up getter', class { _initialize() { return Promise.resolve(); } } as unknown as PopupRedirectResolver],
    [
      'a class where the start-up flag is a plain value',
      (() => {
        class Plain { _initialize() { return Promise.resolve(); } }
        (Plain.prototype as unknown as { _shouldInitProactively: boolean })._shouldInitProactively = true;
        return Plain as unknown as PopupRedirectResolver;
      })(),
    ],
  ])('falls back to the stock resolver for %s', (_label, stock) => {
    expect(deferPopupResolver(stock)).toBe(stock);
    expect(isPopupResolverDeferred()).toBe(false);
  });
});

describe('warmPopupResolver', () => {
  it('loads the frame where the SDK would have loaded it at start-up', async () => {
    const { Stock, initialize } = fakeStock(true);
    instantiate(deferPopupResolver(Stock));
    await warmPopupResolver(auth);
    expect(initialize).toHaveBeenCalledTimes(1);
    expect(initialize).toHaveBeenCalledWith(auth);
  });

  it('reports readiness only after the frame has loaded', async () => {
    const { Stock } = fakeStock(true);
    instantiate(deferPopupResolver(Stock));
    expect(popupNeedsWarmFrame()).toBe(true);
    expect(isPopupFrameReady()).toBe(false);
    await warmPopupResolver(auth);
    expect(isPopupFrameReady()).toBe(true);
  });

  it('stays not ready when the frame fails to load', async () => {
    const { Stock, initialize } = fakeStock(true);
    initialize.mockRejectedValueOnce(new Error('network'));
    instantiate(deferPopupResolver(Stock));
    await warmPopupResolver(auth);
    expect(isPopupFrameReady()).toBe(false);
  });

  it('hands back the same wrapper for the same stock class (hot reload)', () => {
    const { Stock } = fakeStock(true);
    expect(deferPopupResolver(Stock)).toBe(deferPopupResolver(Stock));
  });

  it('does nothing on browsers that never needed the frame early', async () => {
    const { Stock, initialize } = fakeStock(false);
    instantiate(deferPopupResolver(Stock));
    await warmPopupResolver(auth);
    expect(initialize).not.toHaveBeenCalled();
  });

  it('does nothing before auth has created the resolver, or with the stock fallback', async () => {
    const { Stock, initialize } = fakeStock(true);
    deferPopupResolver(Stock);
    await warmPopupResolver(auth);
    expect(initialize).not.toHaveBeenCalled();
    resetDeferredPopupResolverForTests();
    await expect(warmPopupResolver(auth)).resolves.toBeUndefined();
  });

  it('never rejects or throws when the frame fails to load', async () => {
    const rejecting = fakeStock(true);
    rejecting.initialize.mockRejectedValueOnce(new Error('network'));
    instantiate(deferPopupResolver(rejecting.Stock));
    await expect(warmPopupResolver(auth)).resolves.toBeUndefined();

    resetDeferredPopupResolverForTests();
    const throwing = fakeStock(true);
    throwing.initialize.mockImplementationOnce(() => {
      throw new Error('sync failure');
    });
    instantiate(deferPopupResolver(throwing.Stock));
    await expect(warmPopupResolver(auth)).resolves.toBeUndefined();
  });
});

describe('against the installed Firebase SDK', () => {
  it('the real browser resolver still has the shape the wrapper needs', async () => {
    // The browser build, by path: under vitest the bare 'firebase/auth' import
    // resolves to the Node build, whose resolver is only an error stub.
    const real = await vi.importActual<typeof import('firebase/auth')>(
      '../../node_modules/@firebase/auth/dist/esm/index.js',
    );
    const wrapped = deferPopupResolver(real.browserPopupRedirectResolver);
    // If this fails after a Firebase upgrade, the app still works but start-up
    // on phones waits for Google's frame again: revisit deferredPopupResolver.
    expect(wrapped).not.toBe(real.browserPopupRedirectResolver);
    expect(isPopupResolverDeferred()).toBe(true);
    expect(instantiate(wrapped)._shouldInitProactively).toBe(false);
  });
});

describe('wiring', () => {
  const read = (p: string) => fs.readFileSync(path.resolve(__dirname, '..', p), 'utf8');

  it('the main app creates auth with the deferred resolver and local-first session storage', () => {
    const source = read('firebase.ts');
    expect(source).toContain('popupRedirectResolver: deferPopupResolver(browserPopupRedirectResolver)');
    expect(source).toContain('persistence: [browserLocalPersistence, indexedDBLocalPersistence, browserSessionPersistence]');
  });

  it('the vendor portal creates auth without any popup resolver', () => {
    const source = read('lib/vendor/portalAuth.ts');
    expect(source).toContain('initializeAuth(app, {');
    expect(source).not.toContain('popupRedirectResolver');
  });

  it('the sign-in screen warms Google sign-in on show, pointer down and focus', () => {
    const source = read('pages/Login.tsx');
    expect(source).toContain('whenGoogleSignInReady()');
    expect(source).toContain('disabled={isLoading || !googleReady}');
    expect(source).toContain('onPointerDown={() => warmGoogleSignIn()}');
    expect(source).toContain('onFocus={() => warmGoogleSignIn()}');
  });
});
