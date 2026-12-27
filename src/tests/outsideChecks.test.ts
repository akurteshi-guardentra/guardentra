// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  attentionCount,
  diffChecks,
  mergeWithPrevious,
  outsideCheckSentence,
  outsideSummaryLabel,
  worstStatus,
  type OutsideCheckResult,
} from '../lib/vendor/outsideChecks';
import { domainFromContactEmail, mailDomainOf, normalizeHost, resolveVendorDomain, selfAndParents } from '../../server/lib/vendorSignals/domain';
import { isPublicIPv4, resolvePublicAddress } from '../../server/lib/vendorSignals/netGuard';
import {
  breachesFor,
  isRecentBreach,
  makeCatalogueLoader,
  parseCatalogue,
  CATALOGUE_RETRY_MS,
  CATALOGUE_STALE_MS,
  CATALOGUE_TTL_MS,
} from '../../server/lib/vendorSignals/breachCatalogue';
import { breachResult, dmarcPolicy, dmarcResult, runOutsideChecks, spfResult, websiteResults, type CheckDeps } from '../../server/lib/vendorSignals/checks';
import { fetchFollowing, looksLikeSecurityTxt, observeWebsite, redirectTarget, type RawHttpsGet, type RawHttpsResult } from '../../server/lib/vendorSignals/web';

