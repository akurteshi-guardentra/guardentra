/**
 * The website part of the outside checks (#472): one small HTTPS request to
 * the vendor's public site, made the careful way.
 *
 *  - The name is resolved once and vetted (netGuard.ts); the connection then
 *    goes to that address, with the name used only for the certificate check.
 *  - Port 443 only, fixed paths only, GET only, no cookies, no credentials.
 *  - Short timeouts and a small body limit. A redirect to another host is
 *    followed a few times for the same path; every hop goes through the
 *    same vetting, and a path named by a redirect is never requested.
 *  - The certificate is always verified. A failed verification is a finding,
 *    never a reason to retry without it.
 */
import https from 'node:https';
import type { TLSSocket } from 'node:tls';
import { normalizeHost } from './domain.ts';
import { resolvePublicAddress, type Resolve4 } from './netGuard.ts';

export const USER_AGENT = 'GuardentraOutsideChecks/1.0 (+https://guardentra.com)';
export const REQUEST_TIMEOUT_MS = 6000;
export const MAX_BODY_BYTES = 16 * 1024;
export const MAX_REDIRECTS = 3;

export type TlsFailure = 'cert_expired' | 'cert_name_mismatch' | 'cert_untrusted';

export type RawHttpsResult =
  | {
      ok: true;
      status: number;
      /** Lower-case header names; only the first value of each. */
      headers: Record<string, string>;
      body: string;
      /** Certificate end date in ms, when the peer presented one. */
      certValidToMs: number | null;
    }
  | { ok: false; failure: TlsFailure | 'refused' | 'tls_error' | 'timeout' | 'network' };

export type RawHttpsGet = (target: { host: string; address: string; path: string }) => Promise<RawHttpsResult>;

const CERT_CODES: Record<string, TlsFailure> = {
  CERT_HAS_EXPIRED: 'cert_expired',
  CERT_NOT_YET_VALID: 'cert_expired',
  ERR_TLS_CERT_ALTNAME_INVALID: 'cert_name_mismatch',
  HOSTNAME_MISMATCH: 'cert_name_mismatch',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'cert_untrusted',
  SELF_SIGNED_CERT_IN_CHAIN: 'cert_untrusted',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'cert_untrusted',
  UNABLE_TO_GET_ISSUER_CERT: 'cert_untrusted',
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'cert_untrusted',
  CERT_UNTRUSTED: 'cert_untrusted',
  CERT_REVOKED: 'cert_untrusted',
};

export function classifyRequestError(err: unknown): Exclude<RawHttpsResult, { ok: true }>['failure'] {
  const code = String((err as { code?: unknown } | null)?.code || '');
  if (CERT_CODES[code]) return CERT_CODES[code];
  if (code === 'ECONNREFUSED') return 'refused';
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT' || code === 'OUTSIDE_CHECK_TIMEOUT') return 'timeout';
  if (code === 'EPROTO' || code.startsWith('ERR_SSL') || code.startsWith('ERR_TLS')) return 'tls_error';
  return 'network';
}

/**
 * The live request. `port` and `ca` exist for the tests, which run it against
 * a local server; production uses 443 and the system's trusted issuers.
 */
