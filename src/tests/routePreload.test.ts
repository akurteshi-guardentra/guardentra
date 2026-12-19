import { describe, expect, it } from 'vitest';
import { routesToPreload } from '../lib/routePreload';

describe('routesToPreload', () => {
  it('warms nothing for a new visitor on the public home page', () => {
    expect(routesToPreload('/', false)).toEqual([]);
  });

  it('warms the dashboard path for a returning signed-in user on the home page', () => {
    expect(routesToPreload('/', true)).toEqual(['app', 'layout', 'dashboard']);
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
