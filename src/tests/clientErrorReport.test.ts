import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildClientErrorLogEntry,
  CLIENT_ERROR_MAX_BODY_BYTES,
  scrubClientPath,
  scrubClientText,
} from '../../server/lib/clientErrorReport';
import { handleClientErrorReport } from '../../server/routes/clientErrors';
import {
  CLIENT_ERROR_ENDPOINT,
  installErrorReporter,
  MAX_REPORTS_PER_PAGE_LOAD,
  reportClientError,
  resetErrorReporterForTests,
} from '../lib/errorReporter';

describe('server: scrubbing a browser error report', () => {
  it('removes email addresses, long tokens, query strings and control characters', () => {
    const text = scrubClientText(
      'Failed for jane.doe@example.com at https://app.test/portal/x?token=abc#frag with eyJhbGciOiJSUzI1NiIsImtpZCI6IjEyMyJ9.payload\u0007',
      500,
    );
    expect(text).not.toContain('jane.doe');
    expect(text).not.toContain('token=abc');
    expect(text).not.toContain('#frag');
    expect(text).not.toContain('eyJhbGciOiJSUzI1NiIsImtpZCI6IjEyMyJ9');
    expect(text).not.toMatch(/\u0007/);
    expect(text).toContain('[email]');
    expect(text).toContain('[redacted]');
  });

  it('caps length and returns empty for non-strings', () => {
    expect(scrubClientText('a b '.repeat(1000), 300).length).toBeLessThanOrEqual(300);
    expect(scrubClientText({ a: 1 }, 300)).toBe('');
    expect(scrubClientText(undefined, 300)).toBe('');
  });

  it('keeps route words and drops id-like path segments', () => {
    expect(scrubClientPath('/vendors')).toBe('/vendors');
    expect(scrubClientPath('/vendors/Ab12Cd34Ef56Gh78')).toBe('/vendors/:id');
    expect(scrubClientPath('/portal/9f8e7d6c?token=secret#x')).toBe('/portal/:id');
    expect(scrubClientPath('/audit-readiness/')).toBe('/audit-readiness/');
    expect(scrubClientPath('/Settings')).toBe('/:id');
    expect(scrubClientPath('https://evil.test/x')).toBe('');
    expect(scrubClientPath(42)).toBe('');
  });

  it('builds one log entry with no caller identity in it', () => {
    const entry = buildClientErrorLogEntry(
      {
        kind: 'react',
        message: 'TypeError: x is undefined',
        stack: 'TypeError: x is undefined\n    at Vendors (https://app.test/assets/Vendors-abc.js?v=1:10:5)',
        page: '/vendors/Ab12Cd34Ef56Gh78',
        uid: 'user-123',
        email: 'jane@example.com',
        extra: { anything: true },
      },
      { userAgent: 'Mozilla/5.0 Test', releaseVersion: 'bdbeefa8' },
    );
    expect(entry).not.toBeNull();
    const line = JSON.stringify(entry);
    expect(line).not.toContain('user-123');
    expect(line).not.toContain('jane@example.com');
    expect(line).not.toContain('?v=1');
    expect(entry!.clientError).toEqual({
      kind: 'react',
      summary: 'TypeError: x is undefined',
      page: '/vendors/:id',
      userAgent: 'Mozilla/5.0 Test',
    });
    expect(entry!.serviceContext).toEqual({ service: 'guardentra-web', version: 'bdbeefa8' });
    expect(entry!.message.startsWith('TypeError: x is undefined\n')).toBe(true);
    expect(Object.keys(entry!).sort()).toEqual(['@type', 'clientError', 'context', 'message', 'serviceContext', 'severity']);
  });

  it.each([
    ['null', null],
    ['a string', 'boom'],
    ['an array', []],
    ['an unknown kind', { kind: 'other', message: 'x' }],
    ['no message', { kind: 'error' }],
    ['a non-string message', { kind: 'error', message: { a: 1 } }],
  ])('refuses %s', (_label, body) => {
    expect(buildClientErrorLogEntry(body, {})).toBeNull();
  });

  it('falls back to version "unknown" for a missing or odd release value', () => {
    expect(buildClientErrorLogEntry({ kind: 'error', message: 'x' }, {})!.serviceContext.version).toBe('unknown');
    expect(buildClientErrorLogEntry({ kind: 'error', message: 'x' }, { releaseVersion: 'a b\n"c' })!.serviceContext.version).toBe('unknown');
  });
});

describe('server: POST /api/client-errors handler', () => {
  function run(body: unknown, headers: Record<string, string> = {}) {
    const log = vi.fn();
    const res = { status: vi.fn(), end: vi.fn() };
    handleClientErrorReport({ body, headers } as never, res as never, log, { APP_ENV: 'test' });
    return { log, res };
  }

  it('logs one JSON line and answers 204', () => {
    const { log, res } = run({ kind: 'error', message: 'Error: boom', page: '/login' }, { 'user-agent': 'UA' });
    expect(res.status).toHaveBeenCalledWith(204);
    expect(res.end).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(log.mock.calls[0][0]);
    expect(parsed.severity).toBe('ERROR');
    expect(parsed.clientError.page).toBe('/login');
  });

  it('answers the same 204 and logs nothing for junk or oversized bodies', () => {
    for (const { log, res } of [
      run(undefined),
      run('text'),
      run({ kind: 'nope', message: 'x' }),
      run({ kind: 'error', message: 'x' }, { 'content-length': String(CLIENT_ERROR_MAX_BODY_BYTES + 1) }),
      run({ kind: 'error', message: 'x', stack: 'y'.repeat(CLIENT_ERROR_MAX_BODY_BYTES) }),
    ]) {
      expect(res.status).toHaveBeenCalledWith(204);
      expect(res.end).toHaveBeenCalledTimes(1);
      expect(log).not.toHaveBeenCalled();
    }
  });

  it('never throws when logging fails', () => {
    const res = { status: vi.fn(), end: vi.fn() };
    expect(() =>
      handleClientErrorReport({ body: { kind: 'error', message: 'x' }, headers: {} } as never, res as never, () => {
        throw new Error('log down');
      }, {}),
    ).not.toThrow();
    expect(res.end).toHaveBeenCalledTimes(1);
  });
});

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
});