export function makeRawHttpsGet(options: { port?: number; ca?: string | Buffer } = {}): RawHttpsGet {
  return ({ host, address, path }) =>
    new Promise<RawHttpsResult>((resolve) => {
      let settled = false;
      const done = (result: RawHttpsResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardStop);
        resolve(result);
      };
      const req = https.request({
        host: address,
        servername: host,
        port: options.port ?? 443,
        path,
        method: 'GET',
        agent: false,
        rejectUnauthorized: true,
        ...(options.ca ? { ca: options.ca } : {}),
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
          Host: host,
          'User-Agent': USER_AGENT,
          Accept: 'text/html,text/plain;q=0.9,*/*;q=0.5',
          'Accept-Encoding': 'identity',
          Connection: 'close',
        },
      });
      // `timeout` above only covers an idle socket; this covers a slow trickle.
      const hardStop = setTimeout(() => {
        req.destroy(Object.assign(new Error('timeout'), { code: 'OUTSIDE_CHECK_TIMEOUT' }));
      }, REQUEST_HARD_STOP_MS);
      hardStop.unref?.();
      req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'OUTSIDE_CHECK_TIMEOUT' })));
      req.on('error', (err) => done({ ok: false, failure: classifyRequestError(err) }));
      req.on('response', (res) => {
        const socket = res.socket as TLSSocket;
        let certValidToMs: number | null = null;
        try {
          const validTo = socket.getPeerCertificate?.()?.valid_to;
          const parsed = validTo ? Date.parse(validTo) : Number.NaN;
          if (Number.isFinite(parsed)) certValidToMs = parsed;
        } catch {
          certValidToMs = null;
        }
        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(res.headers)) {
          const first = Array.isArray(value) ? value[0] : value;
          if (typeof first === 'string') headers[name.toLowerCase()] = first.slice(0, 2048);
        }
        const chunks: Buffer[] = [];
        let size = 0;
        const finish = () =>
          done({
            ok: true,
            status: res.statusCode || 0,
            headers,
            body: Buffer.concat(chunks).toString('utf8'),
            certValidToMs,
          });
        res.on('data', (chunk: Buffer) => {
          if (size >= MAX_BODY_BYTES) return;
          const room = MAX_BODY_BYTES - size;
          chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
          size += Math.min(chunk.length, room);
          // Enough read: stop the download instead of draining a large page.
          if (size >= MAX_BODY_BYTES) {
            finish();
            req.destroy();
          }
        });
        res.on('end', finish);
        res.on('error', finish);
      });
      req.end();
    });
}

export type FetchOutcome =
  | { ok: true; response: Extract<RawHttpsResult, { ok: true }>; finalHost: string }
  | {
      ok: false;
      failure: TlsFailure | 'refused' | 'tls_error' | 'timeout' | 'network' | 'no_address' | 'not_public' | 'lookup_failed' | 'bad_redirect';
    };

export interface WebDeps {
  resolve4: Resolve4;
  rawGet: RawHttpsGet;
  /** No lookup or request starts at or after this time; what is asked later counts as a timeout. */
  stopAtMs?: number;
  clock?: () => number;
}

/** The longest one request can run: its own hard stop. */
export const REQUEST_HARD_STOP_MS = REQUEST_TIMEOUT_MS * 2;

const pastStop = (deps: WebDeps): boolean =>
  typeof deps.stopAtMs === 'number' && (deps.clock ?? Date.now)() >= deps.stopAtMs;

/** Where a redirect points, when it stays on HTTPS, port 443 and a plain public name. */
export function redirectTarget(location: string | undefined, currentHost: string): { host: string; path: string } | null {
  if (!location) return null;
  let url: URL;
  try {
    url = new URL(location, `https://${currentHost}/`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || (url.port && url.port !== '443') || url.username || url.password) return null;
  const host = normalizeHost(url.hostname);
  if (!host) return null;
  const path = `${url.pathname || '/'}${url.search || ''}`;
  return { host, path: path.slice(0, 1024) };
}

/** GET https://host/path. A redirect to another host is followed a few times, every hop vetted, always for the same path. */
export async function fetchFollowing(host: string, path: string, deps: WebDeps): Promise<FetchOutcome> {
  let currentHost = host;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (pastStop(deps)) return { ok: false, failure: 'timeout' };
    const resolved = await resolvePublicAddress(currentHost, deps.resolve4);
    if (!resolved.ok) return { ok: false, failure: resolved.reason };
    if (pastStop(deps)) return { ok: false, failure: 'timeout' };
    const result = await deps.rawGet({ host: currentHost, address: resolved.address, path });
    if (!result.ok) return { ok: false, failure: result.failure };
    if (result.status >= 300 && result.status < 400 && result.headers.location) {
      const next = redirectTarget(result.headers.location, currentHost);
      // A redirect to plain http, to somewhere unusable, or to another page
      // of the same site: the encrypted answer we did get is the answer.
      if (!next || next.host === currentHost) {
        return { ok: true, response: result, finalHost: currentHost };
      }
      // Another host (typically "www."): ask it for the same fixed path. The
      // path a site names in its redirect is never requested, so a site
      // cannot steer this server to a page of its choosing elsewhere.
      currentHost = next.host;
      continue;
    }
    return { ok: true, response: result, finalHost: currentHost };
  }
  return { ok: false, failure: 'bad_redirect' };
}

