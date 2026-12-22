import fs from 'fs';
import path from 'path';
import React, { Suspense, lazy } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Link, Route, Routes, useLocation } from 'react-router-dom';
import { RELOAD_STALL_MS, RouteErrorBoundary } from '../components/spine/RouteErrorBoundary';
import { __resetChunkReloadForTests } from '../lib/chunkReload';

const STALE = 'Failed to fetch dynamically imported module: /assets/AppAuthenticated-x.js';

function Boom({ error }: { error: Error | null }): React.ReactElement {
  if (error) throw error;
  return <p>page ok</p>;
}

/** Same shape as the app's ShellBoundary/ViewBoundary. */
function PathBoundary({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  return (
    <RouteErrorBoundary label="This view" resetKey={pathname}>
      {children}
    </RouteErrorBoundary>
  );
}

describe('RouteErrorBoundary', () => {
  const reload = vi.fn();
  beforeEach(() => {
    sessionStorage.clear();
    __resetChunkReloadForTests();
    reload.mockReset();
    vi.stubGlobal('location', { ...window.location, reload, href: 'http://localhost/vendors' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (window as unknown as Record<string, unknown>).__guardentraBootRecovery;
  });

  it('reloads once on a stale chunk and renders nothing while the reload is pending', () => {
    const { container } = render(
      <MemoryRouter>
        <RouteErrorBoundary label="Guardentra">
          <Boom error={new TypeError(STALE)} />
        </RouteErrorBoundary>
      </MemoryRouter>
    );
    expect(reload).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe('');
  });

  it('neither reloads nor flashes the card when a download is cancelled because the page is being left', () => {
    // Safari, staging 22 Dec 2026: leaving right after sign-in cancelled a lazy page's
    // download; the reload that followed cancelled the navigation the person had started.
    vi.useFakeTimers();
    (window as unknown as Record<string, unknown>).__guardentraBootRecovery = { isLeaving: () => true };
    const { container } = render(
      <MemoryRouter>
        <RouteErrorBoundary label="Guardentra">
          <Boom error={new TypeError('Importing a module script failed.')} />
        </RouteErrorBoundary>
      </MemoryRouter>
    );
    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
    expect(container.textContent).toBe('');
    // Still "leaving" when the wait ends (cannot happen for long in a browser): the card.
    act(() => {
      vi.advanceTimersByTime(RELOAD_STALL_MS);
    });
    expect(reload).not.toHaveBeenCalled();
    expect(container.textContent).toMatch(/failed to load/);
    // Another kind of error while leaving still shows its card at once.
    const other = render(
      <MemoryRouter>
        <RouteErrorBoundary label="Guardentra">
          <Boom error={new Error('boom')} />
        </RouteErrorBoundary>
      </MemoryRouter>
    );
    expect(other.container.textContent).toMatch(/failed to load/);
  });

  it('tries the one guarded reload when the page stayed after it announced leaving (mail link, download)', () => {
    vi.useFakeTimers();
    let leaving = true;
    (window as unknown as Record<string, unknown>).__guardentraBootRecovery = { isLeaving: () => leaving };
    const { container } = render(
      <MemoryRouter>
        <RouteErrorBoundary label="Guardentra">
          <Boom error={new TypeError(STALE)} />
        </RouteErrorBoundary>
      </MemoryRouter>
    );
    expect(reload).not.toHaveBeenCalled();
    leaving = false;
    act(() => {
      vi.advanceTimersByTime(RELOAD_STALL_MS);
    });
    // A really stale file is recovered after all, without a card in between.
    expect(reload).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe('');
    // If that reload never happens either, the card appears.
    act(() => {
      vi.advanceTimersByTime(RELOAD_STALL_MS);
    });
    expect(container.textContent).toMatch(/failed to load/);
  });

  it('stays empty for a real React.lazy whose import rejects like Vite does (event not cancelled)', async () => {
    // Vite: baseModule().catch(err => { dispatch vite:preloadError; if (!defaultPrevented) throw err })
    const Lazy = lazy(() =>
      Promise.reject(new TypeError(STALE)).catch((err) => {
        const e = new Event('vite:preloadError', { cancelable: true }) as Event & { payload?: unknown };
        e.payload = err;
        window.dispatchEvent(e);
        if (!e.defaultPrevented) throw err;
        return undefined as never;
      })
    );
    const { container } = render(
      <MemoryRouter>
        <RouteErrorBoundary label="Guardentra">
          <Suspense fallback={<span>loading</span>}>
            <Lazy />
          </Suspense>
        </RouteErrorBoundary>
      </MemoryRouter>
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe('');
  });

  it('renders nothing when the boot script already started the reload', () => {
    (window as unknown as Record<string, unknown>).__guardentraBootRecovery = { isReloading: () => true };
    const { container } = render(
      <MemoryRouter>
        <RouteErrorBoundary>
          <Boom error={new TypeError(STALE)} />
        </RouteErrorBoundary>
      </MemoryRouter>
    );
    expect(reload).not.toHaveBeenCalled();
    expect(container.textContent).toBe('');
  });

  it('shows the card if the reload stalls', () => {
    vi.useFakeTimers();
    render(
      <MemoryRouter>
        <RouteErrorBoundary label="Guardentra">
          <Boom error={new TypeError(STALE)} />
        </RouteErrorBoundary>
      </MemoryRouter>
    );
    expect(screen.queryByText('Guardentra failed to load')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(RELOAD_STALL_MS);
    });
    expect(screen.getByText('Guardentra failed to load')).toBeTruthy();
    expect(screen.getByText(/right after an update/)).toBeTruthy();
  });

  it('keeps rendering nothing when the key changes while a reload is pending', () => {
    const ui = (key: string) => (
      <MemoryRouter>
        <RouteErrorBoundary resetKey={key}>
          <Boom error={new TypeError(STALE)} />
        </RouteErrorBoundary>
      </MemoryRouter>
    );
    const { container, rerender } = render(ui('/a'));
    act(() => rerender(ui('/b')));
    expect(container.textContent).toBe('');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('shows neutral copy and no reload for an app bug, hides the back link on its target, and clears on navigation', () => {
    const bug = new Error('Missing Firebase Web API key');
    const ui = (resetKey: string, error: Error | null) => (
      <MemoryRouter>
        <RouteErrorBoundary label="Guardentra" resetKey={resetKey} backTo={{ to: '/', label: 'Back to home' }}>
          <Boom error={error} />
        </RouteErrorBoundary>
      </MemoryRouter>
    );
    const { rerender } = render(ui('/vendors', bug));
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText('Guardentra failed to load')).toBeTruthy();
    expect(screen.getByText(/Something went wrong/)).toBeTruthy();
    expect(screen.getByText('Back to home').getAttribute('href')).toBe('/');
    act(() => rerender(ui('/', bug)));
    expect(screen.queryByText('Back to home')).toBeNull();
    act(() => rerender(ui('/x', null)));
    expect(screen.getByText('page ok')).toBeTruthy();
  });

  it('does not clear an error that was thrown by the render that changed the key', () => {
    const setState = vi.spyOn(RouteErrorBoundary.prototype, 'setState');
    function Broken(): React.ReactElement {
      throw new Error('route bug');
    }
    const ui = (key: string, broken: boolean) => (
      <MemoryRouter>
        <RouteErrorBoundary resetKey={key}>{broken ? <Broken /> : <p>fine</p>}</RouteErrorBoundary>
      </MemoryRouter>
    );
    const { rerender } = render(ui('/a', false));
    act(() => rerender(ui('/b', true)));
    expect(screen.getByText('This page failed to load')).toBeTruthy();
    // No { error: null } reset was issued for the new route's own failure.
    expect(setState.mock.calls.some(([arg]) => (arg as { error?: unknown })?.error === null)).toBe(false);
  });

  it('clears via the router pathname when the user follows a link', () => {
    render(
      <MemoryRouter initialEntries={['/broken']}>
        <Link to="/ok">go</Link>
        <PathBoundary>
          <Routes>
            <Route path="/broken" element={<Boom error={new Error('route bug')} />} />
            <Route path="/ok" element={<Boom error={null} />} />
          </Routes>
        </PathBoundary>
      </MemoryRouter>
    );
    expect(screen.getByText('This view failed to load')).toBeTruthy();
    act(() => screen.getByText('go').click());
    expect(screen.getByText('page ok')).toBeTruthy();
  });
});

describe('boundary wiring in the app (source contract)', () => {
  const read = (f: string) => fs.readFileSync(path.resolve(__dirname, '..', f), 'utf8');

  it('wraps the lazy app shell in ShellBoundary, inside the Router, keyed by pathname', () => {
    const src = read('App.tsx');
    expect(src).toMatch(/resetKey=\{pathname\}/);
    const router = src.indexOf('<Router>');
    const shell = src.indexOf('<ShellBoundary>');
    const suspense = src.indexOf('<Suspense', shell);
    const routes = src.indexOf('<Routes>', shell);
    expect(router).toBeGreaterThan(-1);
    expect(shell).toBeGreaterThan(router);
    expect(suspense).toBeGreaterThan(shell);
    expect(routes).toBeGreaterThan(suspense);
    expect(src.indexOf('</ShellBoundary>')).toBeGreaterThan(src.indexOf('</Suspense>'));
  });

  it('wraps the authenticated views in ViewBoundary keyed by pathname', () => {
    const src = read('AppAuthenticated.tsx');
    expect(src).toMatch(/<RouteErrorBoundary label="This view" resetKey=\{pathname\}>/);
    const open = src.indexOf('<ViewBoundary>');
    expect(open).toBeGreaterThan(-1);
    expect(src.indexOf('<Suspense', open)).toBeGreaterThan(open);
    expect(src.indexOf('</ViewBoundary>')).toBeGreaterThan(open);
  });
});
