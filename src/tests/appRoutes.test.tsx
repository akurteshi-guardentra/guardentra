// @vitest-environment jsdom
import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter } from 'react-router-dom';
import { APP_ROUTE_PATHS, isKnownAppPath } from '../lib/appRoutes';
import { routesToPreload } from '../lib/routePreload';
import { PublicNotFound } from '../pages/PublicNotFound';

afterEach(cleanup);

describe('known app addresses', () => {
  it('lists every route of the signed-in app', () => {
    const source = readFileSync(resolve(__dirname, '../AppAuthenticated.tsx'), 'utf8');
    // Every route is written as path="..."; any other form would slip past this check.
    expect(source.match(/\bpath=/g)?.length).toBe(source.match(/\bpath="/g)?.length);
    const inTable = [...source.matchAll(/path="([^"]+)"/g)]
      .map((m) => m[1])
      .filter((p) => p !== '*' && p !== '/*' && p !== '/');
    expect(inTable.length).toBeGreaterThan(20);
    expect([...new Set(inTable)].sort()).toEqual([...APP_ROUTE_PATHS].sort());
  });

  it('knows pages, with a trailing slash, any letter case and route parameters', () => {
    for (const path of ['/', '/login', '/dashboard', '/vendors/', '/dashboard//', '/Assessments', '/assessments/new', '/portal/abc123', '/vendors/v1/impact', '/pricing']) {
      expect(isKnownAppPath(path), path).toBe(true);
    }
  });

  it('does not know addresses the app has no page for', () => {
    for (const path of ['/security', '/about', '/portal', '/portal/a/b', '/vendors/v1', '/vendors/v1/impact/x', '/dashboard/extra', '/loginx', '/.env', '/wp-admin']) {
      expect(isKnownAppPath(path), path).toBe(false);
    }
  });

  it('warms nothing for a signed-out visit to an unknown address', () => {
    expect(routesToPreload('/security', false)).toEqual([]);
    expect(routesToPreload('/vendors', false)).toEqual(['app', 'login']);
    // With a saved session the app decides (its own not-found page inside the shell).
    expect(routesToPreload('/security', true)).toEqual(['app', 'layout']);
  });
});

describe('public not-found page', () => {
  it('says the page was not found and offers home, pricing and sign-in', () => {
    render(
      <MemoryRouter initialEntries={['/security']}>
        <PublicNotFound />
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the home page' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'See pricing' })).toHaveAttribute('href', '/pricing');
    expect(screen.getAllByRole('link', { name: 'Sign in' }).length).toBeGreaterThan(0);
    expect(document.title).toBe('Page not found | Guardentra');
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
  });

  it('removes the no-index hint when the visitor moves on', () => {
    const { unmount } = render(
      <MemoryRouter>
        <PublicNotFound />
      </MemoryRouter>,
    );
    unmount();
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
  });
});
