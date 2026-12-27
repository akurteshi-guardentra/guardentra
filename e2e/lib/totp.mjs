/**
 * Time-based one-time codes (RFC 6238: SHA-1, 6 digits, 30 seconds), as an
 * authenticator app makes them. Used by the two-step sign-in check on staging.
 */
import { createHmac } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const PERIOD_MS = 30_000;

export function decodeBase32(text) {
  const clean = String(text).replace(/\s/g, '').replace(/=+$/, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    // Never put the key in the message: CI logs of this repository are public.
    if (index < 0) throw new Error('The setup key is not base32.');
    value = ((value << 5) | index) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

export function totpCode(key, now = Date.now()) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / PERIOD_MS)));
  const digest = createHmac('sha1', decodeBase32(key)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0xf;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** Milliseconds until the next code starts, plus a second of margin. */
export function msToNextCode(now = Date.now()) {
  return PERIOD_MS - (now % PERIOD_MS) + 1_000;
}
