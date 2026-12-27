// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  handleVendorSignalsCheck,
  handleVendorSignalsDetail,
  handleVendorSignalsList,
  handleVendorSignalsWebsite,
  type VendorSignalsRouteDeps,
} from '../../server/lib/vendorSignals/routes';
import { checkVendor, dailyOnlyWebsiteSet, MAX_MANUAL_IN_FLIGHT, MAX_MANUAL_PER_WORKSPACE, liveCheckDeps, offlineCheckDeps, vendorSignalsEnabled, withDeadline, CHECK_DEADLINE_MS, CLAIM_MS, MAX_CHECKS_IN_FLIGHT, WEB_STOP_MARGIN_MS } from '../../server/lib/vendorSignals/service';
import { runOutsideChecks } from '../../server/lib/vendorSignals/checks';
import { processVendorSignals } from '../../server/lib/vendorSignals/worker';
import { classifyRequestError, makeRawHttpsGet, MAX_BODY_BYTES } from '../../server/lib/vendorSignals/web';

type Handler = typeof handleVendorSignalsList;

function setup(user: Record<string, unknown> | null, options: { enabled?: boolean; token?: Record<string, unknown> } = {}) {
  const db = vi.fn(() => {
    throw new Error('the database must not be touched in this test');
  });
  const checkDeps = vi.fn(() => {
    throw new Error('no outbound request may be prepared in this test');
  });
  const deps: VendorSignalsRouteDeps = {
    verifyIdToken: vi.fn(async (t: string) => {
      if (t !== 'ok') throw new Error('bad');
      return { uid: 'u1', ...(options.token || {}) } as never;
    }),
    getUser: vi.fn(async () => user),
    enabled: () => options.enabled ?? true,
    db: db as never,
    checkDeps: checkDeps as never,
    now: () => Date.parse('2026-12-26T12:00:00Z'),
  };
  const call = async (
    handler: Handler,
    input: { body?: unknown; query?: Record<string, unknown>; headers?: Record<string, string> } = {},
  ) => {
    const res = {
      statusCode: 200,
      body: undefined as unknown as Record<string, unknown>,
      setHeader: vi.fn(),
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(payload: Record<string, unknown>) {
        this.body = payload;
        return this;
      },
    };
    const req = { headers: input.headers ?? { authorization: 'Bearer ok' }, body: input.body ?? {}, query: input.query ?? {} };
    await handler(req as never, res as never, deps);
    return res;
  };
  return { call, db, checkDeps };
}

const admin = { organizationId: 'org1', role: 'admin' };
const member = { organizationId: 'org1', role: 'member' };
const all: Array<[string, Handler]> = [
  ['list', handleVendorSignalsList],
  ['detail', handleVendorSignalsDetail],
  ['website', handleVendorSignalsWebsite],
  ['check', handleVendorSignalsCheck],
];

describe('outside checks: the switch', () => {
  it('is off unless the setting says true', () => {
    expect(vendorSignalsEnabled({})).toBe(false);
    expect(vendorSignalsEnabled({ VENDOR_SIGNALS_ENABLED: '' })).toBe(false);
    expect(vendorSignalsEnabled({ VENDOR_SIGNALS_ENABLED: 'false' })).toBe(false);
    expect(vendorSignalsEnabled({ VENDOR_SIGNALS_ENABLED: 'yes' })).toBe(false);
    expect(vendorSignalsEnabled({ VENDOR_SIGNALS_ENABLED: 'true' })).toBe(true);
    expect(vendorSignalsEnabled({ VENDOR_SIGNALS_ENABLED: '1' })).toBe(true);
  });
  it('off: the list says so without reading anything', async () => {
    const { call, db } = setup(admin, { enabled: false });
    const res = await call(handleVendorSignalsList);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ enabled: false, items: [] });
    expect(db).not.toHaveBeenCalled();
  });
  it.each(all.slice(1))('off: %s answers "not found" and touches nothing', async (_name, handler) => {
    const { call, db, checkDeps } = setup(admin, { enabled: false });
    const res = await call(handler, { body: { vendorId: 'v1', website: 'vendor.com' }, query: { vendorId: 'v1' } });
    expect(res.statusCode).toBe(404);
    expect(db).not.toHaveBeenCalled();
    expect(checkDeps).not.toHaveBeenCalled();
  });
  it('the local demo never looks anything up: every check ends as "could not be checked"', async () => {
    const deps = liveCheckDeps({ GUARDENTRA_LOCAL_DEMO: '1' });
    const results = await runOutsideChecks('vendor.com', deps, Date.now());
    expect(results).toHaveLength(7);
    expect(results.every((r) => r.status === 'unknown')).toBe(true);
  });
  it('off: the worker reads nothing and makes no request', async () => {
    const db = { collection: vi.fn() };
    expect(await processVendorSignals(Date.now(), { enabled: false, db: db as never, deps: {} as never })).toBe(0);
    expect(db.collection).not.toHaveBeenCalled();
  });
});

