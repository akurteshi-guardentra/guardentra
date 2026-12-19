import { afterEach, describe, expect, it, vi } from 'vitest';
import { preload, routesToPreload } from '../lib/routePreload';

vi.mock('../pages/Login', () => {
  throw new TypeError('Failed to fetch dynamically imported module: /assets/Login-abc.js');
});

describe('routesToPreload', () => {
  it('warms nothing for a new visitor on the public home page', () => {
    expect(routesToPreload('/', false)).toEqual([]);
  });

  it('warms the dashboard path for a returning signed-in user on the home page', () => {
    expect(routesToPreload('/', true)).toEqual(['app', 'layout', 'dashboard']);
  });

  it('warms nothing for a signed-out visitor on the public pricing page', () => {
    expect(routesToPreload('/pricing', false)).toEqual([]);
    expect(routesToPreload('/pricing/', false)).toEqual([]);
    expect(routesToPreload('/pricing', true)).toEqual(['app', 'layout']);
  });

  it('warms the sign-in page for signed-out visits to any app path', () => {
    expect(routesToPreload('/login', false)).toEqual(['app', 'login']);
    expect(routesToPreload('/vendors', false)).toEqual(['app', 'login']);
  });

  it('warms the shell and dashboard for a signed-in visit to /login or /dashboard', () => {
    expect(routesToPreload('/login', true)).toEqual(['app', 'layout', 'dashboard']);
    expect(routesToPreload('/dashboard', true)).toEqual(['app', 'layout', 'dashboard']);
  });

  it('warms only the shell for other signed-in pages', () => {
    expect(routesToPreload('/settings', true)).toEqual(['app', 'layout']);
  });

  it('warms the vendor portal without the sign-in page or the app shell layout', () => {
    expect(routesToPreload('/portal/abc', false)).toEqual(['app', 'portal']);
    expect(routesToPreload('/portal/abc', true)).toEqual(['app', 'portal']);
  });
});

describe('preload', () => {
  type W = Window & { __guardentraWarmups?: number };
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as W).__guardentraWarmups;
  });

  it('marks the warm-up while it is pending and clears the mark when it fails, without an unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      preload(['login']);
      expect((window as W).__guardentraWarmups).toBe(1);
      await vi.waitFor(() => expect((window as W).__guardentraWarmups).toBe(0));
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('does nothing while the browser is offline', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    preload(['login']);
    expect((window as W).__guardentraWarmups).toBeUndefined();
  });
});
