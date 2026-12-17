/** Guards for the #124 staging journey. Staging only, one pinned SHA, one company mailbox. */

export const PINNED_JOURNEY_SHA = 'a33f3036e4b1314e01a1249c7fca759e775a23b5';

const MAILBOX = /^[^\s@<>]+@guardentra\.com$/i;

export function assertJourneyRun({ target, sha, mailTo } = {}) {
  if (target !== 'staging') {
    throw new Error('The #124 journey runs on staging only.');
  }
  const pinned = String(sha || '').trim().toLowerCase();
  if (pinned !== PINNED_JOURNEY_SHA) {
    throw new Error(`The #124 journey is pinned to ${PINNED_JOURNEY_SHA}.`);
  }
  const to = String(mailTo || '').trim();
  if (!MAILBOX.test(to)) {
    throw new Error('E2E_MAIL_TO must be one @guardentra.com address.');
  }
  return { mailTo: to };
}
