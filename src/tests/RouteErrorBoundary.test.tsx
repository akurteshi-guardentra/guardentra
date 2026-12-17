import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { RouteErrorBoundary } from '../components/spine/RouteErrorBoundary';
import { __resetChunkReloadForTests } from '../lib/chunkReload';

function Boom({ error }: { error: Error | null }): React.ReactElement {
  if (error) throw error;
  return <p>page ok</p>;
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
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reloads once on a stale chunk and renders nothing while the reload is pending', () => {
    const { container } = render(
      <MemoryRouter>
        <RouteErrorBoundary label="GuardEntra">
          <Boom error={new TypeError('Failed to fetch dynamically imported module: /assets/x.js')} />
        </RouteErrorBoundary>
      </MemoryRouter>
    );
    expect(reload).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe('');
  });

  it('shows the error card without reloading for an app bug, and clears it on navigation', () => {
    const bug = new Error('Missing Firebase Web API key');
    const ui = (resetKey: string, error: Error | null) => (
      <MemoryRouter>
        <RouteErrorBoundary label="GuardEntra" resetKey={resetKey} backTo={{ to: '/', label: 'Back to home' }}>
          <Boom error={error} />
        </RouteErrorBoundary>
      </MemoryRouter>
    );
    const { rerender } = render(ui('/vendors', bug));
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText('GuardEntra failed to load')).toBeTruthy();
    expect(screen.getByText('Back to home').getAttribute('href')).toBe('/');
    act(() => rerender(ui('/', null)));
    expect(screen.getByText('page ok')).toBeTruthy();
  });
});
