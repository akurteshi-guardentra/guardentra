import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFERRED, REQUIRED, inspectReceipt, inspectStaging, STAGING_ORIGIN } from './no-upload-preflight.mjs';
const sha='a'.repeat(40), revision='synthetic-revision';
const release={environment:'staging',projectId:'guardentra-staging',service:'guardentra',sourceSha:sha,revision};
const run=(patch={}, status=200)=>inspectStaging({sha,revision,request:async (url,options)=>{
  assert.equal(url,STAGING_ORIGIN+'/api/health'); assert.equal(options.method,'GET'); assert.equal(options.redirect,'error');
  return {status,json:async()=>({status:'ok',release:{...release,...patch}})};
}});
test('reads only exact staging health; never authorizes a send',async()=>assert.equal((await run()).authorizesSend,false));
test('does not make a request with a short SHA',async()=>assert.rejects(inspectStaging({sha:'abc',revision,request:()=>assert.fail()}),/exact approved/));
test('does not make a request without a revision',async()=>assert.rejects(inspectStaging({sha,request:()=>assert.fail()}),/revision/));
for (const [label, patch, status, match] of [
  ['wrong environment',{environment:'production'},200,/Unexpected/],
  ['wrong project',{projectId:'guardentra-prod'},200,/Unexpected/],
  ['wrong service',{service:'other'},200,/Unexpected/],
  ['wrong SHA',{sourceSha:'b'.repeat(40)},200,/drifted/],
  ['wrong revision',{revision:'other'},200,/drifted/],
  ['unhealthy',{},503,/200/],
]) test(label,async()=>assert.rejects(run(patch,status),match));
const receipt=()=>({schema:'guardentra.go_live_e2e.v1', repository:'akurteshi-guardentra/guardentra',
  launch_mode:'no_upload', deferred_until_first_paying_client:[...DEFERRED],
  prerequisites:{issue_72_email_live_accepted:true,required_ci_green:true,uploads_off_switch_absent_or_false:true,
    issue_73_scanner_ready_for_promotion:'DEFERRED',issue_74_audit_staging_live_accepted:'DEFERRED'},
  staging:{project_id:'guardentra-staging',source_sha:sha,revision,build_id:'synthetic-build',
    overall_result:'PASS', steps:[...REQUIRED.map(id=>({id,result:'PASS',source:'reviewed receipt'})),
    ...DEFERRED.map(id=>({id,result:'DEFERRED'}))]}});
test('14 staged rows and three deferred rows are separate; report cannot authorize promotion',()=>{
  const result=inspectReceipt(receipt(),sha,revision);
  assert.equal(REQUIRED.length,14);assert.equal(result.complete,true);assert.equal(result.authorizesPromotion,false);
});
test('health-only PASS cannot count as hosted acceptance',()=>{
  const r=receipt();r.staging.steps.filter(x=>REQUIRED.includes(x.id)).forEach(x=>{x.result='BLOCKED'});
  assert.equal(inspectReceipt(r,sha,revision).missing.length,14);
});
test('inbox receipt cannot rely on label or provider acceptance alone',()=>{
  const r=receipt();r.staging.steps.find(x=>x.id==='inbox_receipt').source=' ';
  assert.deepEqual(inspectReceipt(r,sha,revision).missing,['inbox_receipt']);
});
test('old numbered evidence cannot be relabeled as December proof',()=>{
  const r=receipt();r.staging.steps[0].id='1';
  assert.throws(()=>inspectReceipt(r,sha,revision),/unexpected staging row/);
});
test('duplicates cannot displace rows',()=>{
  const r=receipt();r.staging.steps[0].id=r.staging.steps[1].id;
  assert.throws(()=>inspectReceipt(r,sha,revision),/duplicate/);
});
test('stale app identity cannot count',()=>{
  const r=receipt();r.staging.source_sha='b'.repeat(40);
  assert.throws(()=>inspectReceipt(r,sha,revision),/drifted/);
});
test('uploads-off proof is required even if every row says pass',()=>{
  const r=receipt();r.prerequisites.uploads_off_switch_absent_or_false=false;
  assert.equal(inspectReceipt(r,sha,revision).complete,false);
});
test('scanner deferral cannot masquerade as passed',()=>{
  const r=receipt(); r.staging.steps.find(x=>x.id==='clean_evidence_scan').result='PASS';
  assert.throws(()=>inspectReceipt(r,sha,revision),/must not count/);
});
