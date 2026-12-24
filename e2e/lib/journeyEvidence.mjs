// Fixed labels and reasons are the only text allowed in public job evidence.
export const JOURNEY_STEPS = Object.freeze({
  '16a': 'Pinned staging health before writes',
  '1': 'Controlled staging admin signed in',
  '2': 'Hosted tenant visible',
  '3': 'Synthetic vendor created',
  '4': 'Questionnaire preview and locked scope visible',
  '5': 'One assessment invitation queued',
  '5a': 'Due date changed on the sent assessment with no extra email',
  '6': 'Mail provider acceptance and inbox receipt',
  '7': 'Received-link correlation and isolated vendor entry',
  '8': 'Draft answer still selected after reload',
  '9': 'Uploads off: notice shown and no file picker in the portal',
  '10': 'Uploads off: server refuses evidence validation',
  '11': 'Vendor submission accepted',
  '12': 'Bounded conditional decision recorded',
  '13': 'Final decision packet printed to PDF in browser',
  '14': 'Current-run audit events and durable chain',
  '15': 'Exact recorded decision survives admin re-login',
  '16': 'Pinned staging health after the journey',
});
// Scanner rehearsal (#73): steps 9 and 10 check the opposite state and step 12 records an Approve, so they get their own fixed labels.
export const JOURNEY_UPLOADS_STEPS = Object.freeze({
  '9': 'Uploads on: clean files pass the virus check and the test virus file is blocked in the portal',
  '10': 'Uploads on: reviewer opens only the clean file, and Approve is refused while the blocked file is stored',
  '12': 'Approval recorded with every file clean and one written answer without a file',
});
export function journeyStepName(id, uploads = false) {
  return (uploads === true && JOURNEY_UPLOADS_STEPS[id]) || JOURNEY_STEPS[id];
}
const stepOrder = ['16a', ...Array.from({ length: 16 }, (_, i) => String(i + 1))];
// 5a (#440): the due date change sits between the invitation and the vendor's entry.
stepOrder.splice(stepOrder.indexOf('5') + 1, 0, '5a');
const external = Object.freeze({
  '6': 'Queue accepted; provider and recipient proof must be correlated privately.',
  '7': 'Vendor browser entered separately; received invitation link must be matched privately.',
  '14': 'Match the current synthetic events to the durable audit chain independently.',
});
const hash = (value) => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value) ? value : null;

export function makeJourneyEvidence(input = {}) {
  const valid = Array.isArray(input.steps) ? input.steps : [];
  const uploads = input.uploads === true || input.uploadsRehearsal === true;
  const steps = stepOrder.map((id) => {
    const matches = valid.filter((step) => step?.id === id);
    const supplied = matches[0]?.status;
    const externalStep = Object.hasOwn(external, id);
    const status = matches.length > 1 || supplied === 'FAIL' || (externalStep && supplied === 'PASS')
      ? 'FAIL'
      : supplied === 'PASS' || (externalStep && supplied === 'EXTERNAL') ? supplied
      : 'NOT_RUN';
    return { id, name: journeyStepName(id, uploads), status, detail: status === 'EXTERNAL' ? external[id] : '' };
  });
  const observedSha = hash(input.observedSha);
  const expectedSha = hash(input.expectedSha);
  const localFailure = input.aborted === true || !expectedSha || observedSha !== expectedSha ||
    steps.some((step) => step.status === 'FAIL' || step.status === 'NOT_RUN');
  return {
    issue: 124,
    uploadsRehearsal: uploads,
    workflowSha: hash(input.workflowSha),
    pinnedSha: expectedSha,
    observedSha,
    aborted: input.aborted === true,
    automatedChecks: localFailure ? 'INCOMPLETE_OR_FAILED' : 'COMPLETE',
    releaseGate: 'HOLD',
    steps,
  };
}
