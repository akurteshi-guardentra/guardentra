/**
 * The real websites of the outside-checks proof (#472) and what each must give.
 * The badssl.com hosts are run for exactly this: testing how a program handles
 * certificates. No Playwright import here, so the unit test runs without it.
 */
export const REAL_SITES = [
  { website: 'www.wikipedia.org', expected: { https: 'valid', cert_expiry: 'plenty', hsts: 'present' } },
  { website: 'expired.badssl.com', expected: { https: 'cert_expired', cert_expiry: 'expired' } },
  { website: 'wrong.host.badssl.com', expected: { https: 'cert_name_mismatch' } },
  // Self-signed; reported as expired once that certificate runs out.
  { website: 'self-signed.badssl.com', expected: { https: ['cert_untrusted', 'cert_expired'] } },
];
/** Our own site is left to the daily job: nobody presses "Check now". SPF and DMARC are published for it. */
export const DAILY_SITE = {
  website: 'guardentra.com',
  expected: { https: 'valid', spf: 'present', dmarc: 'enforced', breach: 'none' },
};

/** What differs, as "check: code instead of code". Empty when all is as expected. */
export function differences(checks, expected) {
  const codes = new Map((Array.isArray(checks) ? checks : []).map((c) => [c.id, c.code]));
  return Object.entries(expected)
    .filter(([id, code]) => ![code].flat().includes(codes.get(id)))
    .map(([id, code]) => `${id}: ${codes.get(id) ?? 'nothing'} instead of ${[code].flat().join(' or ')}`);
}