const NOW = Date.parse('2026-12-26T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const c = (id: OutsideCheckResult['id'], status: OutsideCheckResult['status'], code = 'x'): OutsideCheckResult => ({ id, status, code });

describe('outside checks: summing up', () => {
  it('the worst finding wins, and "could not check" never outranks a finding', () => {
    expect(worstStatus([c('https', 'ok'), c('spf', 'warn'), c('hsts', 'unknown')])).toBe('warn');
    expect(worstStatus([c('https', 'ok'), c('breach', 'alert'), c('spf', 'warn')])).toBe('alert');
    expect(worstStatus([c('https', 'ok'), c('hsts', 'unknown')])).toBe('ok');
    expect(worstStatus([c('https', 'unknown'), c('hsts', 'unknown')])).toBe('unknown');
    expect(worstStatus([])).toBe('ok');
  });
  it('counts only warnings and alerts as "to look at"', () => {
    expect(attentionCount([c('https', 'ok'), c('spf', 'warn'), c('breach', 'alert'), c('security_txt', 'note'), c('hsts', 'unknown')])).toBe(2);
  });
  it('labels the list line', () => {
    expect(outsideSummaryLabel({ state: 'no_website', worst: 'ok', attention: 0 })).toBe('Outside checks: no website');
    expect(outsideSummaryLabel({ state: 'pending', worst: 'ok', attention: 0 })).toBe('Outside checks: first check pending');
    expect(outsideSummaryLabel({ state: 'checked', worst: 'warn', attention: 2 })).toBe('Outside checks: 2 to look at');
    expect(outsideSummaryLabel({ state: 'checked', worst: 'note', attention: 0 })).toBe('Outside checks: nothing to look at');
    expect(outsideSummaryLabel({ state: 'checked', worst: 'unknown', attention: 0 })).toBe('Outside checks: could not check');
  });
});

describe('outside checks: what changed', () => {
  it('records a status that moved, with the time of the check', () => {
    expect(diffChecks([c('spf', 'ok'), c('https', 'ok')], [c('spf', 'warn'), c('https', 'ok')], 'T')).toEqual([
      { id: 'spf', from: 'ok', to: 'warn', at: 'T' },
    ]);
  });
  it('a check that could not be completed is not a change, in either direction', () => {
    expect(diffChecks([c('https', 'ok')], [c('https', 'unknown')], 'T')).toEqual([]);
    expect(diffChecks([c('https', 'unknown')], [c('https', 'alert')], 'T')).toEqual([]);
  });
  it('a first run changes nothing', () => {
    expect(diffChecks([], [c('https', 'alert')], 'T')).toEqual([]);
  });
  it('keeps the last known answer when a check could not be repeated, and marks it', () => {
    const merged = mergeWithPrevious([c('https', 'alert', 'cert_expired')], [c('https', 'unknown', 'unreachable'), c('spf', 'unknown', 'lookup_failed')], '2026-12-26T00:00:00.000Z');
    expect(merged[0]).toMatchObject({ id: 'https', status: 'alert', code: 'cert_expired', facts: { stale: 1, staleSince: '2026-12-26T00:00:00.000Z' } });
    expect(merged[1]).toMatchObject({ id: 'spf', status: 'unknown' });
  });
  it('a last known answer stands for three days of failed checks, then becomes "could not check"', () => {
    const silent = [c('https', 'unknown', 'unreachable')];
    let kept = mergeWithPrevious([c('https', 'ok', 'valid')], silent, '2026-12-26T00:00:00.000Z');
    kept = mergeWithPrevious(kept, silent, '2026-12-27T00:00:00.000Z');
    kept = mergeWithPrevious(kept, silent, '2026-12-29T00:00:00.000Z');
    expect(kept[0]).toMatchObject({ status: 'ok', facts: { stale: 1, staleSince: '2026-12-26T00:00:00.000Z' } });
    kept = mergeWithPrevious(kept, silent, '2026-12-29T00:00:01.000Z');
    expect(kept[0]).toEqual({ id: 'https', status: 'unknown', code: 'unreachable' });
  });
  it('a certificate day count is never kept: it would go out of date by itself', () => {
    const merged = mergeWithPrevious([{ id: 'cert_expiry', status: 'ok', code: 'plenty', facts: { daysLeft: 40 } }], [c('cert_expiry', 'unknown', 'not_checked')], '2026-12-26T00:00:00.000Z');
    expect(merged[0]).toEqual({ id: 'cert_expiry', status: 'unknown', code: 'not_checked' });
  });
});

describe('outside checks: which name is checked', () => {
  it.each([
    ['https://www.Example.com/about?x=1', 'www.example.com'],
    ['example.com.', 'example.com'],
    ['EXAMPLE.COM:443', 'example.com'],
    ['  sub.vendor.co.uk  ', 'sub.vendor.co.uk'],
    ['bücher.example.org', 'xn--bcher-kva.example.org'],
  ])('accepts %s', (raw, host) => {
    expect(normalizeHost(raw)).toBe(host);
  });
  it.each([
    '', 'localhost', 'intranet', '127.0.0.1', 'http://127.0.0.1/', '10.0.0.5', '169.254.169.254', 'http://[::1]/', '[fd00::1]',
    '2130706433', '0x7f.0.0.1', 'vendor.local', 'db.internal', 'metadata.google.internal', 'x.test', 'user@vendor.com',
    'https://user:pw@vendor.com', 'vendor.com:8080', 'vendor.com:22x', 'ven dor.com', 'vendor..com', '-vendor.com', 'vendor.com\\@evil.com',
    'a'.repeat(64) + '.com', 'vendor.123', 'a.onion', 'ftp://', 'http://',
  ])('refuses %s', (raw) => {
    expect(normalizeHost(raw)).toBeNull();
  });
  it('refuses a value that is not text, and one that is too long', () => {
    expect(normalizeHost(42)).toBeNull();
    expect(normalizeHost(`${'a.'.repeat(140)}com`)).toBeNull();
  });
  it('takes the domain of the contact, but not of a mailbox provider', () => {
    expect(domainFromContactEmail('Jane@Vendor.io')).toBe('vendor.io');
    expect(domainFromContactEmail('someone@gmail.com')).toBeNull();
    expect(domainFromContactEmail('not-an-address')).toBeNull();
    expect(domainFromContactEmail(undefined)).toBeNull();
  });
  it('the administrator’s website wins over the contact’s domain', () => {
    expect(resolveVendorDomain({ manualDomain: 'vendor.com', contactEmail: 'a@other.io' })).toEqual({ domain: 'vendor.com', source: 'manual' });
    expect(resolveVendorDomain({ manualDomain: '', contactEmail: 'a@other.io' })).toEqual({ domain: 'other.io', source: 'contact_email' });
    expect(resolveVendorDomain({ manualDomain: 'localhost', contactEmail: 'a@gmail.com' })).toEqual({ domain: '', source: 'none' });
  });
  it('knows the parents of a name down to two labels', () => {
    expect(selfAndParents('app.eu.vendor.com')).toEqual(['app.eu.vendor.com', 'eu.vendor.com', 'vendor.com']);
    expect(mailDomainOf('www.vendor.com')).toBe('vendor.com');
    expect(mailDomainOf('www.com')).toBe('www.com');
  });
});

describe('outside checks: where the server may connect', () => {
  it.each(['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.15.255.255', '172.32.0.1', '100.63.255.255', '100.128.0.1', '223.255.255.255'])(
    'allows the public address %s',
    (address) => {
      expect(isPublicIPv4(address)).toBe(true);
    },
  );
  it.each([
    '0.0.0.0', '10.1.2.3', '100.64.0.1', '100.127.255.255', '127.0.0.1', '127.255.255.255', '169.254.169.254', '172.16.0.1', '172.31.255.255',
    '192.168.1.1', '192.0.0.1', '192.0.2.1', '198.18.0.1', '198.19.255.255', '198.51.100.7', '203.0.113.9', '224.0.0.1', '240.0.0.1',
    '255.255.255.255', '::1', '::ffff:127.0.0.1', 'fe80::1', '2001:db8::1', '010.0.0.1', '1.2.3', '1.2.3.4.5', '256.1.1.1', '0x7f.0.0.1', '', 'vendor.com',
  ])('refuses %s', (address) => {
    expect(isPublicIPv4(address)).toBe(false);
  });
  it('refuses a name when any of its addresses is private', async () => {
    expect(await resolvePublicAddress('vendor.com', async () => ['93.184.216.34'])).toEqual({ ok: true, address: '93.184.216.34' });
    expect(await resolvePublicAddress('rebind.example.org', async () => ['93.184.216.34', '10.0.0.1'])).toEqual({ ok: false, reason: 'not_public' });
    expect(await resolvePublicAddress('meta.example.org', async () => ['169.254.169.254'])).toEqual({ ok: false, reason: 'not_public' });
    expect(await resolvePublicAddress('none.example.org', async () => [])).toEqual({ ok: false, reason: 'no_address' });
    expect(await resolvePublicAddress('gone.example.org', async () => { throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }); })).toEqual({ ok: false, reason: 'no_address' });
    expect(await resolvePublicAddress('slow.example.org', async () => { throw Object.assign(new Error('x'), { code: 'ETIMEOUT' }); })).toEqual({ ok: false, reason: 'lookup_failed' });
  });
});

