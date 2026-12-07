#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { makeJourneyEvidence } from '../lib/journeyEvidence.mjs';

const file = process.argv[2] || 'test-results/journey-evidence.json';
let input = { aborted: true };
if (existsSync(file)) {
  try {
    input = JSON.parse(readFileSync(file, 'utf8')) ?? input;
  } catch {
    // Don't print raw evidence, including malformed input.
  }
}
const evidence = makeJourneyEvidence(input);
console.log('### #124 staging journey');
console.log(`\nWorkflow: \`${evidence.workflowSha || 'unknown'}\`. Pinned app: \`${evidence.pinnedSha}\`. Observed app: \`${evidence.observedSha || 'unknown'}\`.`);
console.log(`\nAutomated checks: **${evidence.automatedChecks}**. Release acceptance: **HOLD** pending independent evidence and cleanup.\n`);
console.log('| Step | Result | Detail |\n|---|---|---|');
for (const step of evidence.steps) console.log(`| ${step.id} ${step.name} | ${step.status} | ${step.detail} |`);