describe('outside checks: who may ask', () => {
  it.each(all)('%s refuses a request with no sign-in, and one with a bad token', async (_name, handler) => {
    const { call, db } = setup(admin);
    expect((await call(handler, { headers: {} })).statusCode).toBe(401);
    expect((await call(handler, { headers: { authorization: 'Bearer nope' } })).statusCode).toBe(401);
    expect(db).not.toHaveBeenCalled();
  });
  it.each(all)('%s tells a vendor portal session nothing', async (_name, handler) => {
    const { call, db } = setup(admin, { token: { portalAssessmentId: 'a1' } });
    expect((await call(handler, { body: { vendorId: 'v1', website: 'x.com' }, query: { vendorId: 'v1' } })).statusCode).toBe(404);
    expect(db).not.toHaveBeenCalled();
  });
  it.each(all)('%s refuses someone without a workspace, and an unclaimed invite seat', async (_name, handler) => {
    for (const user of [null, { role: 'admin' }, { ...admin, seatCountApplied: false }]) {
      const { call, db } = setup(user as never);
      expect((await call(handler, { body: { vendorId: 'v1', website: 'x.com' }, query: { vendorId: 'v1' } })).statusCode).toBe(403);
      expect(db).not.toHaveBeenCalled();
    }
  });
  it.each(all)('%s refuses a request made for another workspace', async (_name, handler) => {
    const { call, db } = setup(admin);
    const res = await call(handler, {
      headers: { authorization: 'Bearer ok', 'x-guardentra-workspace': 'org2' },
      body: { vendorId: 'v1', website: 'x.com' },
      query: { vendorId: 'v1' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('home_workspace_only');
    expect(db).not.toHaveBeenCalled();
  });
  it('only an administrator may change the website that is checked', async () => {
    const { call, db } = setup(member);
    const res = await call(handleVendorSignalsWebsite, { body: { vendorId: 'v1', website: 'vendor.com' } });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('admin_required');
    expect(db).not.toHaveBeenCalled();
  });
  it.each([
    ['a path as vendor id', { vendorId: 'a/b', website: 'vendor.com' }],
    ['a dotted vendor id', { vendorId: '..', website: 'vendor.com' }],
    ['no vendor id', { website: 'vendor.com' }],
    ['no website field', { vendorId: 'v1' }],
    ['a website that is not text', { vendorId: 'v1', website: 7 }],
  ])('refuses %s before touching anything', async (_label, body) => {
    const { call, db } = setup(admin);
    expect((await call(handleVendorSignalsWebsite, { body })).statusCode).toBe(400);
    expect(db).not.toHaveBeenCalled();
  });
  it('"check now" refuses a bad vendor id before any request is prepared', async () => {
    const { call, db, checkDeps } = setup(member);
    expect((await call(handleVendorSignalsCheck, { body: { vendorId: 'a/b' } })).statusCode).toBe(400);
    expect(db).not.toHaveBeenCalled();
    expect(checkDeps).not.toHaveBeenCalled();
  });
});

function haveOpenssl(): boolean {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!haveOpenssl())('outside checks: the real HTTPS request, against a local server', () => {
  let dir = '';
  let server: https.Server;
  let port = 0;
  let cert: Buffer;

  const makeCert = (name: string) => {
    const key = join(dir, `${name}.key`);
    const crt = join(dir, `${name}.crt`);
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', crt, '-subj', '/CN=vendor.test',
      '-addext', 'subjectAltName=DNS:vendor.test', '-days', '30',
    ], { stdio: 'ignore' });
    return { key: readFileSync(key), cert: readFileSync(crt) };
  };
  const listen = (options: https.ServerOptions) =>
    new Promise<https.Server>((resolve) => {
      const s = https.createServer(options, (req, res) => {
        if (req.url === '/big') {
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.end('x'.repeat(MAX_BODY_BYTES * 4));
          return;
        }
        if (req.url === '/slow') return; // never answers
        res.writeHead(200, {
          'content-type': 'text/plain',
          'strict-transport-security': 'max-age=31536000',
          'x-seen-host': String(req.headers.host),
          'x-seen-agent': String(req.headers['user-agent']),
          'x-seen-cookie': String(req.headers.cookie),
        });
        res.end('Contact: mailto:security@vendor.test');
      });
      s.listen(0, '127.0.0.1', () => resolve(s));
    });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'outside-checks-'));
    const good = makeCert('good');
    cert = good.cert;
    server = await listen(good);
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    server?.closeAllConnections?.();
    await new Promise((resolve) => (server ? server.close(() => resolve(null)) : resolve(null)));
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('connects to the given address, checks the certificate against the name, and sends no cookie', async () => {
    const get = makeRawHttpsGet({ port, ca: cert });
    const result = await get({ host: 'vendor.test', address: '127.0.0.1', path: '/' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.status).toBe(200);
    expect(result.headers['x-seen-host']).toBe('vendor.test');
    expect(result.headers['x-seen-agent']).toMatch(/^GuardentraOutsideChecks\//);
    expect(result.headers['x-seen-cookie']).toBe('undefined');
    expect(result.headers['strict-transport-security']).toBe('max-age=31536000');
    expect(result.body).toBe('Contact: mailto:security@vendor.test');
    const daysLeft = ((result.certValidToMs as number) - Date.now()) / 86_400_000;
    expect(daysLeft).toBeGreaterThan(28);
    expect(daysLeft).toBeLessThan(31);
  });
  it('a certificate for another name is a finding, not a connection', async () => {
    const get = makeRawHttpsGet({ port, ca: cert });
    expect(await get({ host: 'other.test', address: '127.0.0.1', path: '/' })).toEqual({ ok: false, failure: 'cert_name_mismatch' });
  });
  it('a certificate from an unknown issuer is refused', async () => {
    const get = makeRawHttpsGet({ port });
    expect(await get({ host: 'vendor.test', address: '127.0.0.1', path: '/' })).toEqual({ ok: false, failure: 'cert_untrusted' });
  });
  it('reads only the first part of a large page', async () => {
    const get = makeRawHttpsGet({ port, ca: cert });
    const result = await get({ host: 'vendor.test', address: '127.0.0.1', path: '/big' });
    expect(result.ok && result.body.length).toBe(MAX_BODY_BYTES);
  });
  it('a closed port is "refused"', async () => {
    const closed = await listen({ key: readFileSync(join(dir, 'good.key')), cert });
    const closedPort = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(() => resolve(null)));
    const get = makeRawHttpsGet({ port: closedPort, ca: cert });
    expect(await get({ host: 'vendor.test', address: '127.0.0.1', path: '/' })).toEqual({ ok: false, failure: 'refused' });
  });
});