const page = (over: Partial<Extract<RawHttpsResult, { ok: true }>> = {}): RawHttpsResult => ({
  ok: true, status: 200, headers: {}, body: '<html></html>', certValidToMs: NOW + 90 * DAY, ...over,
});

function site(routes: Record<string, RawHttpsResult>, dns: Record<string, string[] | 'none' | 'fail'> = {}) {
  const calls: string[] = [];
  const resolve4 = async (host: string) => {
    const answer = dns[host] ?? ['93.184.216.34'];
    if (answer === 'none') throw Object.assign(new Error('x'), { code: 'ENOTFOUND' });
    if (answer === 'fail') throw Object.assign(new Error('x'), { code: 'ESERVFAIL' });
    return answer;
  };
  const rawGet: RawHttpsGet = async ({ host, address, path }) => {
    calls.push(`${host}${path}@${address}`);
    return routes[`${host}${path}`] ?? { ok: false, failure: 'refused' };
  };
  return { deps: { resolve4, rawGet }, calls };
}

describe('outside checks: looking at the website', () => {
  it('reads certificate, HSTS and security.txt from a healthy site', async () => {
    const { deps, calls } = site({
      'vendor.com/': page({ headers: { 'strict-transport-security': 'max-age=31536000; includeSubDomains' } }),
      'vendor.com/.well-known/security.txt': page({ headers: { 'content-type': 'text/plain; charset=utf-8' }, body: 'Contact: mailto:security@vendor.com\nExpires: 2027-01-01T00:00:00Z' }),
    });
    const seen = await observeWebsite('vendor.com', deps);
    expect(seen).toMatchObject({ reach: 'ok', answeredHost: 'vendor.com', hsts: true, securityTxt: 'present', certValidToMs: NOW + 90 * DAY });
    // The connection goes to the vetted address, never to the name.
    expect(calls.every((call) => call.endsWith('@93.184.216.34'))).toBe(true);
  });
  it('tries www when the bare name has no address', async () => {
    const { deps } = site({ 'www.vendor.com/': page(), 'www.vendor.com/.well-known/security.txt': page({ status: 404, body: 'Not found' }) }, { 'vendor.com': 'none' });
    expect(await observeWebsite('vendor.com', deps)).toMatchObject({ reach: 'ok', answeredHost: 'www.vendor.com', hsts: false, securityTxt: 'missing' });
  });
  it('follows a redirect to another host for the same path, and vets the new name too', async () => {
    const { deps, calls } = site({
      'vendor.com/': page({ status: 301, headers: { location: 'https://www.vendor.com/home' } }),
      'www.vendor.com/': page({ headers: { 'strict-transport-security': 'max-age=600' } }),
    });
    expect(await observeWebsite('vendor.com', deps)).toMatchObject({ reach: 'ok', hsts: true });
    expect(calls).toContain('www.vendor.com/@93.184.216.34');
  });
  it('never requests a path that a redirect names', async () => {
    const { deps, calls } = site({
      'vendor.com/': page({ status: 302, headers: { location: 'https://victim.example.org/admin/delete?id=1' } }),
      'vendor.com/.well-known/security.txt': page({ status: 302, headers: { location: 'https://victim.example.org/api/reset' } }),
      'victim.example.org/': page(),
    });
    await observeWebsite('vendor.com', deps);
    expect(calls.map((call) => call.split('@')[0]).sort()).toEqual([
      'vendor.com/', 'vendor.com/.well-known/security.txt', 'victim.example.org/', 'victim.example.org/.well-known/security.txt',
    ]);
  });
  it('a redirect to another page of the same site is taken as the answer', async () => {
    const { deps, calls } = site({ 'vendor.com/': page({ status: 302, headers: { location: '/en/', 'strict-transport-security': 'max-age=600' } }) });
    const out = await fetchFollowing('vendor.com', '/', deps);
    expect(out.ok && out.response.status).toBe(302);
    expect(calls).toEqual(['vendor.com/@93.184.216.34']);
  });
  it('never follows a redirect into a private network', async () => {
    const { deps, calls } = site(
      { 'vendor.com/': page({ status: 302, headers: { location: 'https://inside.vendor.com/admin' } }), 'inside.vendor.com/': page() },
      { 'inside.vendor.com': ['10.0.0.8'] },
    );
    const out = await fetchFollowing('vendor.com', '/', deps);
    expect(out).toEqual({ ok: false, failure: 'not_public' });
    expect(calls).toEqual(['vendor.com/@93.184.216.34']);
  });
  it('does not connect at all when the name itself points inside', async () => {
    const { deps, calls } = site({ 'vendor.com/': page() }, { 'vendor.com': ['127.0.0.1'], 'www.vendor.com': ['169.254.169.254'] });
    expect(await observeWebsite('vendor.com', deps)).toMatchObject({ reach: 'unreachable', securityTxt: 'unknown' });
    expect(calls).toEqual([]);
  });
  it('stops after a few redirects', async () => {
    const { deps, calls } = site({
      'vendor.com/': page({ status: 302, headers: { location: 'https://www.vendor.com/' } }),
      'www.vendor.com/': page({ status: 302, headers: { location: 'https://vendor.com/' } }),
    });
    expect(await fetchFollowing('vendor.com', '/', deps)).toEqual({ ok: false, failure: 'bad_redirect' });
    expect(calls).toHaveLength(4);
  });
  it('a bot filter or a server error is not counted as a missing setting', async () => {
    for (const status of [403, 429, 503]) {
      const { deps } = site({
        'vendor.com/': page({ status }),
        'vendor.com/.well-known/security.txt': page({ status }),
      });
      expect(await observeWebsite('vendor.com', deps)).toMatchObject({ reach: 'ok', hsts: null, securityTxt: 'unknown' });
      const shown = websiteResults(await observeWebsite('vendor.com', deps), NOW);
      for (const id of ['hsts', 'security_txt']) {
        const check = shown.find((r) => r.id === id)!;
        expect(check).toMatchObject({ status: 'unknown', code: 'no_normal_page' });
        expect(outsideCheckSentence(check)).toContain('error or a block page');
      }
    }
    const { deps } = site({
      'vendor.com/': page({ status: 403, headers: { 'strict-transport-security': 'max-age=600' } }),
      'vendor.com/.well-known/security.txt': page({ status: 404 }),
    });
    expect(await observeWebsite('vendor.com', deps)).toMatchObject({ hsts: true, securityTxt: 'missing' });
  });
  it('one slow part does not cost the others their answer', async () => {
    const { deps } = site({ 'vendor.com/': page(), 'vendor.com/.well-known/security.txt': page({ status: 404 }) });
    const results = await runOutsideChecks('vendor.com', {
      ...deps,
      resolveTxt: () => new Promise(() => {}),
      loadBreachCatalogue: async () => [],
    }, NOW, { partMs: 30 });
    const byId = Object.fromEntries(results.map((r) => [r.id, r.status]));
    expect(byId).toMatchObject({ https: 'ok', hsts: 'warn', security_txt: 'note', spf: 'unknown', dmarc: 'unknown', breach: 'ok' });
  });
  it('the DMARC search ends: at most eight names, and none after the stop time', async () => {
    const asked: string[] = [];
    const none = async (name: string): Promise<string[][]> => {
      asked.push(name);
      throw Object.assign(new Error('x'), { code: 'ENOTFOUND' });
    };
    const long = `${Array.from({ length: 40 }, (_, i) => `a${i}`).join('.')}.vendor.com`;
    expect((await dmarcResult(long, none)).code).toBe('missing');
    expect(asked).toHaveLength(8);
    expect(asked[0]).toBe(`_dmarc.${long}`);
    expect(asked[7]).toBe('_dmarc.vendor.com');
    asked.length = 0;
    expect(await dmarcResult(long, none, () => asked.length >= 2)).toEqual({ id: 'dmarc', status: 'unknown', code: 'lookup_failed' });
    expect(asked).toHaveLength(2);
  });
  it('starts no lookup and no request once its stop time has passed', async () => {
    let lookups = 0;
    let requests = 0;
    let now = 1000;
    const timed = {
      resolve4: async () => { lookups += 1; now += 500; return ['93.184.216.34']; },
      rawGet: (async () => { requests += 1; return { ok: true, status: 200, headers: {}, body: '', certValidToMs: null }; }) as RawHttpsGet,
      clock: () => now,
    };
    expect(await fetchFollowing('vendor.com', '/', { ...timed, stopAtMs: 1000 })).toEqual({ ok: false, failure: 'timeout' });
    expect([lookups, requests]).toEqual([0, 0]);
    // The time runs out during the lookup: the request is not sent.
    expect(await fetchFollowing('vendor.com', '/', { ...timed, stopAtMs: 1400 })).toEqual({ ok: false, failure: 'timeout' });
    expect([lookups, requests]).toEqual([1, 0]);
    const seen = await observeWebsite('vendor.com', { ...timed, stopAtMs: now });
    expect(seen.reach).toBe('unreachable');
    expect([lookups, requests]).toEqual([1, 0]);
  });
  it('only follows redirects that stay on HTTPS, port 443 and a public name', () => {
    expect(redirectTarget('https://www.vendor.com/a?b=1', 'vendor.com')).toEqual({ host: 'www.vendor.com', path: '/a?b=1' });
    expect(redirectTarget('/login', 'vendor.com')).toEqual({ host: 'vendor.com', path: '/login' });
    expect(redirectTarget('http://vendor.com/', 'vendor.com')).toBeNull();
    expect(redirectTarget('https://vendor.com:8443/', 'vendor.com')).toBeNull();
    expect(redirectTarget('https://127.0.0.1/', 'vendor.com')).toBeNull();
    expect(redirectTarget('https://localhost/', 'vendor.com')).toBeNull();
    expect(redirectTarget('https://u:p@vendor.com/', 'vendor.com')).toBeNull();
    expect(redirectTarget('file:///etc/passwd', 'vendor.com')).toBeNull();
    expect(redirectTarget(undefined, 'vendor.com')).toBeNull();
  });
  it('reports a certificate problem as a finding, without trying www', async () => {
    const { deps, calls } = site({ 'vendor.com/': { ok: false, failure: 'cert_expired' }, 'www.vendor.com/': page() });
    expect(await observeWebsite('vendor.com', deps)).toMatchObject({ reach: 'cert_expired' });
    expect(calls).toHaveLength(1);
  });
  it('a site that takes no encrypted connection is "no https"; one that is silent is "unreachable"', async () => {
    expect((await observeWebsite('vendor.com', site({}).deps)).reach).toBe('no_https');
    const silent = site({ 'vendor.com/': { ok: false, failure: 'timeout' }, 'www.vendor.com/': { ok: false, failure: 'timeout' } });
    expect((await observeWebsite('vendor.com', silent.deps)).reach).toBe('unreachable');
  });
  it('an HTML error page served with 200 is not a security.txt', () => {
    const ok = (over: object) => page(over) as Extract<RawHttpsResult, { ok: true }>;
    expect(looksLikeSecurityTxt(ok({ headers: { 'content-type': 'text/html' }, body: 'Contact: us' }))).toBe(false);
    expect(looksLikeSecurityTxt(ok({ headers: { 'content-type': 'text/plain' }, body: '<html>Not found</html>' }))).toBe(false);
    expect(looksLikeSecurityTxt(ok({ status: 404, headers: { 'content-type': 'text/plain' }, body: 'Contact: a@b.c' }))).toBe(false);
    expect(looksLikeSecurityTxt(ok({ body: '# hello\ncontact: https://vendor.com/report' }))).toBe(true);
  });
});

