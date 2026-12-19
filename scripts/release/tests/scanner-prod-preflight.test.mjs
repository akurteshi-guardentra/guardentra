import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { evaluateProductionScannerManifest, parseAppHostingEnv } from '../scanner-prod-preflight.mjs';


const PROD_FILES = ['apphosting.prod.yaml', 'apphosting.production.yaml'];

// #73 C2: both production manifests carry the scanner block. config_ready is a static
// result only; it is never live proof (that needs the owner-gated A4 rollout + readback).
for (const file of PROD_FILES) {
  test(`${file} is config_ready for the production scanner, not falsely live`, () => {
    const text = fs.readFileSync(file, 'utf8');
    const result = evaluateProductionScannerManifest(text);
    assert.deepEqual(result.errors, []);
    assert.equal(result.ok, true);
    assert.equal(result.state, 'config_ready');
    assert.equal(result.liveProof, false);

    const env = parseAppHostingEnv(text);
    assert.equal(env.get('CLAMAV_HOST').value, '10.128.0.2');
    assert.equal(env.get('CLAMAV_PORT').value, '3310');
    assert.equal(env.get('EVIDENCE_SCANNER_TASK_QUEUE').value, 'evidence-malware-scan');
    assert.equal(env.get('EVIDENCE_SCANNER_TASK_LOCATION').value, 'us-central1');
    assert.equal(
      env.get('EVIDENCE_SCANNER_TASK_SERVICE_ACCOUNT').value,
      'evidence-scan-task@guardentra-prod.iam.gserviceaccount.com',
    );
    assert.equal(env.get('EVIDENCE_SCANNER_TASK_PROJECT').value, 'guardentra-prod');
    const taskUrl =
      'https://guardentra-prod--guardentra-prod.us-central1.hosted.app/api/internal/evidence-scan-task';
    assert.equal(env.get('EVIDENCE_SCANNER_TASK_TARGET_URL').value, taskUrl);
    assert.equal(env.get('EVIDENCE_SCANNER_TASK_AUDIENCE').value, taskUrl);
  });
}

test('apphosting.prod.yaml and apphosting.production.yaml configure the same backend', () => {
  // Header comments differ; everything from runConfig down must be identical.
  const body = (file) => {
    const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const start = text.search(/^runConfig:|^env:/m);
    assert.ok(start >= 0, `${file} has no runConfig/env section`);
    return text.slice(start);
  };
  assert.equal(body('apphosting.prod.yaml'), body('apphosting.production.yaml'));
});

const ready = `
runConfig:
  vpcAccess:
    egress: PRIVATE_RANGES_ONLY
    networkInterfaces:
      - network: default
        subnetwork: default

env:
  - variable: APP_ENV
    value: production
    availability:
      - RUNTIME
  - variable: EVIDENCE_SCANNER_ENABLED
    value: "true"
    availability:
      - RUNTIME
  - variable: EVIDENCE_SCANNER_SECRET
    secret: EVIDENCE_SCANNER_SECRET
    availability:
      - RUNTIME
  - variable: CLAMAV_HOST
    value: "10.20.0.2"
    availability:
      - RUNTIME
  - variable: CLAMAV_PORT
    value: "3310"
    availability:
      - RUNTIME
  - variable: EVIDENCE_SCANNER_DELIVERY
    value: cloud_tasks
    availability:
      - RUNTIME
  - variable: EVIDENCE_SCANNER_TASK_PROJECT
    value: guardentra-prod
    availability:
      - RUNTIME
  - variable: EVIDENCE_SCANNER_TASK_LOCATION
    value: us-central1
    availability:
      - RUNTIME
  - variable: EVIDENCE_SCANNER_TASK_QUEUE
    value: evidence-malware-scan
    availability:
      - RUNTIME
  - variable: EVIDENCE_SCANNER_TASK_TARGET_URL
    value: https://guardentra-prod.example/api/internal/evidence-scan-task
    availability:
      - RUNTIME
  - variable: EVIDENCE_SCANNER_TASK_AUDIENCE
    value: https://guardentra-prod.example/api/internal/evidence-scan-task
    availability:
      - RUNTIME
  - variable: EVIDENCE_SCANNER_TASK_SERVICE_ACCOUNT
    value: evidence-scan-task@guardentra-prod.iam.gserviceaccount.com
    availability:
      - RUNTIME
`;

test('complete production manifest reaches config_ready but never live proof', () => {
  const result = evaluateProductionScannerManifest(ready);
  assert.equal(result.ok, true);
  assert.equal(result.state, 'config_ready');
  assert.equal(result.liveProof, false);
});

test('partial activation fails closed', () => {
  const result = evaluateProductionScannerManifest(`
env:
  - variable: APP_ENV
    value: production
  - variable: CLAMAV_HOST
    value: 10.20.0.2
`);
  assert.equal(result.ok, false);
  assert.equal(result.state, 'invalid_partial');
});

test('literal scanner secret is refused', () => {
  const result = evaluateProductionScannerManifest(
    ready.replace('secret: EVIDENCE_SCANNER_SECRET', 'value: plaintext-secret'),
  );
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /Secret Manager reference/);
});

test('test-only scanner mode is refused in production manifest', () => {
  const result = evaluateProductionScannerManifest(
    ready + `
  - variable: EVIDENCE_SCANNER_MODE
    value: eicar_only
`,
  );
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /must not be set/);
});

test('cross-project task identity is refused', () => {
  const result = evaluateProductionScannerManifest(
    ready.replaceAll('guardentra-prod', 'guardentra-staging'),
  );
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /TASK_PROJECT|service account/);
});

test('private ClamAV address requires VPC config', () => {
  const result = evaluateProductionScannerManifest(
    ready.replace(/runConfig:[\s\S]*?env:/, 'env:'),
  );
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /VPC access/);
});
