import { PINNED_JOURNEY_SHA } from './journeyGuard.mjs';

// Fixed labels and reasons are the only text allowed in public job evidence.
export const JOURNEY_STEPS = Object.freeze({
  '16a': 'Pinned staging health before writes',
  '1': 'Controlled staging admin signed in',
  '2': 'Hosted tenant visible',
  '3': 'Synthetic vendor created',
  '4': 'Questionnaire preview and locked scope visible',
  '5': 'One assessment invitation queued',
  '6': 'Mail provider acceptance and inbox receipt',
  '7': 'Received-link correlation and isolated vendor entry',
  '8': 'Draft answer and evidence still visible after reload',
  '9': 'Clean verdict for the uploaded evidence',
  '10': 'Quarantine verdict for the uploaded scanner fixture',
  '11': 'Vendor submission accepted',
  '12': 'Bounded conditional decision recorded',
  '13': 'Final decision packet printed to PDF in browser',
  '14': 'Current-run audit events and durable chain',
  '15': 'Exact recorded decision survives admin re-login',
  '16': 'Pinned staging health after the journey',
});
const stepOrder = ['16a', ...Array.from({ length: 16 }, (_, i) => String(i + 1))];
const external = Object.freeze({
  '6': 'Queue accepted; provider and recipient proof must be correlated privately.',
  '7': 'Vendor browser entered separately; received invitation link must be matched privately.',
  '9': 'Clean displayed; match stored verdict to this upload generation before teardown.',
  '10': 'Quarantine displayed; match stored verdict to this upload generation before teardown.',
  '14': 'Match the current synthetic events to the durable audit chain independently.',
});
const hash = (value) => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value) ? value : null;

export function makeJourneyEvidence(input = {}) {
  const valid = Array.isArray(input.steps) ? input.steps : [];
  const steps = stepOrder.map((id) => {
    const matches = valid.filter((step) => step?.id === id);
    const supplied = matches[0]?.status;
    const externalStep = Object.hasOwn(external, id);
    const status = matches.length > 1 || supplied === 'FAIL' || (externalStep && supplied === 'PASS')
      ? 'FAIL'
      : supplied === 'PASS' || (externalStep && supplied === 'EXTERNAL') ? supplied
      : 'NOT_RUN';
    return { id, name: JOURNEY_STEPS[id], status, detail: status === 'EXTERNAL' ? external[id] : '' };
  });
  const observedSha = hash(input.observedSha);
  const localFailure = input.aborted === true || observedSha !== PINNED_JOURNEY_SHA ||
    steps.some((step) => step.status === 'FAIL' || step.status === 'NOT_RUN');
  return {
    issue: 124,
    workflowSha: hash(input.workflowSha),
    pinnedSha: PINNED_JOURNEY_SHA,
    observedSha,
    aborted: input.aborted === true,
    automatedChecks: localFailure ? 'INCOMPLETE_OR_FAILED' : 'COMPLETE',
    releaseGate: 'HOLD',
    steps,
  };
}
