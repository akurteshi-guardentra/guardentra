#!/usr/bin/env node
/** Print the #124 journey evidence as a Markdown table. Statuses and short details only. */
import { existsSync, readFileSync } from 'node:fs';

const file = process.argv[2] || 'test-results/journey-evidence.json';
if (!existsSync(file)) {
  console.log('### #124 journey\n\nNo evidence file. The suite did not write a result.');
  process.exit(0);
}
const evidence = JSON.parse(readFileSync(file, 'utf8'));
const steps = Array.isArray(evidence.steps) ? evidence.steps : [];
console.log('### #124 journey\n');
console.log(`Pinned \`${evidence.pinnedSha || ''}\`. Observed \`${evidence.observedSha || 'none'}\`.\n`);
console.log('| Step | Result | Detail |\n|---|---|---|');
for (const step of steps) {
  const detail = String(step.detail || '').replace(/\|/g, '/').slice(0, 180);
  console.log(`| ${step.id} ${step.name} | ${step.status} | ${detail} |`);
}
const open = steps.filter((s) => s.status !== 'PASS');
if (!steps.length) console.log('| (none) | FAIL | no steps recorded |');
else if (!open.length) console.log('\nAll recorded steps passed.');
else console.log(`\nOpen: ${open.map((s) => `${s.id} ${s.status}`).join(', ')}.`);
