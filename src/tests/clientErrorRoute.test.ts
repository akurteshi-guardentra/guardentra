// @vitest-environment node
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildClientErrorLogEntry,
  CLIENT_ERROR_MAX_BODY_BYTES,
  scrubClientPath,
  scrubClientText,
} from '../../server/lib/clientErrorReport';
import {
  clientErrorRateKey,
  createClientErrorRouter,
  createLineBudget,
  handleClientErrorReport,
} from '../../server/routes/clientErrors';

const DOC_ID = 'Ab12Cd34Ef56Gh78Ij90'; // Firestore auto-id shape: 20 letters and digits

describe('server: scrubbing a browser error report', () => {
  it('removes email addresses in every form the review tried', () => {
    for (const email of [
      'jane.doe@example.com', 'jane.doe@localhost', 'jane@münchen.de', 'jäne.müller@example.com',
      'jane.doe%40example.com',
    ]) {
      const out = scrubClientText(`Failed for ${email} today`, 300);
      expect(out).toBe('Failed for [email] today');
    }
  });

  it('removes document ids, uuids, keys and token pieces, including inside URLs and paths', () => {
    const cases = [
      `No document to update: projects/p/databases/(default)/documents/organizations/${DOC_ID}/vendors/Zx98Yw76Vu54Ts32Rq10`,
      `see https://app.example.com/portal/${DOC_ID}/x`,
      'key sk_live_abcdefghij12345 used',
      'jwt eyJhbGciOiJSUzI1NiIsImtpZCI6IjEyMyJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c',
      'id 9f8e7d6c-1a2b-4c3d-8e9f-0a1b2c3d4e5f gone',
      'b64 QWxhZGRpbjpvcGVuIHNlc2FtZTEyMzQ1Njc4OTA+/x= end',
    ];
    for (const text of cases) {
      const out = scrubClientText(text, 1000);
      for (const secret of [DOC_ID, 'Zx98Yw76Vu54Ts32Rq10', 'abcdefghij12345', 'eyJhbGciOiJSUzI1NiIsImtpZCI6IjEyMyJ9',
        'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c', '9f8e7d6c', '0a1b2c3d4e5f', 'QWxhZGRpbjpvcGVuIHNlc2FtZTEyMzQ1Njc4OTA']) {
        expect(out).not.toContain(secret);
      }
    }
    expect(scrubClientText(`organizations/${DOC_ID}/vendors/acme-corp`, 300)).toBe('organizations/:id/vendors/:id');
  });

  it('catches the id after every collection word, also in a full database path', () => {
    const id2 = 'KjHgFdSaQwErTyUiOpLk'; // 20 letters, no digit: only the word rule can catch it
    expect(scrubClientText(`projects/x/databases/(default)/documents/organizations/${id2}/vendors/acme-corp`, 500))
      .toBe('projects/x/databases/(default)/documents/organizations/:id/vendors/:id');
    expect(scrubClientText('organizations/acme/members/jane.doe/policies/hr-policy-jane', 300))
      .toBe('organizations/:id/members/:id/policies/:id');
    expect(scrubClientText(`GET https://app.test/api/branding/logo/${id2}/logo.png failed`, 300)).not.toContain(id2);
    expect(scrubClientText(`evidence/orgs/acme/assessments/${id2}/file.pdf`, 300)).toBe('evidence/orgs/:id/assessments/:id/file.pdf');
    for (const word of ['risks', 'incidents', 'remediations', 'mail', 'audit_readiness', 'calendar_events', 'vendor_triage', 'executive_reports']) {
      expect(scrubClientText(`${word}/${id2}`, 300)).toBe(`${word}/:id`);
    }
  });

  it('removes numbers written with spaces, dashes or brackets', () => {
    for (const n of ['+355 69 123 4567', '(415) 555-2671', '4111 1111 1111 1111', '4111-1111-1111-1111', '123-45-6789']) {
      const out = scrubClientText(`value ${n} end`, 300);
      expect(out).not.toMatch(/\d{3}/);
      expect(out).toContain('[number]');
    }
    expect(scrubClientText('at file.js:120:45', 300)).toBe('at file.js:120:45');
  });

  it('stays fast on hostile input and puts the error text above a frames-only stack', () => {
    const started = Date.now();
    for (const hostile of ['a'.repeat(8000), 'a.'.repeat(4000), '1 '.repeat(4000), 'x/'.repeat(4000), '@'.repeat(8000)]) {
      scrubClientText(hostile, 4000);
    }
    expect(Date.now() - started).toBeLessThan(1500);
    const entry = buildClientErrorLogEntry({ kind: 'error', message: 'TypeError: x is null', stack: 'render@https://app.test/assets/a.js:1:2' }, {});
    expect(entry!.message).toBe('TypeError: x is null\nrender@https://app.test/assets/a.js:1:2');
    expect(scrubClientText('jane@https.example.com wrote', 300)).toBe('[email] wrote');
  });

  it('removes phone-length numbers, IP addresses, query strings, hashes and control characters', () => {
    const out = scrubClientText('call +38344123456 from 203.0.113.7 at /x?token=abc#frag\u0007 line 120:45', 300);
    expect(out).not.toMatch(/38344123456|203\.0\.113\.7|token=abc|frag|\u0007/);
    expect(out).toContain('[number]');
    expect(out).toContain('[ip]');
    expect(out).toContain('120:45');
  });

  it('keeps what makes a stack useful: function names, file names with build hashes, line numbers', () => {
    const stack = 'TypeError: x is undefined\n    at AssessmentQuestionnaireSectionRenderer (https://app.test/assets/VendorAssessmentDetailPage-BxY12abc.js:10:5)';
    const out = scrubClientText(stack, 4000);
    expect(out).toContain('AssessmentQuestionnaireSectionRenderer');
    expect(out).toContain('VendorAssessmentDetailPage-BxY12abc.js:10:5');
  });

  it('scrubs before it cuts, so a cut never exposes half an email or token', () => {
    const long = `${'word '.repeat(58)}jane.doe.longname@example.com ${DOC_ID}`;
    const out = scrubClientText(long, 300);
    expect(out.length).toBeLessThanOrEqual(300);
    expect(out).not.toMatch(/jane|longname|exam|Ab12/);
    const huge = `${'x '.repeat(9000)}SECRETSECRETSECRETSECRET12345`;
    expect(scrubClientText(huge, 4000)).not.toContain('SECRET');
    expect(scrubClientText('a'.repeat(500), 300)).toBe('[redacted]');
    expect(scrubClientText(`${'ab cd '.repeat(60)}`, 300).length).toBeLessThanOrEqual(300);
  });

  it('caps length and returns empty for non-strings', () => {
    expect(scrubClientText('a b '.repeat(1000), 300).length).toBeLessThanOrEqual(300);
    expect(scrubClientText({ a: 1 }, 300)).toBe('');
    expect(scrubClientText(undefined, 300)).toBe('');
  });

  it('keeps known route words only; every other path segment becomes :id', () => {
    expect(scrubClientPath('/vendors')).toBe('/vendors');
    expect(scrubClientPath(`/vendors/${DOC_ID}/impact`)).toBe('/vendors/:id/impact');
    expect(scrubClientPath('/vendors/acme-corp')).toBe('/vendors/:id');
    expect(scrubClientPath('/u/jane-doe')).toBe('/:id/:id');
    expect(scrubClientPath('/portal/abcdefabcdefabcdefab?token=secret#x')).toBe('/portal/:id');
    expect(scrubClientPath('/assessments/new')).toBe('/assessments/new');
    expect(scrubClientPath('/Vendors/Legacy')).toBe('/:id/:id');
    expect(scrubClientPath('/audit-readiness/')).toBe('/audit-readiness/');
    expect(scrubClientPath('//evil.test/x')).toBe('');
    expect(scrubClientPath('https://evil.test/x')).toBe('');
    expect(scrubClientPath(42)).toBe('');
  });

  it('builds one log entry with a fixed shape and no caller identity', () => {
    const entry = buildClientErrorLogEntry(
      {
        kind: 'react',
        message: 'TypeError: x is undefined',
        stack: 'TypeError: x is undefined\n    at Vendors (https://app.test/assets/Vendors-abc.js?v=1:10:5)',
        page: `/vendors/${DOC_ID}`,
        uid: 'user-123',
        email: 'jane@example.com',
        severity: 'DEBUG',
        'logging.googleapis.com/trace': 'forged',
      },
      { userAgent: 'Mozilla/5.0 Test', releaseVersion: 'bdbeefa8' },
    );
    expect(entry).not.toBeNull();
    const line = JSON.stringify(entry);
    for (const word of ['user-123', 'jane@example.com', '?v=1', 'forged', 'DEBUG', DOC_ID]) expect(line).not.toContain(word);
    expect(entry!.clientError).toEqual({
      kind: 'react', summary: 'TypeError: x is undefined', page: '/vendors/:id', userAgent: 'Mozilla/5.0 Test',
    });
    expect(entry!.serviceContext).toEqual({ service: 'guardentra-web', version: 'bdbeefa8' });
    expect(Object.keys(entry!).sort()).toEqual(['@type', 'clientError', 'context', 'message', 'serviceContext', 'severity']);
    expect(line).not.toContain('\n');
  });

  it.each([
    ['null', null], ['a string', 'boom'], ['an array', []],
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

describe('server: rate key and line budget', () => {
  it('limits an IPv6 /64 as one caller and leaves IPv4 alone', () => {
    expect(clientErrorRateKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(clientErrorRateKey('2001:db8:1:2:1111:2222:3333:4444'));
    expect(clientErrorRateKey('2001:db8:1:2::1')).not.toBe(clientErrorRateKey('2001:db8:1:3::1'));
    expect(clientErrorRateKey('203.0.113.7')).toBe('client-error:203.0.113.7');
    expect(clientErrorRateKey('::ffff:203.0.113.7')).toBe('client-error:::ffff:203.0.113.7');
    expect(clientErrorRateKey(undefined)).toBe('client-error:unknown');
  });

  it('stops writing lines past the per-minute ceiling and starts again in the next minute', () => {
    let t = 0;
    const take = createLineBudget(3, () => t);
    expect([take(), take(), take(), take()]).toEqual([true, true, true, false]);
    t = 60_000;
    expect(take()).toBe(true);
  });

  it('answers 204 and never throws when logging fails', () => {
    const res = { status: vi.fn(), end: vi.fn() };
    expect(() => handleClientErrorReport({ body: { kind: 'error', message: 'x' }, headers: {} } as never, res as never, {
      log: () => { throw new Error('log down'); }, releaseVersion: null, takeLine: () => true,
    })).not.toThrow();
    expect(res.status).toHaveBeenCalledWith(204);
    expect(res.end).toHaveBeenCalledTimes(1);
  });
});

describe('server: POST /api/client-errors over real HTTP, mounted as in server.ts', () => {
  let server: Server | undefined;
  afterEach(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
  });

  async function start(options: { perMinutePerAddress?: number; linesPerMinute?: number } = {}) {
    const log = vi.fn();
    const app = express();
    app.set('trust proxy', 1);
    app.use('/api/client-errors', createClientErrorRouter({ ...options, log, env: { APP_ENV: 'test' } }));
    app.use(express.json());
    await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
    const url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/client-errors`;
    const post = (body: string, contentType = 'application/json') =>
      fetch(url, { method: 'POST', headers: { 'Content-Type': contentType, 'User-Agent': 'probe' }, body });
    return { log, post };
  }

  it('logs one scrubbed line and answers 204 with an empty body', async () => {
    const { log, post } = await start();
    const res = await post(JSON.stringify({ kind: 'error', message: 'Error: boom for a@b.co', page: `/vendors/${DOC_ID}?x=1` }));
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(log).toHaveBeenCalledTimes(1);
    const line = JSON.parse(log.mock.calls[0][0]);
    expect(line.clientError).toEqual({ kind: 'error', summary: 'Error: boom for [email]', page: '/vendors/:id', userAgent: 'probe' });
  });

  it('answers the same 204 and logs nothing for malformed, oversized, non-JSON or junk bodies', async () => {
    const { log, post } = await start({ perMinutePerAddress: 100 });
    const statuses = [
      (await post('{bad json')).status,
      (await post(JSON.stringify({ kind: 'error', message: 'x', stack: 'y'.repeat(CLIENT_ERROR_MAX_BODY_BYTES + 10) }))).status,
      (await post(JSON.stringify({ kind: 'error', message: 'x' }), 'text/plain')).status,
      (await post(JSON.stringify({ kind: 'nope', message: 'x' }))).status,
      (await post('"just a string"')).status,
    ];
    expect(statuses).toEqual([204, 204, 204, 204, 204]);
    expect(log).not.toHaveBeenCalled();
  });

  it('refuses the request after the per-address limit, before reading the body', async () => {
    const { log, post } = await start({ perMinutePerAddress: 3 });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await post(JSON.stringify({ kind: 'error', message: `n${i}` }))).status);
    expect(statuses).toEqual([204, 204, 204, 429, 429]);
    expect(log).toHaveBeenCalledTimes(3);
  });

  it('stops logging at the instance ceiling while still answering 204', async () => {
    const { log, post } = await start({ perMinutePerAddress: 100, linesPerMinute: 2 });
    for (let i = 0; i < 5; i += 1) expect((await post(JSON.stringify({ kind: 'error', message: `n${i}` }))).status).toBe(204);
    expect(log).toHaveBeenCalledTimes(2);
  });
});
