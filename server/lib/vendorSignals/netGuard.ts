/**
 * Where the outside checks may connect (#472).
 *
 * The host name is typed by a customer, and a name can point anywhere: at this
 * server, at the cloud's metadata service, at a machine in the private
 * network. So a name is resolved here, once, and the checks then connect to
 * the address that was vetted, not to the name. A second lookup by the HTTP
 * client could return a different address.
 *
 * IPv4 only: every public website answers on it, and it keeps the list of
 * refused ranges short enough to read.
 */
import { Resolver } from 'node:dns/promises';

/** [first address, prefix length] of every range that is not the public internet. */
const REFUSED_V4: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT, also used inside clouds
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, metadata services
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
];

function v4ToInt(address: string): number | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    // Plain decimal only: "010" or "0x7f" are other spellings of other addresses.
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

/** True only for a dotted IPv4 address on the public internet. */
export function isPublicIPv4(address: string): boolean {
  const value = v4ToInt(address);
  if (value === null) return false;
  for (const [base, prefix] of REFUSED_V4) {
    const baseValue = v4ToInt(base) as number;
    const size = 2 ** (32 - prefix);
    if (value >= baseValue && value < baseValue + size) return false;
  }
  return true;
}

export type ResolveOutcome =
  | { ok: true; address: string }
  /** The name does not exist or has no address. */
  | { ok: false; reason: 'no_address' }
  /** The name points somewhere the checks must never connect to. */
  | { ok: false; reason: 'not_public' }
  /** The lookup itself failed (timeout, server failure). */
  | { ok: false; reason: 'lookup_failed' };

export type Resolve4 = (host: string) => Promise<string[]>;

export const DNS_TIMEOUT_MS = 4000;

export function makeResolver(): Resolver {
  return new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 1 });
}

const NO_RECORD = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN', 'ENONAME']);

export function isNoRecordError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && NO_RECORD.has(code);
}

/**
 * The address to connect to for `host`. Every address the name returns must be
 * public: a name that answers with one public and one private address is
 * refused as a whole.
 */
export async function resolvePublicAddress(host: string, resolve4: Resolve4): Promise<ResolveOutcome> {
  let addresses: string[];
  try {
    addresses = await resolve4(host);
  } catch (err) {
    return { ok: false, reason: isNoRecordError(err) ? 'no_address' : 'lookup_failed' };
  }
  if (!Array.isArray(addresses) || addresses.length === 0) return { ok: false, reason: 'no_address' };
  if (!addresses.every((a) => typeof a === 'string' && isPublicIPv4(a))) return { ok: false, reason: 'not_public' };
  return { ok: true, address: addresses[0] };
}