describe('outside checks: one check has a hard end', () => {
  it('"Check now" leaves room for the daily job, and one workspace cannot take every place', async () => {
    const release: Array<() => void> = [];
    const db = {
      collection: () => ({ doc: () => ({}) }),
      runTransaction: () => new Promise((resolve) => release.push(() => resolve({ outcome: 'removed' }))),
    } as never;
    const start = (org?: string) =>
      checkVendor({ db, vendorId: 'v1', deps: offlineCheckDeps(), nowMs: Date.now(), ...(org ? { manual: { organizationId: org } } : {}) });
    const running = Array.from({ length: MAX_MANUAL_PER_WORKSPACE }, () => start('org-a'));
    expect(await start('org-a')).toBe('full');
    for (let i = running.length; i < MAX_MANUAL_IN_FLIGHT; i += 1) running.push(start(`org-${i}`));
    expect(await start('org-late')).toBe('full');
    running.push(start());
    release.forEach((go) => go());
    expect(await Promise.all(running)).toEqual(running.map(() => 'removed'));
    const again = start('org-a');
    release[release.length - 1]();
    expect(await again).toBe('removed');
  });
  it('the daily job’s narrower scope is on only for its exact value', () => {
    expect(dailyOnlyWebsiteSet({ VENDOR_SIGNALS_DAILY: 'website_set' } as NodeJS.ProcessEnv)).toBe(true);
    expect(dailyOnlyWebsiteSet({ VENDOR_SIGNALS_DAILY: 'true' } as NodeJS.ProcessEnv)).toBe(false);
    expect(dailyOnlyWebsiteSet({} as NodeJS.ProcessEnv)).toBe(false);
  });
  it('is switched on for staging with the narrower scope, and for no other environment', () => {
    const staging = readFileSync('apphosting.staging.yaml', 'utf8');
    expect(staging).toMatch(/variable: VENDOR_SIGNALS_ENABLED\n\s+value: "true"/);
    expect(staging).toMatch(/variable: VENDOR_SIGNALS_DAILY\n\s+value: website_set/);
    const others = readdirSync('.').filter((f) => /^apphosting.*\.ya?ml$/.test(f) && f !== 'apphosting.staging.yaml');
    expect(others.length).toBeGreaterThan(0);
    for (const file of others) expect(readFileSync(file, 'utf8')).not.toContain('VENDOR_SIGNALS');
  });
  it('runs only so many checks at one time in one process', async () => {
    const release: Array<() => void> = [];
    const db = {
      collection: () => ({ doc: () => ({}) }),
      runTransaction: () => new Promise((resolve) => release.push(() => resolve({ outcome: 'removed' }))),
    } as never;
    const start = () => checkVendor({ db, vendorId: 'v1', deps: offlineCheckDeps(), nowMs: Date.now() });
    const running = Array.from({ length: MAX_CHECKS_IN_FLIGHT }, start);
    expect(await start()).toBe('full');
    release.forEach((go) => go());
    expect(await Promise.all(running)).toEqual(running.map(() => 'removed'));
    // The places are free again.
    const again = start();
    release[release.length - 1]();
    expect(await again).toBe('removed');
    expect(WEB_STOP_MARGIN_MS).toBeLessThan(CHECK_DEADLINE_MS);
  });
  it('a check that hangs ends as "could not be checked" for all seven, well inside its claim', async () => {
    const results = await withDeadline(new Promise(() => {}), 20);
    expect(results).toHaveLength(7);
    expect(results.every((r) => r.status === 'unknown')).toBe(true);
    expect(CHECK_DEADLINE_MS * 2).toBeLessThanOrEqual(CLAIM_MS);
  });
  it('a check that throws ends the same way, and a normal one passes through', async () => {
    expect((await withDeadline(Promise.reject(new Error('x')), 1000)).every((r) => r.status === 'unknown')).toBe(true);
    expect(await withDeadline(Promise.resolve([{ id: 'spf', status: 'ok', code: 'present' }]), 1000)).toEqual([{ id: 'spf', status: 'ok', code: 'present' }]);
  });
});

describe('outside checks: request failures', () => {
  it('sorts errors into findings and "could not check"', () => {
    const e = (code: string) => Object.assign(new Error(code), { code });
    expect(classifyRequestError(e('CERT_HAS_EXPIRED'))).toBe('cert_expired');
    expect(classifyRequestError(e('ERR_TLS_CERT_ALTNAME_INVALID'))).toBe('cert_name_mismatch');
    expect(classifyRequestError(e('DEPTH_ZERO_SELF_SIGNED_CERT'))).toBe('cert_untrusted');
    expect(classifyRequestError(e('ECONNREFUSED'))).toBe('refused');
    expect(classifyRequestError(e('OUTSIDE_CHECK_TIMEOUT'))).toBe('timeout');
    expect(classifyRequestError(e('ERR_SSL_WRONG_VERSION_NUMBER'))).toBe('tls_error');
    expect(classifyRequestError(e('ECONNRESET'))).toBe('network');
    expect(classifyRequestError(null)).toBe('network');
  });
});
