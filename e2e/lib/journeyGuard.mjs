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

/**
 * Optional pause between the vendor's submit and the reviewer's decision, in whole
 * minutes (0 to 10). A submission that stays undecided for more than one worker cycle
 * is what makes the "Answers are in" email go out; without a pause the journey decides
 * first. Blank means no pause.
 */
export function journeyHoldMinutes(raw) {
  const text = String(raw ?? '').trim();
  if (text === '') return 0;
  if (!/^\d{1,2}$/.test(text) || Number(text) > 10) {
    throw new Error('hold_minutes must be a whole number from 0 to 10.');
  }
  return Number(text);
}

/**
 * What the remediation run does (workflow input remediation_round, #481):
 * blank = one full round; "leave" = submit and send back, then stop, so a returned
 * assessment waits on staging for a later release; "<assessment id>:<run>-<attempt>"
 * (as "leave" printed it) = finish that one. Synthetic records only.
 */
export function remediationRoundMode(raw) {
  const text = String(raw ?? '').trim();
  if (text === '') return { mode: 'full' };
  if (text === 'leave') return { mode: 'leave' };
  const match = /^([A-Za-z0-9_-]{6,128}):(\d+-\d+)$/.exec(text);
  if (!match) throw new Error('remediation_round must be blank, "leave" or "<assessment id>:<run>-<attempt>".');
  return { mode: 'finish', assessmentId: match[1], stamp: match[2] };
}

/**
 * Scanner rehearsal switch (workflow input uploads_rehearsal). Only for a run while the
 * staging uploads switch and the staging scanner are on (#73): the journey then uploads
 * synthetic files and checks the reviewer side, where it normally checks that uploads
 * are off. Blank or "false" means the normal journey.
 */
export function journeyUploadsRehearsal(raw) {
  const text = String(raw ?? '').trim().toLowerCase();
  if (text === '' || text === 'false') return false;
  if (text === 'true') return true;
  throw new Error('uploads_rehearsal must be true or false.');
}
