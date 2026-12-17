/**
 * Guards for the #124 staging journey. Staging only, one company mailbox, and the
 * exact commit the workflow runs from: dispatched on deploy/staging, so the commit
 * the job checked out is the commit staging must serve, before and after the run.
 */

export const JOURNEY_REF = 'refs/heads/deploy/staging';

const MAILBOX = /^[^\s@<>]+@guardentra\.com$/i;
const SHA = /^[0-9a-f]{40}$/;

export function assertJourneyRun({ target, sha, workflowSha, ref, mailTo } = {}) {
  if (target !== 'staging') {
    throw new Error('The #124 journey runs on staging only.');
  }
  if (ref !== JOURNEY_REF) {
    throw new Error(`The #124 journey runs only from ${JOURNEY_REF}.`);
  }
  const expected = String(sha || '').trim().toLowerCase();
  if (!SHA.test(expected) || expected !== String(workflowSha || '').trim().toLowerCase()) {
    throw new Error('The #124 journey is pinned to the commit the workflow runs from.');
  }
  const to = String(mailTo || '').trim();
  if (!MAILBOX.test(to)) {
    throw new Error('E2E_MAIL_TO must be one @guardentra.com address.');
  }
  return { expectedSha: expected, mailTo: to };
}
