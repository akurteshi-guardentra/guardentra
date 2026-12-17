import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const STAGING_ORIGIN = 'https://guardentra--guardentra-staging.us-east4.hosted.app';
const SHA = /^[a-f0-9]{40}$/;
const ID = /^[a-z0-9][a-z0-9_-]{0,127}$/i;
export const REQUIRED = Object.freeze([
  'tenant_bootstrap','vendor_create','assessment_create','invitation_queue',
  'provider_acceptance','inbox_receipt','portal_open','answers_persist_reload',
  'uploads_blocked','assessment_submit','decision_residual_risk_remediation',
  'decision_packet_export','relogin_persistence','health_cleanup',
]);
export const DEFERRED = Object.freeze(['clean_evidence_scan','eicar_quarantine','audit_chain_verify']);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export async function inspectStaging({ sha, revision, request = fetch }) {
  assert(SHA.test(sha ?? ''), 'Provide the exact approved staging SHA (40 lowercase hex digits).');
  assert(ID.test(revision ?? ''), 'Provide the approved staging revision.');
  const response = await request(STAGING_ORIGIN + '/api/health', {
    method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { Accept: 'application/json' },
  });
  assert(response.status === 200, 'Staging health did not return 200.');
  const { status, release } = await response.json();
  assert(status === 'ok' && release?.environment === 'staging' &&
    release.projectId === 'guardentra-staging' && release.service === 'guardentra',
    'Unexpected project, environment, service, or health state.');
  assert(release.sourceSha === sha && release.revision === revision, 'Staging app or revision drifted.');
  return { status: 'APP_IDENTITY_MATCH', sha, revision, authorizesSend: false };
}

export function inspectReceipt(receipt, sha, revision) {
  assert(SHA.test(sha ?? '') && ID.test(revision ?? ''), 'Provide the exact staging SHA and revision.');
  const stage = receipt?.staging;
  assert(receipt?.schema === 'guardentra.go_live_e2e.v1' &&
    receipt.repository === 'akurteshi-guardentra/guardentra' &&
    receipt.launch_mode === 'no_upload' && stage?.project_id === 'guardentra-staging',
    'Not the GuardEntra December staging receipt.');
  assert(stage.source_sha === sha && stage.revision === revision &&
    typeof stage.build_id === 'string' && ID.test(stage.build_id), 'Receipt identity is missing or drifted.');
  const deferred = receipt.deferred_until_first_paying_client;
  assert(Array.isArray(deferred) && deferred.length === DEFERRED.length &&
    DEFERRED.every(id => deferred.includes(id)), 'Unexpected launch deferrals.');
  const ids = [...REQUIRED, ...DEFERRED];
  assert(Array.isArray(stage.steps) && stage.steps.length === ids.length, 'Incorrect number of staging rows.');
  const rows = new Map(stage.steps.map(row => [row?.id, row]));
  assert(rows.size === ids.length && ids.every(id => rows.has(id)), 'Missing, duplicate, or unexpected staging row.');
  assert(DEFERRED.every(id => rows.get(id).result === 'DEFERRED'), 'Deferred work must not count as passed.');
  const missing = REQUIRED.filter(id => {
    const row = rows.get(id);
    return row.result !== 'PASS' || typeof row.source !== 'string' || row.source.trim().length === 0;
  });
  const prerequisite = receipt.prerequisites ?? {};
  const prerequisitesVerified = prerequisite.issue_72_email_live_accepted === true &&
    prerequisite.required_ci_green === true &&
    prerequisite.uploads_off_switch_absent_or_false === true &&
    prerequisite.issue_73_scanner_ready_for_promotion === 'DEFERRED' &&
    prerequisite.issue_74_audit_staging_live_accepted === 'DEFERRED';
  const complete = missing.length === 0 && prerequisitesVerified && stage.overall_result === 'PASS';
  return { status: complete ? 'RECEIPT_STRUCTURALLY_COMPLETE' : 'RECEIPT_INCOMPLETE',
    complete, missing, prerequisitesVerified, authorizesSend: false, authorizesPromotion: false };
}

async function main([mode, sha, revision, file]) {
  if (mode === 'health' && !file) return inspectStaging({ sha, revision });
  if (mode === 'receipt' && file) return inspectReceipt(JSON.parse(await readFile(file, 'utf8')), sha, revision);
  throw new Error('Usage: no-upload-preflight.mjs health SHA REVISION | receipt SHA REVISION FILE');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await main(process.argv.slice(2));
    console.log(JSON.stringify(result));
    if (result.complete === false) process.exitCode = 1;
  } catch (error) {
    // Don't print raw network responses, filesystem errors or JSON input.
    console.error(error instanceof SyntaxError ? 'Invalid receipt JSON.' :
      error?.code ? 'Unable to read or verify the requested input.' :
      error?.message?.startsWith('fetch failed') ? 'Unable to read staging health.' : error.message);
    process.exitCode = 1;
  }
}
