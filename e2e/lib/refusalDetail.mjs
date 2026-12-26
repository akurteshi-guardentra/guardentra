/**
 * One redacted line about an unexpected answer to the uploads-off check (step 10).
 * The code is printed only when it looks like a server constant. From the message
 * only plain dictionary-like words are kept: any word that holds a digit, a slash,
 * a dot inside it or any other symbol is dropped, so nothing a response might echo
 * (ids, paths, addresses, tokens) is printed.
 */
export function describeRefusal({ tokenCaptured, status, body, ms }) {
  const isObject = Boolean(body) && typeof body === 'object';
  const rawCode = isObject ? body.code : undefined;
  const code =
    typeof rawCode === 'string' && /^[A-Za-z_]{1,40}$/.test(rawCode) ? rawCode : rawCode === undefined ? 'none' : 'other';
  const rawError = isObject && typeof body.error === 'string' ? body.error : '';
  const words = rawError
    .split(/\s+/)
    .map((word) => word.replace(/[.,:;!?]+$/, ''))
    .filter((word) => /^[A-Za-z][a-z]{0,13}$/.test(word))
    .slice(0, 12)
    .join(' ');
  const kind = body === null || body === undefined ? 'not JSON' : 'JSON';
  return `portal token captured=${Boolean(tokenCaptured)} status=${Number(status) || 0} code=${code} message="${words}" body=${kind} ms=${Math.max(0, Math.round(Number(ms) || 0))}`;
}
