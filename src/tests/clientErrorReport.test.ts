import React from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RouteErrorBoundary } from '../components/spine/RouteErrorBoundary';
import {
  buildClientErrorReport,
  CLIENT_ERROR_ENDPOINT,
  installErrorReporter,
  MAX_REPORTS_PER_PAGE_LOAD,
  reportClientError,
  resetErrorReporterForTests,
} from '../lib/errorReporter';

describe('browser: error reporter', () => {
  const beacon = vi.fn((_url: string, _data?: unknown): boolean => true);

  beforeEach(() => {
    resetErrorReporterForTests();
    beacon.mockClear();
    beacon.mockReturnValue(true);
    Object.defineProperty(navigator, 'sendBeacon', { value: beacon, configurable: true });
    window.history.replaceState(null, '', '/vendors/abc123?token=secret#frag');
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function sentBody(call = 0) {
    const blob = beacon.mock.calls[call][1] as Blob;
    return JSON.parse(await blob.text());
  }

  it('sends kind, message, stack and the path only', async () => {
    expect(reportClientError('react', new TypeError('x is undefined'))).toBe(true);
    expect(beacon).toHaveBeenCalledTimes(1);
    expect(beacon.mock.calls[0][0]).toBe(CLIENT_ERROR_ENDPOINT);
    const body = await sentBody();
    expect(Object.keys(body).sort()).toEqual(['kind', 'message', 'page', 'stack']);
    expect(body.kind).toBe('react');
    expect(body.message).toBe('TypeError: x is undefined');
    expect(body.page).toBe('/vendors/abc123');
    expect(JSON.stringify(body)).not.toContain('secret');
  });

  it('does not repeat the same failure and stops at the per-page cap', () => {
    const same = new Error('same');
    expect(reportClientError('error', same)).toBe(true);
    expect(reportClientError('error', same)).toBe(false);
    for (let i = 0; i < MAX_REPORTS_PER_PAGE_LOAD + 3; i += 1) reportClientError('error', `different ${i}`);
    expect(beacon).toHaveBeenCalledTimes(MAX_REPORTS_PER_PAGE_LOAD);
  });

  it('does not report stale-file errors that the app reloads for', () => {
    expect(reportClientError('react', new Error('Failed to fetch dynamically imported module: /assets/X.js'))).toBe(false);
    expect(beacon).not.toHaveBeenCalled();
  });

  it('falls back to fetch without credentials when the beacon is refused', () => {
    beacon.mockReturnValue(false);
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    fetchMock.mockClear();
    expect(reportClientError('error', new Error('boom'))).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.credentials).toBe('omit');
    expect(init.method).toBe('POST');
  });

  it('never throws, even when sending throws', () => {
    beacon.mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('also blocked');
    });
    expect(() => reportClientError('error', new Error('boom'))).not.toThrow();
  });

  it('reports uncaught errors and unhandled rejections once installed, and installs once', async () => {
    const listeners: Record<string, (event: unknown) => void> = {};
    const target = { addEventListener: vi.fn((name: string, fn: (event: unknown) => void) => { listeners[name] = fn; }) };
    installErrorReporter(target as never);
    installErrorReporter(target as never);
    expect(target.addEventListener).toHaveBeenCalledTimes(2);
    listeners.error({ error: new Error('uncaught'), message: 'uncaught' });
    listeners.unhandledrejection({ reason: new Error('rejected') });
    listeners.error({});
    expect(beacon).toHaveBeenCalledTimes(2);
    expect((await sentBody(0)).kind).toBe('error');
    expect((await sentBody(1)).kind).toBe('unhandledrejection');
  });
  it('never sends the contents of a non-error value, only its type and a short code', async () => {
    reportClientError('unhandledrejection', {
      code: 'permission-denied',
      user: { displayName: 'Jane Doe', orgId: 'Ab12Cd34Ef56Gh78Ij90', phone: '+38344123456' },
    });
    const body = await sentBody();
    expect(body.message).toBe('Non-error value: object (code=permission-denied)');
    expect(JSON.stringify(body)).not.toMatch(/Jane|Ab12Cd34|38344/);
    expect(buildClientErrorReport('error', { code: 'has spaces and jane@example.com' }, '/').message).toBe('Non-error value: object');
    expect(buildClientErrorReport('error', null, '/').message).toBe('Non-error value: null');
    expect(buildClientErrorReport('error', [1, 2], '/').message).toBe('Non-error value: Array');
  });

  it('never sends half a token when it cuts a long message', () => {
    const token = 'Ab12Cd34Ef56Gh78Ij90Kl12Mn34Op56';
    const report = buildClientErrorReport('error', `${'word '.repeat(57)}token=${token}`, '/');
    expect(report.message.length).toBeLessThanOrEqual(300);
    expect(report.message).not.toContain('Ab12');
  });

  it('ignores browser noise so it does not use up the report cap', () => {
    for (const noise of ['Script error.', 'ResizeObserver loop limit exceeded', 'AbortError: The user aborted a request.']) {
      expect(reportClientError('error', noise)).toBe(false);
    }
    const fromExtension = new Error('boom');
    fromExtension.stack = 'Error: boom\n    at chrome-extension://abcdefghijklmnop/content.js:1:1';
    expect(reportClientError('error', fromExtension)).toBe(false);
    expect(beacon).not.toHaveBeenCalled();
  });

  it('falls back to fetch when the beacon itself throws', () => {
    beacon.mockImplementation(() => {
      throw new Error('blocked');
    });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    fetchMock.mockClear();
    expect(reportClientError('error', new Error('boom'))).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('the route error boundary reports the failure it shows', async () => {
    const Boom = (): React.ReactElement => {
      throw new Error('render exploded');
    };
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      React.createElement(MemoryRouter, null,
        React.createElement(RouteErrorBoundary, { label: 'This view', children: React.createElement(Boom) })),
    );
    quiet.mockRestore();
    const kinds = await Promise.all(beacon.mock.calls.map(async (call) => JSON.parse(await (call[1] as Blob).text())));
    expect(kinds.some((b) => b.kind === 'react' && b.message === 'Error: render exploded')).toBe(true);
  });
});