describe('outside checks: verdicts', () => {
  const seen = (over: object) => ({ reach: 'ok' as const, answeredHost: 'vendor.com', certValidToMs: NOW + 90 * DAY, hsts: true, securityTxt: 'present' as const, ...over });
  const byId = (results: OutsideCheckResult[]) => Object.fromEntries(results.map((r) => [r.id, `${r.status}:${r.code}`]));

  it('a healthy site is fine on all four website checks', () => {
    expect(byId(websiteResults(seen({}), NOW))).toEqual({ https: 'ok:valid', cert_expiry: 'ok:plenty', hsts: 'ok:present', security_txt: 'ok:present' });
  });
  it('warns when the certificate runs out within two weeks, and alerts when it has', () => {
    const soon = websiteResults(seen({ certValidToMs: NOW + 5 * DAY + 1000 }), NOW).find((r) => r.id === 'cert_expiry');
    expect(soon).toEqual({ id: 'cert_expiry', status: 'warn', code: 'soon', facts: { daysLeft: 5 } });
    expect(byId(websiteResults(seen({ certValidToMs: NOW + 14 * DAY }), NOW)).cert_expiry).toBe('ok:plenty');
    expect(byId(websiteResults(seen({ reach: 'cert_expired', certValidToMs: null, hsts: null, securityTxt: 'unknown' }), NOW))).toEqual({
      https: 'alert:cert_expired', cert_expiry: 'alert:expired', hsts: 'unknown:not_checked', security_txt: 'unknown:not_checked',
    });
  });
  it('missing HSTS is a warning; missing security.txt is only a note', () => {
    expect(byId(websiteResults(seen({ hsts: false, securityTxt: 'missing' }), NOW))).toMatchObject({ hsts: 'warn:missing', security_txt: 'note:missing' });
  });
  it('a site that did not answer is "could not check", never a weakness', () => {
    const results = websiteResults(seen({ reach: 'unreachable', certValidToMs: null, hsts: null, securityTxt: 'unknown' }), NOW);
    expect(results.every((r) => r.status === 'unknown')).toBe(true);
  });
  it('an untrusted or mismatched certificate and no HTTPS are findings', () => {
    expect(byId(websiteResults(seen({ reach: 'cert_untrusted' }), NOW)).https).toBe('warn:cert_untrusted');
    expect(byId(websiteResults(seen({ reach: 'cert_name_mismatch' }), NOW)).https).toBe('alert:cert_name_mismatch');
    expect(byId(websiteResults(seen({ reach: 'no_https' }), NOW)).https).toBe('warn:no_https');
  });

  const txt = (records: Record<string, string[][] | 'none' | 'fail'>) => async (name: string) => {
    const answer = records[name] ?? 'none';
    if (answer === 'none') throw Object.assign(new Error('x'), { code: 'ENODATA' });
    if (answer === 'fail') throw Object.assign(new Error('x'), { code: 'ETIMEOUT' });
    return answer;
  };

  it('SPF: present, missing, doubled, and a failed lookup', async () => {
    expect(await spfResult('vendor.com', txt({ 'vendor.com': [['google-site-verification=abc'], ['v=spf1 include:_spf.goo', 'gle.com ~all']] }))).toMatchObject({ status: 'ok', code: 'present' });
    expect(await spfResult('vendor.com', txt({ 'vendor.com': [['something else']] }))).toMatchObject({ status: 'warn', code: 'missing' });
    expect(await spfResult('vendor.com', txt({}))).toMatchObject({ status: 'warn', code: 'missing' });
    expect(await spfResult('vendor.com', txt({ 'vendor.com': [['v=spf1 -all'], ['V=SPF1 mx -all']] }))).toMatchObject({ status: 'warn', code: 'multiple' });
    expect(await spfResult('vendor.com', txt({ 'vendor.com': [['v=spf10 nope']] }))).toMatchObject({ code: 'missing' });
    expect(await spfResult('vendor.com', txt({ 'vendor.com': 'fail' }))).toMatchObject({ status: 'unknown', code: 'lookup_failed' });
  });
  it('DMARC: enforced, watching only, missing, on a parent name, and a failed lookup', async () => {
    expect(await dmarcResult('vendor.com', txt({ '_dmarc.vendor.com': [['v=DMARC1; p=reject; rua=mailto:x@vendor.com']] }))).toMatchObject({ status: 'ok', code: 'enforced' });
    expect(await dmarcResult('vendor.com', txt({ '_dmarc.vendor.com': [['v=DMARC1;p=quarantine']] }))).toMatchObject({ status: 'ok', code: 'enforced' });
    expect(await dmarcResult('vendor.com', txt({ '_dmarc.vendor.com': [['v=DMARC1; p=none']] }))).toMatchObject({ status: 'note', code: 'monitor_only' });
    expect(await dmarcResult('vendor.com', txt({}))).toMatchObject({ status: 'warn', code: 'missing' });
    expect(await dmarcResult('mail.vendor.com', txt({ '_dmarc.vendor.com': [['v=DMARC1; p=reject; sp=none']] }))).toMatchObject({ status: 'note', code: 'monitor_only' });
    expect(await dmarcResult('mail.vendor.com', txt({ '_dmarc.vendor.com': [['v=DMARC1; p=reject']] }))).toMatchObject({ status: 'ok', code: 'enforced' });
    expect(await dmarcResult('mail.vendor.com', txt({ '_dmarc.mail.vendor.com': 'fail' }))).toMatchObject({ status: 'unknown', code: 'lookup_failed' });
    expect(dmarcPolicy('v=spf1 -all', false)).toBeNull();
    expect(dmarcPolicy('v=DMARC1; p=bogus', false)).toBeNull();
  });
});

