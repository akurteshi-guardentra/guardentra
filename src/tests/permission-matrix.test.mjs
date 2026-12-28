/**
 * Permission matrix: every role against the sensitive operations, one row each.
 * Run via: npm run test:firestore-rules (after firestore.rules.test.mjs).
 *
 * Roles: admin and member of org1, admin of another organization (org2),
 * a vendor portal session, a signed-in account with no profile, signed out.
 *
 * Each row states the expected result. A row that flips fails the run, in
 * either direction: a new ALLOW is a permission that was never decided, and a
 * new DENY is a broken workflow. When a rules change adds or protects a field,
 * add its rows here for every role.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteDoc, deleteField, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const env = await initializeTestEnvironment({
  projectId: 'demo-guardentra-firestore-rules',
  firestore: { rules: readFileSync(join(root, 'firestore.rules'), 'utf8'), host: '127.0.0.1', port: 8080 },
});
const rows = [];
async function row(id, expected, label, fn) {
  let out;
  try { await fn(); out = 'ALLOW'; } catch (e) {
    out = /permission|PERMISSION|false for|evaluation error|Null value/i.test(String(e?.message || e)) ? 'DENY' : 'ERR ' + String(e?.message || e).slice(0, 120);
  }
  rows.push({ id, expected, out, label });
}
const Q = [{ id: 'q1', question: 'MFA?', required: true }];
async function seed() {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'users/a1'), { organizationId: 'org1', role: 'admin', email: 'a1@org1.test' });
    await setDoc(doc(d, 'users/m1'), { organizationId: 'org1', role: 'member', email: 'm1@org1.test' });
    await setDoc(doc(d, 'users/x1'), { organizationId: 'org2', role: 'admin', email: 'x1@org2.test' });
    await setDoc(doc(d, 'organizations/org1'), { name: 'Org One', seatCount: 3, seatCap: 3, vendorCount: 1, vendorCap: 25, planId: 'starter' });
    await setDoc(doc(d, 'organizations/org2'), { name: 'Org Two', seatCount: 1, seatCap: 3, vendorCount: 0, vendorCap: 25, planId: 'starter' });
    await setDoc(doc(d, 'vendors/v1'), { organizationId: 'org1', name: 'Vendor', primaryContactEmail: 'real@vendor.test', riskScore: 80, trustScore: 20, criticality: 'High', nextReviewAt: '2027-01-01' });
    const base = { organizationId: 'org1', vendorId: 'v1', vendorName: 'Vendor', frameworkName: 'SOC 2', questions: Q, versionLocked: true, sentAt: '2026-12-01T00:00:00Z', dueAt: '2027-01-01T00:00:00Z' };
    await setDoc(doc(d, 'assessments/sent'), { ...base, status: 'Sent', portalOpen: true, progressPct: 0 });
    await setDoc(doc(d, 'assessments/sub'), { ...base, status: 'Under Review', portalOpen: false, answers: { q1: 'No' }, attestations: { accuracy: true, authority: true, attestedByName: 'Real Vendor' }, submittedSnapshot: { answers: { q1: 'No' } }, completedAt: '2026-12-10T00:00:00Z', progressPct: 100 });
    await setDoc(doc(d, 'assessments/done'), { ...base, status: 'Completed', portalOpen: false, answers: { q1: 'Yes' }, submittedSnapshot: { answers: { q1: 'Yes' } }, completedAt: '2026-12-10T00:00:00Z', decisionOutcome: 'approved', decidedAt: '2026-12-11T00:00:00Z' });
    await setDoc(doc(d, 'assessments/other'), { ...base, organizationId: 'org2', vendorId: 'v2', status: 'Sent', portalOpen: true });
    await setDoc(doc(d, 'assessment_portal_links/sent'), { organizationId: 'org1', key: 'seeded-private-key' });
    await setDoc(doc(d, 'assessment_reviews/done'), { organizationId: 'org1', decisionNotes: 'private' });
    // Partner workspaces: org3 is a partner that org1 accepted; p1 is assigned to org1, p2 is not.
    await setDoc(doc(d, 'organizations/org3'), { name: 'Partner Org', seatCount: 2, seatCap: 3, vendorCount: 0, vendorCap: 25, planId: 'starter' });
    await setDoc(doc(d, 'users/p1'), { organizationId: 'org3', role: 'admin', email: 'p1@org3.test' });
    await setDoc(doc(d, 'users/p2'), { organizationId: 'org3', role: 'member', email: 'p2@org3.test' });
    await setDoc(doc(d, 'partner_links/org3_org1'), { partnerOrgId: 'org3', clientOrgId: 'org1', status: 'active' });
    await setDoc(doc(d, 'org_memberships/p1_org1'), { uid: 'p1', organizationId: 'org1', partnerOrgId: 'org3', role: 'member', status: 'active' });
    await setDoc(doc(d, 'org_invites/inv1'), { organizationId: 'org1', email: 'new@org1.test', role: 'member', status: 'pending' });
    await setDoc(doc(d, 'org_invites/inv2'), { organizationId: 'org1', email: 'old@org1.test', role: 'member', status: 'accepted', acceptedByUid: 'gone' });
  });
}
const as = (uid, claims = {}) => env.authenticatedContext(uid, claims).firestore();
const admin = () => as('a1', { email: 'a1@org1.test', email_verified: true });
const member = () => as('m1', { email: 'm1@org1.test', email_verified: true });
const other = () => as('x1', { email: 'x1@org2.test', email_verified: true });
const portal = (id) => as('portal_' + id, { portalAssessmentId: id });
const nobody = () => as('stranger', { email: 'stranger@x.test', email_verified: true });
const anon = () => env.unauthenticatedContext().firestore();

await seed();
// --- Insider: member vs vendor statement
await row('I1', 'DENY', 'member writes answers + vendor attestation + progress on a sent, not yet submitted assessment', () =>
  updateDoc(doc(member(), 'assessments/sent'), { answers: { q1: 'Yes' }, attestations: { accuracy: true, authority: true, attestedByName: 'Vendor CISO' }, progressPct: 100 }));
await row('I1a', 'DENY', 'ADMIN writes answers + vendor attestation on a sent assessment', () =>
  updateDoc(doc(admin(), 'assessments/sent'), { answers: { q1: 'Yes' }, attestations: { accuracy: true, authority: true, attestedByName: 'Vendor CISO' } }));
await row('I2', 'DENY', 'member reopens a submitted assessment from the browser', () =>
  updateDoc(doc(member(), 'assessments/sub'), { status: 'In Progress', portalOpen: true, correctionReopenedAt: 'now', correctionReopenedBy: 'm1', correctionReason: 'x' }));
await row('I2c', 'DENY', 'ADMIN reopens a submitted assessment from the browser', () =>
  updateDoc(doc(admin(), 'assessments/sub'), { status: 'In Progress', portalOpen: true, correctionReopenedAt: 'now', correctionReopenedBy: 'a1', correctionReason: 'x' }));
await row('I6', 'DENY', 'member sets progress on a submitted assessment', () =>
  updateDoc(doc(member(), 'assessments/sub'), { progressPct: 5 }));
await row('I29', 'DENY', 'member reads the private key of a vendor link', () => getDoc(doc(member(), 'assessment_portal_links/sent')));
await row('I30', 'DENY', 'ADMIN reads the private key of a vendor link', () => getDoc(doc(admin(), 'assessment_portal_links/sent')));
await row('I31', 'DENY', 'ADMIN overwrites the private key of a vendor link', () => setDoc(doc(admin(), 'assessment_portal_links/sent'), { organizationId: 'org1', key: 'known' }));
await row('I3', 'DENY', 'member rewrites answers of submitted assessment directly (the #358 fix)', () =>
  updateDoc(doc(member(), 'assessments/done'), { answers: { q1: 'No' } }));
await row('I5', 'DENY', 'member changes questions on a sent, locked assessment', () =>
  updateDoc(doc(member(), 'assessments/sent'), { questions: [] }));
await row('I7', 'DENY', 'member deletes an approved assessment', () => deleteDoc(doc(member(), 'assessments/done')));
await row('I7b', 'DENY', 'ADMIN deletes an approved assessment', () => deleteDoc(doc(admin(), 'assessments/done')));
await row('I9a', 'DENY', 'member changes the vendor contact email', () => updateDoc(doc(member(), 'vendors/v1'), { primaryContactEmail: 'me@elsewhere.test' }));
await row('I9b', 'DENY', 'admin changes the vendor contact email from a browser', () => updateDoc(doc(admin(), 'vendors/v1'), { primaryContactEmail: 'me@elsewhere.test' }));
await row('I4a', 'DENY', 'member relabels a sent assessment (framework, vendor name)', () => updateDoc(doc(member(), 'assessments/sent'), { frameworkName: 'ISO 27001', vendorName: 'Other' }));
await row('I9c', 'DENY', 'member lowers the residual risk the reviewer recorded on a vendor', () => updateDoc(doc(member(), 'vendors/v1'), { residualRiskLevel: 'Low' }));
await row('I9d', 'DENY', 'member moves the vendor next review date (hides an overdue review)', () => updateDoc(doc(member(), 'vendors/v1'), { nextReviewAt: '2031-01-01' }));
await row('I9e', 'DENY', 'member marks the vendor assessment status Completed', () => updateDoc(doc(member(), 'vendors/v1'), { assessmentStatus: 'Completed', lastAssessmentAt: 'now' }));
await row('I9f', 'DENY', 'admin lowers the recorded residual risk from a browser', () => updateDoc(doc(admin(), 'vendors/v1'), { residualRiskLevel: 'Low' }));
await row('I9g', 'DENY', 'member saves an impact assessment from a browser (recorded server route only)', () => updateDoc(doc(member(), 'vendors/v1'), { impactLevel: 'High', impactNotes: 'Core workflow' }));
await row('I4b', 'DENY', 'member switches off or rewrites the reminders of a sent assessment', () => updateDoc(doc(member(), 'assessments/sent'), { reminderScheduleId: 'none' }));
await row('I4c', 'DENY', 'member marks a reminder as already sent', () => updateDoc(doc(member(), 'assessments/sent'), { lastReminderKind: 'on-due' }));
await row('I4d', 'DENY', 'member stamps the notes that say which status emails were sent', () => updateDoc(doc(member(), 'assessments/sent'), { submittedAt: 'now', submittedNoticeFor: 'x', decisionNoticeFor: 'x' }));
await row('I9h', 'DENY', 'member changes the risk score of a vendor', () => updateDoc(doc(member(), 'vendors/v1'), { riskScore: 1 }));
await row('I9i', 'DENY', 'admin changes the trust score of a vendor from a browser', () => updateDoc(doc(admin(), 'vendors/v1'), { trustScore: 99 }));
await row('I10', 'DENY', 'member archives vendor via status field', () => updateDoc(doc(member(), 'vendors/v1'), { status: 'archived' }));
await row('I11', 'DENY', 'member writes decision fields', () => updateDoc(doc(member(), 'assessments/sub'), { decisionOutcome: 'approved', decidedAt: 'now' }));
await row('I12', 'DENY', 'member writes evidence trust map', () => updateDoc(doc(member(), 'assessments/sub'), { evidenceTrustByStoragePath: { a: { state: 'clean' } } }));
await row('I13', 'ALLOW', 'member reads private reviewer record', () => getDoc(doc(member(), 'assessment_reviews/done')));
await row('I14', 'DENY', 'member writes private reviewer record', () => setDoc(doc(member(), 'assessment_reviews/done'), { organizationId: 'org1', decisionNotes: 'forged' }));
await row('I15', 'DENY', 'member changes own role to admin', () => updateDoc(doc(member(), 'users/m1'), { role: 'admin' }));
await row('I16', 'DENY', 'member edits another member profile', () => updateDoc(doc(member(), 'users/a1'), { displayName: 'x' }));
await row('I17', 'DENY', 'member renames the organization', () => updateDoc(doc(member(), 'organizations/org1'), { name: 'pwn' }));
await row('I18', 'DENY', 'admin raises own seatCap / planId', () => updateDoc(doc(admin(), 'organizations/org1'), { seatCap: 100, planId: 'gov' }));
await row('I19', 'DENY', 'member creates an invite', () => setDoc(doc(member(), 'org_invites/m-inv'), { organizationId: 'org1', email: 'z@z.test', role: 'admin', status: 'pending' }));
await row('I20', 'DENY', 'admin creates an invite while at the seat cap (3/3)', () => setDoc(doc(admin(), 'org_invites/cap-inv'), { organizationId: 'org1', email: 'z@z.test', role: 'member', status: 'pending' }));
await row('I21', 'DENY', 'admin makes an accepted invite pending again (seat reuse)', () => updateDoc(doc(admin(), 'org_invites/inv2'), { status: 'pending' }));
await row('I22', 'DENY', 'admin points a pending invite at another address', () => updateDoc(doc(admin(), 'org_invites/inv1'), { email: 'second@org1.test' }));
await row('I24', 'DENY', 'admin removes a member profile (offboarding)', () => deleteDoc(doc(admin(), 'users/m1')));
await row('I25', 'DENY', 'admin demotes / changes another member role', () => updateDoc(doc(admin(), 'users/m1'), { role: 'member', disabled: true }));
await row('I26', 'DENY', 'member stamps completedAt on a sent assessment (the #358 fix)', () => updateDoc(doc(member(), 'assessments/sent'), { completedAt: 'now' }));
await row('I27', 'DENY', 'member closes the portal on a sent assessment (portalOpen false)', () => updateDoc(doc(member(), 'assessments/sent'), { portalOpen: false }));
await row('I28', 'DENY', 'member removes sentAt / submittedSnapshot', () => updateDoc(doc(member(), 'assessments/sub'), { submittedSnapshot: deleteField() }));
await row('I50', 'DENY', 'member switches answer reuse on for a sent assessment (#370)', () => updateDoc(doc(member(), 'assessments/sent'), { allowAnswerReuse: true }));
await row('I51', 'DENY', 'admin switches answer reuse on for a sent assessment (#370)', () => updateDoc(doc(admin(), 'assessments/sent'), { allowAnswerReuse: true }));

// --- Cross-tenant
await row('X1', 'DENY', 'other-org admin reads org1 assessment', () => getDoc(doc(other(), 'assessments/sub')));
await row('X2', 'DENY', 'other-org admin updates org1 vendor', () => updateDoc(doc(other(), 'vendors/v1'), { riskScore: 1 }));
await row('X3', 'DENY', 'other-org admin reads org1 user profile', () => getDoc(doc(other(), 'users/a1')));
await row('X4', 'DENY', 'other-org admin reads org1 organization', () => getDoc(doc(other(), 'organizations/org1')));
await row('X5', 'DENY', 'other-org admin moves own assessment into org1', () => updateDoc(doc(other(), 'assessments/other'), { organizationId: 'org1' }));
await row('X6', 'DENY', 'other-org admin binds own assessment to org1 vendor', () => updateDoc(doc(other(), 'assessments/other'), { vendorId: 'v1' }));
await row('X7', 'DENY', 'other-org admin deletes org1 invite', () => deleteDoc(doc(other(), 'org_invites/inv1')));
await row('X8', 'DENY', 'other-org admin creates risk in org1', () => setDoc(doc(other(), 'risks/r1'), { organizationId: 'org1', title: 'x' }));

// --- Vendor portal session
await seed();
await row('P1', 'ALLOW', 'portal session reads its own assessment', () => getDoc(doc(portal('sent'), 'assessments/sent')));
await row('P2', 'DENY', 'portal session reads another assessment of the same org', () => getDoc(doc(portal('sent'), 'assessments/sub')));
await row('P3', 'DENY', 'portal session reads the vendor record', () => getDoc(doc(portal('sent'), 'vendors/v1')));
await row('P4', 'ALLOW', 'portal session autosaves answers', () => updateDoc(doc(portal('sent'), 'assessments/sent'), { answers: { q1: 'Yes' }, status: 'In Progress' }));
await row('P5', 'DENY', 'portal session marks itself Under Review / Completed', () => updateDoc(doc(portal('sent'), 'assessments/sent'), { status: 'Completed' }));
await row('P6', 'DENY', 'portal session changes questions / org / due date', () => updateDoc(doc(portal('sent'), 'assessments/sent'), { questions: [], dueAt: '2099' }));
await row('P7', 'DENY', 'portal session writes after submit (closed)', () => updateDoc(doc(portal('sub'), 'assessments/sub'), { answers: { q1: 'Yes' } }));
await row('P8', 'ALLOW', 'portal session reads receipt after submit', () => getDoc(doc(portal('sub'), 'assessments/sub')));
await row('P9', 'DENY', 'portal session creates an org / user profile for itself', () => setDoc(doc(portal('sent'), 'users/portal_sent'), { organizationId: 'org1', role: 'admin' }));
await row('P10', 'DENY', 'portal session writes evidence trust / decision', () => updateDoc(doc(portal('sent'), 'assessments/sent'), { evidenceTrustByStoragePath: {}, decisionOutcome: 'approved' }));
await row('P10b', 'DENY', 'portal session switches off its own reminders', () => updateDoc(doc(portal('sent'), 'assessments/sent'), { reminderScheduleId: 'none' }));
await row('P11', 'DENY', 'portal session reads private reviewer record', () => getDoc(doc(portal('done'), 'assessment_reviews/done')));
await row('P13', 'DENY', 'portal session reads the private key of its own link', () => getDoc(doc(portal('sent'), 'assessment_portal_links/sent')));
await row('X9', 'DENY', 'other-org admin reads the private key of an org1 vendor link', () => getDoc(doc(other(), 'assessment_portal_links/sent')));
await row('P12', 'DENY', 'portal session deletes its assessment', () => deleteDoc(doc(portal('sent'), 'assessments/sent')));

// --- Partner workspaces (rules switch system/partner_access; absent everywhere today)
const partner = () => as('p1', { email: 'p1@org3.test', email_verified: true });
const colleague = () => as('p2', { email: 'p2@org3.test', email_verified: true });
const partnerSwitch = (on) => env.withSecurityRulesDisabled((ctx) => (on
  ? setDoc(doc(ctx.firestore(), 'system/partner_access'), { enabled: true })
  : deleteDoc(doc(ctx.firestore(), 'system/partner_access'))));
await row('W1', 'DENY', 'switch absent: assigned partner staff reads a client vendor', () => getDoc(doc(partner(), 'vendors/v1')));
await row('W2', 'DENY', 'switch absent: assigned partner staff reads a client assessment', () => getDoc(doc(partner(), 'assessments/sub')));
await row('W3', 'DENY', 'assigned partner staff turns the partner switch on', () => setDoc(doc(partner(), 'system/partner_access'), { enabled: true }));
await partnerSwitch(true);
await row('W4', 'ALLOW', 'switch on: assigned partner staff reads a client vendor', () => getDoc(doc(partner(), 'vendors/v1')));
await row('W5', 'ALLOW', 'switch on: assigned partner staff reads a client assessment', () => getDoc(doc(partner(), 'assessments/sub')));
await row('W6', 'ALLOW', 'switch on: assigned partner staff reads the reviewer record of a client assessment', () => getDoc(doc(partner(), 'assessment_reviews/done')));
await row('W7', 'DENY', 'switch on: partner colleague who is NOT assigned reads a client vendor', () => getDoc(doc(colleague(), 'vendors/v1')));
await row('W8', 'DENY', 'switch on: assigned partner staff reads the client organization record (plan, billing)', () => getDoc(doc(partner(), 'organizations/org1')));
await row('W9', 'DENY', 'switch on: assigned partner staff reads a client team member', () => getDoc(doc(partner(), 'users/m1')));
await row('W10', 'DENY', 'switch on: assigned partner staff reads a client team invite', () => getDoc(doc(partner(), 'org_invites/inv1')));
await row('W11', 'DENY', 'switch on: assigned partner staff reads the private key of a client vendor link', () => getDoc(doc(partner(), 'assessment_portal_links/sent')));
await row('W12', 'DENY', 'switch on: assigned partner staff rewrites submitted vendor answers', () => updateDoc(doc(partner(), 'assessments/done'), { answers: { q1: 'No' } }));
await row('W13', 'DENY', 'switch on: assigned partner staff deletes a client vendor', () => deleteDoc(doc(partner(), 'vendors/v1')));
await row('W14', 'DENY', 'switch on: assigned partner staff reads another organization (org2) assessment', () => getDoc(doc(partner(), 'assessments/other')));
await row('W15', 'DENY', 'partner admin writes a partner link from the browser', () => setDoc(doc(partner(), 'partner_links/org3_org2'), { partnerOrgId: 'org3', clientOrgId: 'org2', status: 'active' }));
await row('W16', 'DENY', 'partner admin assigns a colleague from the browser', () => setDoc(doc(partner(), 'org_memberships/p2_org1'), { uid: 'p2', organizationId: 'org1', partnerOrgId: 'org3', role: 'member', status: 'active' }));
await row('W17', 'DENY', 'client ADMIN writes a membership from the browser', () => setDoc(doc(admin(), 'org_memberships/p2_org1'), { uid: 'p2', organizationId: 'org1', partnerOrgId: 'org3', role: 'member', status: 'active' }));
await row('W18', 'DENY', 'other-org admin reads the org1 partner link', () => getDoc(doc(other(), 'partner_links/org3_org1')));
await row('W20', 'ALLOW', 'switch on: assigned partner staff edits a client vendor (works like a member)', () => updateDoc(doc(partner(), 'vendors/v1'), { name: 'Vendor' }));
await row('W25', 'DENY', 'switch on: assigned partner staff changes the owner name on a client vendor (#409 point 19)', () => updateDoc(doc(partner(), 'vendors/v1'), { ownerName: 'Someone Else' }));
await row('W20d', 'DENY', 'switch on: assigned partner staff changes the scores of a client vendor', () => updateDoc(doc(partner(), 'vendors/v1'), { riskScore: 1, trustScore: 99 }));
await row('W20e', 'DENY', 'switch on: assigned partner staff changes the due date of a decision', () => updateDoc(doc(partner(), 'assessments/sent'), { remediationDueAt: '2027-06-01' }));
await row('W20f', 'DENY', 'switch on: assigned partner staff marks a client assessment as archived', () => updateDoc(doc(partner(), 'assessments/sent'), { archivedAt: '2027-01-01', archiveReason: 'x' }));
await row('W20b', 'DENY', 'switch on: assigned partner staff lowers the recorded residual risk of a client vendor', () => updateDoc(doc(partner(), 'vendors/v1'), { residualRiskLevel: 'Low' }));
await row('W20c', 'DENY', 'switch on: assigned partner staff switches off the reminders of a client assessment', () => updateDoc(doc(partner(), 'assessments/sent'), { reminderScheduleId: 'none' }));
await row('W21', 'DENY', 'switch on: assigned partner staff (an admin at home) changes the client organization record', () => updateDoc(doc(partner(), 'organizations/org1'), { name: 'Renamed' }));
await row('W22', 'DENY', 'switch on: assigned partner staff (an admin at home) invites a person into the client team', () => setDoc(doc(partner(), 'org_invites/byPartner'), { organizationId: 'org1', email: 'friend@org3.test', role: 'admin', status: 'pending' }));
await row('W23', 'DENY', 'switch on: assigned partner staff (an admin at home) deletes a client assessment', () => deleteDoc(doc(partner(), 'assessments/sent')));
await row('W24', 'DENY', 'switch on: assigned partner staff (an admin at home) removes a client team invite', () => deleteDoc(doc(partner(), 'org_invites/inv1')));
await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), 'partner_links/org3_org1'), { status: 'removed' }));
await row('W19', 'DENY', 'switch on, client removed the partner: staff with a leftover membership reads a client vendor', () => getDoc(doc(partner(), 'vendors/v1')));
// Leave the seed as it was for any later row.
await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), 'partner_links/org3_org1'), { status: 'active' }));
await partnerSwitch(false);

// --- Outsiders
await row('O1', 'DENY', 'signed-out reads assessment', () => getDoc(doc(anon(), 'assessments/sent')));
await row('O2', 'DENY', 'signed-in stranger (no profile) reads assessment', () => getDoc(doc(nobody(), 'assessments/sent')));
await row('O3', 'DENY', 'stranger self-creates a profile inside org1 as admin', () => setDoc(doc(nobody(), 'users/stranger'), { organizationId: 'org1', role: 'admin' }));
await row('O5', 'DENY', 'UNVERIFIED account using an invitee email joins the org', () =>
  setDoc(doc(as('squat', { email: 'new@org1.test', email_verified: false }), 'users/squat'), { organizationId: 'org1', role: 'member', inviteId: 'inv1', seatCountApplied: false }));
await row('O7', 'DENY', 'stranger writes mail queue / audit journal / system switch', async () => {
  await setDoc(doc(nobody(), 'mail/x'), { to: 'a@b.c' });
});
await row('O8', 'DENY', 'member turns the uploads switch on', () => setDoc(doc(member(), 'system/uploads'), { enabled: true }));

let failed = 0;
for (const r of rows) {
  const ok = r.out === r.expected;
  if (!ok) failed += 1;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${r.id} expected ${r.expected}, got ${r.out}: ${r.label}`);
}
console.log(`\nPermission matrix: ${rows.length - failed} passed, ${failed} failed`);
await env.cleanup();
process.exit(failed ? 1 : 0);