export interface WebObservation {
  /** How the first encrypted connection to the site went. */
  reach: 'ok' | TlsFailure | 'no_https' | 'unreachable';
  /** Host that answered ("www." may have been added). */
  answeredHost: string;
  certValidToMs: number | null;
  hsts: boolean | null;
  securityTxt: 'present' | 'missing' | 'unknown';
  /** The site answered, but with a bot filter's or a failing server's page. */
  noNormalPage?: { front: boolean; securityTxt: boolean };
}

const hstsOn = (value: string | undefined): boolean => {
  const match = /max-age\s*=\s*"?(\d+)/i.exec(value || '');
  return Boolean(match && Number(match[1]) > 0);
};

/**
 * A page served by a bot filter, or a server in trouble, says nothing about how
 * the site is set up: what is missing from it is not counted as missing.
 */
const notTheSite = (status: number): boolean => [401, 403, 407, 408, 429].includes(status) || status >= 500;

/** RFC 9116: a text file with at least one "Contact:" line. An HTML error page served with 200 does not count. */
export function looksLikeSecurityTxt(response: Extract<RawHttpsResult, { ok: true }>): boolean {
  if (response.status !== 200) return false;
  const type = (response.headers['content-type'] || '').toLowerCase();
  if (type && !type.startsWith('text/plain')) return false;
  return /^contact:\s*\S+/im.test(response.body);
}

/**
 * Looks at the site once. The host as given is tried first; when it has no
 * address or does not take connections, "www." is tried, because many
 * companies run their site only there.
 */
export async function observeWebsite(domain: string, deps: WebDeps): Promise<WebObservation> {
  const candidates = domain.startsWith('www.') ? [domain] : [domain, `www.${domain}`];
  let first: FetchOutcome | null = null;
  let front: FetchOutcome | null = null;
  let answeredHost = domain;
  for (const host of candidates) {
    const outcome = await fetchFollowing(host, '/', deps);
    if (!first) first = outcome;
    // A certificate finding is an answer; only "nothing there" moves on to www.
    const nothingThere =
      !outcome.ok && ['no_address', 'refused', 'timeout', 'network', 'lookup_failed', 'tls_error'].includes(outcome.failure);
    if (!nothingThere) {
      front = outcome;
      answeredHost = host;
      break;
    }
  }
  const outcome = front || first;
  if (!outcome || !outcome.ok) {
    const failure = outcome ? outcome.failure : 'network';
    const reach: WebObservation['reach'] =
      failure === 'cert_expired' || failure === 'cert_name_mismatch' || failure === 'cert_untrusted'
        ? failure
        : failure === 'refused' || failure === 'tls_error'
          ? 'no_https'
          : 'unreachable';
    return { reach, answeredHost, certValidToMs: null, hsts: null, securityTxt: 'unknown' };
  }

  let securityTxt: WebObservation['securityTxt'] = 'unknown';
  const file = await fetchFollowing(answeredHost, '/.well-known/security.txt', deps);
  if (file.ok && !notTheSite(file.response.status)) {
    securityTxt = looksLikeSecurityTxt(file.response) ? 'present' : 'missing';
  }
  const hsts = hstsOn(outcome.response.headers['strict-transport-security']);

  return {
    reach: 'ok',
    answeredHost,
    certValidToMs: outcome.response.certValidToMs,
    hsts: hsts || !notTheSite(outcome.response.status) ? hsts : null,
    securityTxt,
    noNormalPage: { front: notTheSite(outcome.response.status), securityTxt: file.ok && notTheSite(file.response.status) },
  };
}