const hibp = [
  { Name: 'Vendor', Title: 'Vendor', Domain: 'vendor.com', BreachDate: '2026-03-10', IsVerified: true },
  { Name: 'Vendor2019', Title: 'Vendor (2019)', Domain: 'Vendor.com', BreachDate: '2019-01-05', IsVerified: true },
  { Name: 'Rumour', Title: 'Rumour', Domain: 'clean.io', BreachDate: '2026-01-01', IsVerified: false },
  { Name: 'Spam', Title: 'Spam', Domain: 'clean.io', BreachDate: '2026-01-01', IsVerified: true, IsSpamList: true },
  { Name: 'Logs', Title: 'Logs', Domain: 'clean.io', BreachDate: '2026-01-01', IsVerified: true, IsStealerLog: true },
  { Name: 'Fake', Title: 'Fake', Domain: 'clean.io', BreachDate: '2026-01-01', IsVerified: true, IsFabricated: true },
  { Name: 'Old', Title: '<b>Old</b> Co', Domain: 'old.io', BreachDate: '2015-06-01', IsVerified: true },
  { Name: 'NoDomain', Title: 'No domain', Domain: '', BreachDate: '2026-01-01', IsVerified: true },
  'junk',
];

describe('outside checks: public breach list', () => {
  const catalogue = parseCatalogue(hibp);
  it('keeps verified breaches of a named site only', () => {
    expect(catalogue.map((b) => b.domain).sort()).toEqual(['old.io', 'vendor.com', 'vendor.com']);
    expect(catalogue.find((b) => b.domain === 'old.io')?.title).toBe('b Old /b  Co');
    expect(parseCatalogue({ not: 'a list' })).toEqual([]);
  });
  it('matches exactly the named site, newest first, and never a parent name', () => {
    expect(breachesFor('vendor.com', catalogue).map((b) => b.breachDate)).toEqual(['2026-03-10', '2019-01-05']);
    expect(breachesFor('www.vendor.com', catalogue)).toHaveLength(2);
    // A site hosted under another company's name does not inherit that company's breach.
    expect(breachesFor('app.vendor.com', catalogue)).toEqual([]);
    expect(breachesFor('notvendor.com', catalogue)).toEqual([]);
    expect(breachesFor('clean.io', catalogue)).toEqual([]);
  });
  it('a breach of the last two years is an alert, an older one a note, none is fine', async () => {
    const load = async () => catalogue;
    expect(await breachResult('vendor.com', load, NOW)).toEqual({
      id: 'breach', status: 'alert', code: 'recent',
      facts: { count: 2, latestTitle: 'Vendor', latestMonth: 'March 2026', latestDate: '2026-03-10' },
    });
    expect(await breachResult('old.io', load, NOW)).toMatchObject({ status: 'note', code: 'older', facts: { count: 1, latestMonth: 'June 2015' } });
    expect(await breachResult('clean.io', load, NOW)).toMatchObject({ status: 'ok', code: 'none' });
    expect(isRecentBreach('2024-12-27', NOW)).toBe(true);
    expect(isRecentBreach('2024-12-25', NOW)).toBe(false);
  });
  it('says "could not be read", never "clean", when the list is unavailable', async () => {
    expect(await breachResult('vendor.com', async () => null, NOW)).toMatchObject({ status: 'unknown', code: 'list_unavailable' });
    expect(await breachResult('vendor.com', async () => { throw new Error('x'); }, NOW)).toMatchObject({ status: 'unknown' });
  });
  it('downloads the list once a day, sends no vendor name, and survives an outage on the old copy', async () => {
    const urls: string[] = [];
    let mode: 'ok' | 'down' | 'empty' = 'ok';
    const load = makeCatalogueLoader(async (url, init) => {
      urls.push(url);
      expect(init.headers['User-Agent']).toBe('test-agent');
      if (mode === 'down') return { ok: false, status: 503, text: async () => '' };
      return { ok: true, status: 200, text: async () => JSON.stringify(mode === 'empty' ? [] : hibp) };
    }, 'test-agent');
    expect(await load(NOW)).toHaveLength(3);
    expect(await load(NOW + 1000)).toHaveLength(3);
    expect(urls).toEqual(['https://haveibeenpwned.com/api/v3/breaches']);
    mode = 'down';
    expect(await load(NOW + CATALOGUE_TTL_MS + 1)).toHaveLength(3);
    expect(urls).toHaveLength(2);
    // Not asked again right away after a failure.
    expect(await load(NOW + CATALOGUE_TTL_MS + 2)).toHaveLength(3);
    expect(urls).toHaveLength(2);
    mode = 'empty';
    expect(await load(NOW + CATALOGUE_TTL_MS + CATALOGUE_RETRY_MS + 5)).toHaveLength(3);
    expect(urls).toHaveLength(3);
    // Too old to trust: no answer rather than an outdated "clean".
    mode = 'down';
    expect(await load(NOW + CATALOGUE_STALE_MS + 10)).toBeNull();
  });
  it('gives no answer when the first download fails', async () => {
    const load = makeCatalogueLoader(async () => { throw new Error('offline'); }, 'test-agent');
    expect(await load(NOW)).toBeNull();
  });
});

describe('outside checks: one full run', () => {
  it('returns all seven checks and never throws, even when everything fails', async () => {
    const broken: CheckDeps = {
      resolve4: async () => { throw new Error('boom'); },
      resolveTxt: async () => { throw new Error('boom'); },
      rawGet: async () => { throw new Error('boom'); },
      loadBreachCatalogue: async () => { throw new Error('boom'); },
    };
    const results = await runOutsideChecks('vendor.com', broken, NOW);
    expect(results.map((r) => r.id).sort()).toEqual(['breach', 'cert_expiry', 'dmarc', 'hsts', 'https', 'security_txt', 'spf']);
    expect(results.every((r) => r.status === 'unknown')).toBe(true);
  });
  it('checks email and breaches under the name without www', async () => {
    const asked: string[] = [];
    const { deps } = site({ 'www.vendor.com/': page() });
    const results = await runOutsideChecks('www.vendor.com', {
      ...deps,
      resolveTxt: async (name) => { asked.push(name); return name === 'vendor.com' ? [['v=spf1 -all']] : [['v=DMARC1; p=reject']]; },
      loadBreachCatalogue: async () => parseCatalogue(hibp),
    }, NOW);
    expect(asked.sort()).toEqual(['_dmarc.vendor.com', 'vendor.com']);
    expect(results.find((r) => r.id === 'breach')).toMatchObject({ status: 'alert' });
  });
  it('has a sentence for every result it can produce', async () => {
    const samples: OutsideCheckResult[] = [
      ...websiteResults({ reach: 'ok', answeredHost: 'v', certValidToMs: NOW + 90 * DAY, hsts: true, securityTxt: 'present' }, NOW),
      ...websiteResults({ reach: 'ok', answeredHost: 'v', certValidToMs: NOW + 2 * DAY, hsts: false, securityTxt: 'missing' }, NOW),
      ...websiteResults({ reach: 'cert_expired', answeredHost: 'v', certValidToMs: null, hsts: null, securityTxt: 'unknown' }, NOW),
      ...websiteResults({ reach: 'cert_name_mismatch', answeredHost: 'v', certValidToMs: null, hsts: null, securityTxt: 'unknown' }, NOW),
      ...websiteResults({ reach: 'cert_untrusted', answeredHost: 'v', certValidToMs: null, hsts: null, securityTxt: 'unknown' }, NOW),
      ...websiteResults({ reach: 'no_https', answeredHost: 'v', certValidToMs: null, hsts: null, securityTxt: 'unknown' }, NOW),
      ...websiteResults({ reach: 'unreachable', answeredHost: 'v', certValidToMs: null, hsts: null, securityTxt: 'unknown' }, NOW),
      { id: 'spf', status: 'ok', code: 'present' }, { id: 'spf', status: 'warn', code: 'missing' }, { id: 'spf', status: 'warn', code: 'multiple' }, { id: 'spf', status: 'unknown', code: 'lookup_failed' },
      { id: 'dmarc', status: 'ok', code: 'enforced' }, { id: 'dmarc', status: 'note', code: 'monitor_only' }, { id: 'dmarc', status: 'warn', code: 'missing' }, { id: 'dmarc', status: 'unknown', code: 'lookup_failed' },
      await breachResult('vendor.com', async () => parseCatalogue(hibp), NOW),
      await breachResult('old.io', async () => parseCatalogue(hibp), NOW),
      await breachResult('clean.io', async () => parseCatalogue(hibp), NOW),
      await breachResult('clean.io', async () => null, NOW),
    ];
    for (const sample of samples) {
      const sentence = outsideCheckSentence(sample);
      expect(sentence, `${sample.id}:${sample.code}`).not.toBe('Checked.');
      expect(sentence, `${sample.id}:${sample.code}`).not.toBe('This could not be checked this time.');
      expect(sentence).not.toMatch(/undefined|NaN/);
    }
    expect(outsideCheckSentence(samples.find((x) => x.code === 'recent') as OutsideCheckResult)).toBe(
      'The domain is in the public breach list 2 times. The latest, Vendor, happened in March 2026.',
    );
  });
});
