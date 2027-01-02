/**
 * Firestore rules unit tests for the soft field guards added in KNOWN_ISSUES #11.
 * Run via: npm run test:firestore-rules
 *
 * The point of these tests is the backward-compatibility half, not the rejection half.
 * #11 stayed open for a long time because a strict hasOnly() allowlist risked breaking
 * updates to documents already in a deployed database carrying fields this repo had
 * never seen. The guards are therefore deliberately soft, and the cases below pin that
 * down: a document with unknown extra fields must still be accepted, and a missing field
 * must still be accepted. Only a *known* field with an obviously wrong type is rejected.
 *
 * Field lists were read off the real documents in guardentra-7f582 rather than guessed.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { FieldPath, collection, deleteDoc, deleteField, doc, getDoc, getDocs, query, runTransaction, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '../..');
const PROJECT_ID = 'demo-guardentra-firestore-rules';
const ORG = 'org1';

let passed = 0;
let failed = 0;

async function check(label, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${label}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${label}`);
    console.error(`        ${err?.message || err}`);
  }
}

async function main() {
  const testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync(join(root, 'firestore.rules'), 'utf8'),
      host: '127.0.0.1',
      port: 8080,
    },
  });
  console.log('Rules loaded (syntax OK).\n');

  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users/member-1'), { organizationId: ORG, role: 'admin' });
    await setDoc(doc(ctx.firestore(), 'users/member-2'), { organizationId: ORG, role: 'member' });
    await setDoc(doc(ctx.firestore(), 'organizations/' + ORG), {
      name: 'Acme Cybersec', industry: 'SaaS', seatCount: 2, vendorCount: 5,
    });
  });

  const db = testEnv.authenticatedContext('member-1', { email: 'm@example.com' }).firestore();
  const memberDb = testEnv.authenticatedContext('member-2', { email: 'm2@example.com' }).firestore();
  const write = (col, id, data) => setDoc(doc(db, `${col}/${id}`), { organizationId: ORG, ...data });

  console.log('Server-only workspace settings (#437):');

  await check('an administrator cannot write the AI file reading choice from a browser', () =>
    assertFails(setDoc(doc(db, `organizations/${ORG}/serverSettings/aiReview`), { aiFileReading: true })),
  );
  await check('a member cannot write it either', () =>
    assertFails(setDoc(doc(memberDb, `organizations/${ORG}/serverSettings/aiReview`), { aiFileReading: true })),
  );
  await check('nobody reads it from a browser', () =>
    assertFails(getDoc(doc(db, `organizations/${ORG}/serverSettings/aiReview`))),
  );
  await check('the weekly summary choice and marker (#436 B9) cannot be written from a browser', () =>
    Promise.all([
      assertFails(setDoc(doc(db, `organizations/${ORG}/serverSettings/notifications`), { weeklySummaryEmail: false })),
      assertFails(setDoc(doc(memberDb, `organizations/${ORG}/serverSettings/notifications`), { weeklySummaryFor: '2026-12-28' })),
    ]),
  );
  await check('nor read', () =>
    assertFails(getDoc(doc(db, `organizations/${ORG}/serverSettings/notifications`))),
  );

  console.log('Accepts real document shapes:');

  await check('risk with the real field shape', () =>
    assertSucceeds(write('risks', 'r1', {
      title: 'Unpatched host', category: 'Operational', severity: 'High',
      status: 'Open', owner: 'Security', mitigation: 'Patch', impact: 4, likelihood: 3,
      createdAt: '2026-01-01T00:00:00Z',
    })),
  );

  await check('compliance with the real field shape', () =>
    assertSucceeds(write('compliance', 'c1', {
      name: 'ISO 27001', status: 'Active', description: 'x', nextAudit: '2027-01-01', progress: 42,
    })),
  );

  await check('identity with the real field shape', () =>
    assertSucceeds(write('identities', 'i1', {
      name: 'Jane', email: 'jane@example.com', accessLevel: 'Admin',
      dataSensitivity: 'High', device: 'MacBook', riskScore: 70, deviceHealth: 90,
    })),
  );

  console.log('\nStays backward compatible — the reason #11 stayed open:');

  await check('unknown extra fields are still accepted', () =>
    assertSucceeds(write('risks', 'r2', {
      title: 'Has extras', impact: 1,
      someFutureField: 'added by a later version', anotherOne: { nested: true },
    })),
  );

  await check('a document with almost no fields is still accepted', () =>
    assertSucceeds(write('incidents', 'i2', { title: 'Sparse' })),
  );

  await check('an empty document (org only) is still accepted', () =>
    assertSucceeds(write('policies', 'p2', {})),
  );

  console.log('\nRejects a known field with an obviously wrong type:');

  await check('risk.impact as a string is rejected', () =>
    assertFails(write('risks', 'r3', { title: 'Bad', impact: 'four' })),
  );

  await check('compliance.progress as a string is rejected', () =>
    assertFails(write('compliance', 'c3', { name: 'X', progress: 'lots' })),
  );

  await check('connector.health as a string is rejected', () =>
    assertFails(write('connectors', 'k3', { name: 'X', health: 'good' })),
  );

  await check('identity.riskScore as a string is rejected', () =>
    assertFails(write('identities', 'i3', { name: 'X', riskScore: 'high' })),
  );

  await check('policy.title as a number is rejected', () =>
    assertFails(write('policies', 'p3', { title: 12345 })),
  );

  console.log('\nOrganization settings are admin-only (task #27 finding):');

  // #436 B4: name and industry are saved by the recorded server route.
  await check('admin CANNOT update org name/industry from a browser', () =>
    assertFails(updateDoc(doc(db, 'organizations', ORG), { name: 'Renamed Co', industry: 'FinTech' })),
  );

  await check('non-admin member CANNOT update org name — the gap this fix closes', () =>
    assertFails(updateDoc(doc(memberDb, 'organizations', ORG), { name: 'Hijacked Co' })),
  );

  await check('non-admin member CANNOT mutate vendorCount — hosted vendor create is server-authoritative', () =>
    assertFails(updateDoc(doc(memberDb, 'organizations', ORG), { vendorCount: 6 })),
  );

  await check('org admin CANNOT mutate vendorCount — the meter is server-authoritative (#160)', () =>
    assertFails(updateDoc(doc(db, 'organizations', ORG), { vendorCount: 0 })),
  );

  await check('org admin CANNOT smuggle vendorCount into a settings update', () =>
    assertFails(updateDoc(doc(db, 'organizations', ORG), { name: 'Renamed Co', vendorCount: 0 })),
  );

  await check('non-admin member CANNOT zero seatCount', () =>
    assertFails(updateDoc(doc(memberDb, 'organizations', ORG), { seatCount: 0 })),
  );

  await check('non-admin member CANNOT jump seatCount by more than one', () =>
    assertFails(updateDoc(doc(memberDb, 'organizations', ORG), { seatCount: 4 })),
  );

  await check('org admin CANNOT zero seatCount', () =>
    assertFails(updateDoc(doc(db, 'organizations', ORG), { seatCount: 0 })),
  );

  await check('non-admin member CANNOT increment seatCount without the invite marker', () =>
    assertFails(updateDoc(doc(memberDb, 'organizations', ORG), { seatCount: 3 })),
  );

  await check('org admin CANNOT increment seatCount without the invite marker', () =>
    assertFails(updateDoc(doc(db, 'organizations', ORG), { seatCount: 3 })),
  );

  await check('non-admin member CANNOT smuggle name in alongside an allowed counter', () =>
    assertFails(updateDoc(doc(memberDb, 'organizations', ORG), { vendorCount: 7, name: 'Sneaky Co' })),
  );

  // Regression guard for a production bug this review uncovered. KI#13 originally put
  // the seatCount increment inside bootstrapUserProfile's batch, alongside the joining
  // member's own profile write. Rules get no read-your-writes consistency within a
  // batch, so isOrgMember(orgId) evaluated against a users/{uid} doc that did not exist
  // yet and the WHOLE batch was rejected — invited users could not join at all. The two
  // cases below pin the corrected two-step order.
  await check(
    'a batch bundling profile-create + org update is REJECTED (no read-your-writes in rules)',
    async () => {
      const joinerDb = testEnv.authenticatedContext('new-joiner', { email: 'new@example.com' }).firestore();
      const batch = writeBatch(joinerDb);
      batch.set(doc(joinerDb, 'users/new-joiner'), { organizationId: ORG, role: 'member' });
      batch.update(doc(joinerDb, 'organizations', ORG), { seatCount: 4 });
      await assertFails(batch.commit());
    },
  );

  await check(
    "orgBootstrap.ts's corrected order: profile commit succeeds, and a lone seat increment is denied",
    async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'org_invites/inv-j2'), {
          email: 'j2@example.com',
          status: 'pending',
          organizationId: ORG,
          role: 'member',
        });
      });
      const joinerDb = testEnv.authenticatedContext('joiner-2', { email: 'j2@example.com', email_verified: true }).firestore();
      // Step 1 — the batch: profile plus the invitation marked accepted, as the app does.
      const batch = writeBatch(joinerDb);
      batch.update(doc(joinerDb, 'org_invites/inv-j2'), { status: 'accepted', acceptedByUid: 'joiner-2', acceptedAt: 'now' });
      batch.set(doc(joinerDb, 'users/joiner-2'), {
        organizationId: ORG,
        role: 'member',
        inviteId: 'inv-j2',
        seatCountApplied: false,
      });
      await assertSucceeds(batch.commit());
      // Step 2 — the meter moves only together with the marker. A counter-only
      // update no longer passes.
      await assertFails(updateDoc(doc(joinerDb, 'organizations', ORG), { seatCount: 3 }));
    },
  );

  await check('an existing profile CANNOT grow a false seat marker', () =>
    assertFails(updateDoc(doc(memberDb, 'users/member-2'), { seatCountApplied: false })),
  );

  await check('seat marker CANNOT flip to true without the org increment', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users/joiner-nomark'), {
        organizationId: ORG,
        role: 'member',
        inviteId: 'inv-nomark',
        seatCountApplied: false,
      });
    });
    const nomarkDb = testEnv.authenticatedContext('joiner-nomark', {
      email: 'nomark@example.com',
      email_verified: true,
    }).firestore();
    await assertFails(updateDoc(doc(nomarkDb, 'users/joiner-nomark'), { seatCountApplied: true }));
  });

  await check('seat claim transaction raises seatCount by one and sets the marker', async () => {
    let current = 0;
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const org = await getDoc(doc(ctx.firestore(), 'organizations', ORG));
      current = org.data().seatCount;
      await setDoc(doc(ctx.firestore(), 'users/joiner-claim'), {
        organizationId: ORG,
        role: 'member',
        inviteId: 'inv-claim',
        seatCountApplied: false,
      });
    });
    const claimDb = testEnv.authenticatedContext('joiner-claim', {
      email: 'claim@example.com',
      email_verified: true,
    }).firestore();
    await assertSucceeds(runTransaction(claimDb, async (tx) => {
      const userSnap = await tx.get(doc(claimDb, 'users/joiner-claim'));
      const orgSnap = await tx.get(doc(claimDb, 'organizations', ORG));
      if (userSnap.get('seatCountApplied') !== false) return;
      tx.update(doc(claimDb, 'organizations', ORG), { seatCount: orgSnap.get('seatCount') + 1 });
      tx.update(doc(claimDb, 'users/joiner-claim'), { seatCountApplied: true });
    }));
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const org = await getDoc(doc(ctx.firestore(), 'organizations', ORG));
      const user = await getDoc(doc(ctx.firestore(), 'users/joiner-claim'));
      if (org.data().seatCount !== current + 1) {
        throw new Error(`seatCount ${org.data().seatCount} !== ${current + 1}`);
      }
      if (user.data().seatCountApplied !== true) {
        throw new Error('seatCountApplied was not set');
      }
    });
  });

  await check('a claimed seat marker CANNOT be cleared', async () => {
    const claimDb = testEnv.authenticatedContext('joiner-claim', {
      email: 'claim@example.com',
      email_verified: true,
    }).firestore();
    await assertFails(updateDoc(doc(claimDb, 'users/joiner-claim'), { seatCountApplied: false }));
  });

  await check('unclaimed invite CAN read the org and CANNOT use tenant data', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users/joiner-locked'), {
        organizationId: ORG,
        role: 'admin',
        inviteId: 'inv-locked',
        seatCountApplied: false,
      });
      await setDoc(doc(ctx.firestore(), 'risks/locked-risk'), {
        organizationId: ORG,
        title: 'Visible only to settled members',
      });
    });
    const lockedDb = testEnv.authenticatedContext('joiner-locked', {
      email: 'locked@example.com',
      email_verified: true,
    }).firestore();
    await assertSucceeds(getDoc(doc(lockedDb, 'organizations', ORG)));
    await assertFails(getDoc(doc(lockedDb, 'risks/locked-risk')));
    await assertFails(setDoc(doc(lockedDb, 'risks/locked-new'), {
      organizationId: ORG,
      title: 'Should not land',
    }));
    await assertFails(setDoc(doc(lockedDb, 'org_invites/inv-from-locked'), {
      email: 'other@example.com',
      status: 'pending',
      organizationId: ORG,
      role: 'member',
    }));
    await assertFails(updateDoc(doc(lockedDb, 'organizations', ORG), { name: 'Renamed' }));
  });

  await check('historical profile without the seat marker CAN still read tenant data', () =>
    assertSucceeds(getDoc(doc(db, 'risks/locked-risk'))),
  );

  console.log('\nUser profile role/orgId immutability (KI#6 audit):');

  await check('admin CAN update onboarded without touching role/orgId', () =>
    assertSucceeds(updateDoc(doc(db, 'users/member-1'), { onboarded: true })),
  );

  await check('admin CANNOT hop into another org by updating organizationId', () =>
    assertFails(updateDoc(doc(db, 'users/member-1'), { organizationId: 'victim-org' })),
  );

  await check('member CANNOT self-elevate role to admin', () =>
    assertFails(updateDoc(doc(memberDb, 'users/member-2'), { role: 'admin' })),
  );

  await check('admin CANNOT demote their own role via client update either', () =>
    assertFails(updateDoc(doc(db, 'users/member-1'), { role: 'member' })),
  );

  console.log('\nOrg scoping still holds:');

  await check('cannot write a document into another org', () =>
    assertFails(setDoc(doc(db, 'risks/r4'), { organizationId: 'someone-else', title: 'X' })),
  );

  console.log('\nP0 durable material-transition authority (#163):');

  await check('org member CANNOT directly create a hosted vendor', () =>
    assertFails(
      setDoc(doc(db, 'vendors/direct-client-vendor'), {
        organizationId: ORG,
        name: 'Direct Client Vendor',
        category: 'SaaS',
        criticality: 'Medium',
      }),
    ),
  );

  // #226: soft-archive is server-only; client delete and archive-field forgery stay denied.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'vendors/archive-rules-v1'), {
      organizationId: ORG,
      name: 'Archive Rules Vendor',
      category: 'SaaS',
      criticality: 'Medium',
      status: 'Active',
      trustScore: 50,
    });
  });

  await check('org admin CANNOT hard-delete a vendor via the client (#226)', () =>
    assertFails(deleteDoc(doc(db, 'vendors/archive-rules-v1'))),
  );

  await check('org member CANNOT hard-delete a vendor via the client (#226)', () =>
    assertFails(deleteDoc(doc(memberDb, 'vendors/archive-rules-v1'))),
  );

  await check('org admin CANNOT forge vendor status Archived via the client (#226)', () =>
    assertFails(
      updateDoc(doc(db, 'vendors/archive-rules-v1'), {
        status: 'Archived',
      }),
    ),
  );

  await check('org admin CANNOT forge archivedAt/archivedBy/archiveReason via the client (#226)', () =>
    assertFails(
      updateDoc(doc(db, 'vendors/archive-rules-v1'), {
        archivedAt: '2026-11-03T00:00:00.000Z',
        archivedBy: 'member-1',
        archiveReason: 'forged',
      }),
    ),
  );

  await check('org admin CAN still update non-archive vendor fields (#226)', () =>
    assertSucceeds(
      updateDoc(doc(db, 'vendors/archive-rules-v1'), {
        category: 'Infrastructure',
      }),
    ),
  );

  await check('org member CANNOT directly create a hosted assessment', () =>
    assertFails(
      setDoc(doc(db, 'assessments/direct-client-assessment'), {
        organizationId: ORG,
        vendorId: 'v1',
        status: 'Not Started',
        portalOpen: true,
      }),
    ),
  );

  await check('org member CANNOT directly write FastTrack triage', () =>
    assertFails(
      setDoc(doc(db, 'vendor_triage/direct-triage'), {
        organizationId: ORG,
        vendorId: 'direct-triage',
        tier: 'Lite',
        completedAt: '2026-10-08T00:00:00.000Z',
      }),
    ),
  );

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'vendor_triage/server-triage'), {
      organizationId: ORG,
      vendorId: 'server-triage',
      tier: 'Standard',
      completedAt: '2026-10-08T00:00:00.000Z',
    });
  });

  await check('same-tenant member CAN read server-authored FastTrack triage', () =>
    assertSucceeds(getDoc(doc(db, 'vendor_triage/server-triage'))),
  );

  await check('same-tenant member CANNOT update server-authored FastTrack triage', () =>
    assertFails(
      updateDoc(doc(db, 'vendor_triage/server-triage'), {
        tier: 'Enhanced',
      }),
    ),
  );

  await check('browser client CANNOT create a durable material-audit journal row', () =>
    assertFails(
      setDoc(doc(db, 'audit_material_intents/forged-event'), {
        eventId: 'forged-event',
        state: 'relayed',
        organizationId: ORG,
      }),
    ),
  );

  await check('browser client CANNOT read a durable material-audit journal row', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'audit_material_intents/server-event'), {
        eventId: 'server-event',
        state: 'pending',
      });
    });
    await assertFails(getDoc(doc(db, 'audit_material_intents/server-event')));
  });

  console.log('\nThe vendor standard and the checks against it are server-only (#436 B11):');

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), `organizations/${ORG}/serverSettings/vendorStandard`), {
      version: 1,
      requirements: [{ id: 'r1', text: 'Synthetic requirement.' }],
    });
    await setDoc(doc(ctx.firestore(), `organizations/${ORG}/serverSettings/vendorStandard/versions/1`), {
      version: 1,
      requirements: [{ id: 'r1', text: 'Synthetic requirement.' }],
    });
    await setDoc(doc(ctx.firestore(), 'assessment_standard_checks/asm-standard-check'), {
      organizationId: ORG,
      assessmentId: 'asm-standard-check',
      verdicts: {},
    });
  });
  const standardPortalDb = testEnv
    .authenticatedContext('portal-standard', { portalAssessmentId: 'asm-standard-check' })
    .firestore();
  for (const [who, fs] of [
    ['org admin', db],
    ['vendor portal session', standardPortalDb],
    ['signed-out visitor', testEnv.unauthenticatedContext().firestore()],
  ]) {
    for (const path of [
      `organizations/${ORG}/serverSettings/vendorStandard`,
      `organizations/${ORG}/serverSettings/vendorStandard/versions/1`,
      'assessment_standard_checks/asm-standard-check',
    ]) {
      await check(`${who} CANNOT read ${path}`, () => assertFails(getDoc(doc(fs, path))));
      await check(`${who} CANNOT write ${path}`, () =>
        assertFails(setDoc(doc(fs, path), { version: 9, requirements: [], verdicts: {} })),
      );
    }
  }

  console.log('\nAI evidence review records are server-only (#335):');

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'assessment_ai_reviews/asm-ai-review'), {
      organizationId: ORG,
      assessmentId: 'asm-ai-review',
      reviewId: 'rev-1',
      findings: [],
    });
    await setDoc(doc(ctx.firestore(), 'assessment_ai_reviews/asm-ai-review/versions/rev-0'), {
      organizationId: ORG,
      assessmentId: 'asm-ai-review',
      reviewId: 'rev-0',
      findings: [],
    });
  });
  const aiReviewPortalDb = testEnv
    .authenticatedContext('portal-ai-review', { portalAssessmentId: 'asm-ai-review' })
    .firestore();
  for (const [who, fs] of [
    ['org admin', db],
    ['vendor portal session', aiReviewPortalDb],
    ['signed-out visitor', testEnv.unauthenticatedContext().firestore()],
  ]) {
    await check(`${who} CANNOT read an AI review`, () =>
      assertFails(getDoc(doc(fs, 'assessment_ai_reviews/asm-ai-review'))),
    );
    await check(`${who} CANNOT read an archived AI review`, () =>
      assertFails(getDoc(doc(fs, 'assessment_ai_reviews/asm-ai-review/versions/rev-0'))),
    );
    await check(`${who} CANNOT write an AI review or mark a finding accepted`, () =>
      assertFails(
        setDoc(
          doc(fs, 'assessment_ai_reviews/asm-ai-review'),
          { organizationId: ORG, findings: [{ id: 'f1', decision: { decision: 'accepted' } }] },
          { merge: true },
        ),
      ),
    );
    await check(`${who} CANNOT create an AI review for another assessment`, () =>
      assertFails(
        setDoc(doc(fs, 'assessment_ai_reviews/forged'), { organizationId: ORG, findings: [] }),
      ),
    );
  }

  console.log('\nAI file review allowance counter is server-only (#437):');

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), `ai_file_review_quota/${ORG}_20261223`), {
      organizationId: ORG,
      day: '2026-12-23',
      count: 25,
    });
  });
  for (const [who, fs] of [
    ['org admin', db],
    ['vendor portal session', aiReviewPortalDb],
    ['signed-out visitor', testEnv.unauthenticatedContext().firestore()],
  ]) {
    await check(`${who} CANNOT read the AI file review counter`, () =>
      assertFails(getDoc(doc(fs, `ai_file_review_quota/${ORG}_20261223`))),
    );
    await check(`${who} CANNOT reset the AI file review counter`, () =>
      assertFails(setDoc(doc(fs, `ai_file_review_quota/${ORG}_20261223`), { count: 0 }, { merge: true })),
    );
  }

  console.log('\nP0-1 portal assessment lock (issue #10):');

  const ASSESS = 'asm-portal-p0';
  const portalDb = testEnv
    .authenticatedContext('portal-vendor', {
      portalAssessmentId: ASSESS,
    })
    .firestore();

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'vendors/v1'), {
      organizationId: ORG,
      name: 'Portal Co',
      category: 'SaaS',
      criticality: 'Medium',
    });
    await setDoc(doc(ctx.firestore(), `assessments/${ASSESS}`), {
      organizationId: ORG,
      vendorId: 'v1',
      vendorName: 'Portal Co',
      status: 'In Progress',
      portalOpen: true,
      progressPct: 50,
      answers: { q1: 'Yes' },
      comments: {},
      evidenceByQuestion: {},
      versionLocked: true,
      sentAt: '2026-08-01T00:00:00.000Z',
    });
  });

  // Cursor security scan 20 Dec 2026 (MEDIUM): completedAt alone switches the
  // vendor portal to the "already submitted" receipt, so only the server stamps it.
  await check('org member CAN save an open assessment without changing it (control)', () =>
    assertSucceeds(updateDoc(doc(db, 'assessments', ASSESS), { vendorName: 'Portal Co' })),
  );
  await check('org member CANNOT stamp completedAt on an open, unsubmitted assessment', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS), { completedAt: '2026-08-02T00:00:00.000Z' })),
  );
  await check('second org member CANNOT stamp completedAt on an open assessment', () =>
    assertFails(updateDoc(doc(memberDb, 'assessments', ASSESS), { completedAt: '2026-08-02T00:00:00.000Z' })),
  );
  // Security review 20 Dec 2026: the vendor's statement is written only by the
  // vendor's portal session and the server, before submission as well as after.
  await check('org member CANNOT write answers or comments before any submission exists', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS), { answers: { q1: 'Yes' }, comments: { q1: 'note' } })),
  );
  await check('org member CANNOT write the vendor attestation before submission', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS), {
      attestations: { accuracy: true, authority: true, attestedByName: 'Forged Signer', attestedAt: '2026-08-02T00:00:00.000Z' },
    })),
  );
  await check('second org member CANNOT write the vendor attestation before submission', () =>
    assertFails(updateDoc(doc(memberDb, 'assessments', ASSESS), {
      attestations: { accuracy: true, authority: true, attestedByName: 'Forged Signer' },
    })),
  );
  await check('org member CANNOT set progress on an unsubmitted assessment', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS), { progressPct: 100, progress: 100 })),
  );
  await check('org member CANNOT write answer suggestions or confirmed answers', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS), {
      answerProposals: { q1: { questionId: 'q1', proposedAnswer: 'Yes', status: 'confirmed' } },
      confirmedAnswerIds: ['q1'],
    })),
  );
  await check('org member CANNOT flip the private-link marker', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS), { portalLinkProtected: false })),
  );

  await check('portal session CAN autosave draft answers while portalOpen=true', () =>
    assertSucceeds(
      updateDoc(doc(portalDb, 'assessments', ASSESS), {
        answers: { q1: 'Yes', q2: 'No' },
        progressPct: 75,
        progress: 75,
        status: 'In Progress',
        updatedAt: '2026-08-05T12:00:00.000Z',
      }),
    ),
  );

  await check('portal session CANNOT rewrite the immutable question snapshot', () =>
    assertFails(
      updateDoc(doc(portalDb, 'assessments', ASSESS), {
        questions: [{ id: 'forged', question: 'Replace server snapshot?' }],
        updatedAt: '2026-08-05T12:10:00.000Z',
      }),
    ),
  );

  // Answer reuse (#370): only the requesting organization decides; the vendor's
  // portal session can never switch it on, alone or tucked into an autosave.
  await check('portal session CANNOT switch answer reuse on for itself', () =>
    assertFails(updateDoc(doc(portalDb, 'assessments', ASSESS), { allowAnswerReuse: true })),
  );
  await check('portal session CANNOT switch answer reuse on inside an otherwise valid autosave', () =>
    assertFails(
      updateDoc(doc(portalDb, 'assessments', ASSESS), {
        answers: { q1: 'Yes', q2: 'No' },
        allowAnswerReuse: true,
        updatedAt: '2026-08-05T12:05:00.000Z',
      }),
    ),
  );

  await check('org browser CANNOT mint sentAt directly', () =>
    assertFails(
      updateDoc(doc(db, 'assessments', ASSESS), {
        status: 'Sent',
        sentAt: '2026-08-05T12:15:00.000Z',
      }),
    ),
  );

  await check('org browser CANNOT fake Under Review without server submit', () =>
    assertFails(
      updateDoc(doc(db, 'assessments', ASSESS), {
        status: 'Under Review',
        portalOpen: false,
      }),
    ),
  );

  await check('portal session CANNOT directly submit — final submit is server-authoritative', () =>
    assertFails(
      updateDoc(doc(portalDb, 'assessments', ASSESS), {
        answers: { q1: 'Yes', q2: 'No' },
        comments: {},
        evidenceByQuestion: {},
        progressPct: 100,
        progress: 100,
        status: 'Under Review',
        completedAt: '2026-08-05T13:00:00.000Z',
        portalOpen: false,
        versionLocked: true,
        submittedSnapshot: {
          answers: { q1: 'Yes', q2: 'No' },
          comments: {},
          evidenceByQuestion: {},
          submittedAt: '2026-08-05T13:00:00.000Z',
        },
      }),
    ),
  );

  // Simulate the Admin SDK server route, which bypasses client rules and commits
  // assessment + vendor + durable audit intent atomically.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await updateDoc(doc(ctx.firestore(), `assessments/${ASSESS}`), {
      answers: { q1: 'Yes', q2: 'No' },
      comments: {},
      evidenceByQuestion: {},
      progressPct: 100,
      progress: 100,
      status: 'Under Review',
      completedAt: '2026-08-05T13:00:00.000Z',
      portalOpen: false,
      versionLocked: true,
      submittedSnapshot: {
        answers: { q1: 'Yes', q2: 'No' },
        comments: {},
        evidenceByQuestion: {},
        submittedAt: '2026-08-05T13:00:00.000Z',
      },
    });
  });

  await check('portal session CAN read submitted assessment (receipt)', () =>
    assertSucceeds(getDoc(doc(portalDb, 'assessments', ASSESS))),
  );

  await check('portal session CANNOT mutate answers after submit', () =>
    assertFails(
      updateDoc(doc(portalDb, 'assessments', ASSESS), {
        answers: { q1: 'Tampered' },
        progressPct: 100,
        progress: 100,
        status: 'Under Review',
        updatedAt: '2026-08-05T14:00:00.000Z',
      }),
    ),
  );

  // Cursor security scan 20 Dec 2026 (HIGH): after the vendor submits, an org
  // member could rewrite the live answers that review and sign-off read.
  await check('org member CANNOT rewrite vendor answers after submit', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS), { answers: { q1: 'Yes', q2: 'Yes' } })),
  );
  await check('second org member CANNOT rewrite vendor answers after submit', () =>
    assertFails(updateDoc(doc(memberDb, 'assessments', ASSESS), { answers: { q1: 'Yes', q2: 'Yes' } })),
  );
  await check('org member CANNOT rewrite vendor comments after submit', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS), { comments: { q2: 'forged' } })),
  );
  await check('org member CANNOT forge a vendor attestation after submit', () =>
    assertFails(
      updateDoc(doc(db, 'assessments', ASSESS), { attestations: { name: 'Forged Signer' } }),
    ),
  );
  await check('org member CANNOT change answer suggestions or confirmations after submit', () =>
    assertFails(
      updateDoc(doc(db, 'assessments', ASSESS), {
        answerProposals: { q2: { answer: 'Yes' } },
        confirmedAnswerIds: ['q2'],
      }),
    ),
  );
  await check('org member CAN still save without changing anything after submit (control)', () =>
    assertSucceeds(updateDoc(doc(db, 'assessments', ASSESS), { vendorName: 'Portal Co' })),
  );
  await check('org member CANNOT delete the vendor answers after submit', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS), { answers: deleteField() })),
  );
  await check('org member CANNOT drop the snapshot and rewrite answers in one write', () =>
    assertFails(
      updateDoc(doc(db, 'assessments', ASSESS), {
        submittedSnapshot: deleteField(),
        answers: { q1: 'Yes', q2: 'Yes' },
      }),
    ),
  );
  await check('org member CANNOT delete completedAt after submit', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS), { completedAt: deleteField() })),
  );
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'system/uploads'), { enabled: true });
  });
  await check('uploads on: org member CANNOT change vendor file references after submit', () =>
    assertFails(
      updateDoc(doc(db, 'assessments', ASSESS), { evidenceByQuestion: { q1: [{ name: 'swap.pdf' }] } }),
    ),
  );
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await deleteDoc(doc(ctx.firestore(), 'system/uploads'));
    await setDoc(doc(ctx.firestore(), 'assessments/asm-legacy-review'), {
      organizationId: ORG, vendorId: 'v1', vendorName: 'Portal Co',
      status: 'Under Review', portalOpen: false, answers: { q1: 'No' }, comments: {},
    });
  });
  await check('older record in review without a snapshot: org member CANNOT rewrite answers', () =>
    assertFails(updateDoc(doc(db, 'assessments', 'asm-legacy-review'), { answers: { q1: 'Yes' } })),
  );
  await check('older record in review without a snapshot: a save without a change is accepted (control)', () =>
    assertSucceeds(updateDoc(doc(db, 'assessments', 'asm-legacy-review'), { vendorName: 'Portal Co' })),
  );
  // Same scan (MEDIUM): completedAt alone switched the vendor portal to the receipt.
  await check('org member CANNOT restamp completedAt after submit', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS), { completedAt: '2026-08-05T15:00:00.000Z' })),
  );

  await check('portal session CANNOT reopen portalOpen themselves', () =>
    assertFails(
      updateDoc(doc(portalDb, 'assessments', ASSESS), {
        portalOpen: true,
        status: 'In Progress',
      }),
    ),
  );

  // Security review 20 Dec 2026: a browser reopen let a member reopen a
  // submission and then change it through the vendor's link. Lifecycle state
  // is server-only now.
  const browserReopen = {
    portalOpen: true,
    status: 'In Progress',
    correctionReopenedAt: '2026-08-06T09:00:00.000Z',
    correctionReopenedBy: 'admin@example.com',
    correctionReason: 'Missing evidence',
  };
  await check('org admin CANNOT reopen a submission from the browser', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS), browserReopen)),
  );
  await check('org member CANNOT reopen a submission from the browser', () =>
    assertFails(updateDoc(doc(memberDb, 'assessments', ASSESS), browserReopen)),
  );
  await check('org member CANNOT stamp correction-reopen fields without a lifecycle change', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS), {
      correctionReopenedAt: '2026-08-06T09:00:00.000Z',
      correctionReopenedBy: 'admin@example.com',
      correctionReason: 'Missing evidence',
    })),
  );
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await updateDoc(doc(ctx.firestore(), `assessments/${ASSESS}`), browserReopen);
  });

  await check('portal session CAN edit again after a server-side reopen', () =>
    assertSucceeds(
      updateDoc(doc(portalDb, 'assessments', ASSESS), {
        answers: { q1: 'Yes', q2: 'Updated' },
        progressPct: 90,
        progress: 90,
        status: 'In Progress',
        updatedAt: '2026-08-06T10:00:00.000Z',
      }),
    ),
  );

  await check('org member CANNOT rewrite answers during a correction reopen (portal only)', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS), { answers: { q1: 'Yes', q2: 'Yes' } })),
  );

  await check('correction edit does not require rewriting submittedSnapshot (original remains)', async () => {
    const snap = await getDoc(doc(portalDb, 'assessments', ASSESS));
    const data = snap.data();
    if (data?.submittedSnapshot?.answers?.q1 !== 'Yes' || data?.submittedSnapshot?.answers?.q2 !== 'No') {
      throw new Error('submittedSnapshot was mutated during correction edit');
    }
  });

  console.log('\nP0-1 submit session binding negatives (issue #10 review):');

  const ASSESS_B = 'asm-portal-p0-b';
  const submitShape = {
    answers: { q1: 'Yes' },
    comments: {},
    evidenceByQuestion: {},
    progressPct: 100,
    progress: 100,
    status: 'Under Review',
    completedAt: '2026-08-07T13:00:00.000Z',
    portalOpen: false,
    versionLocked: true,
    submittedSnapshot: {
      answers: { q1: 'Yes' },
      comments: {},
      evidenceByQuestion: {},
      submittedAt: '2026-08-07T13:00:00.000Z',
    },
  };

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), `assessments/${ASSESS_B}`), {
      organizationId: ORG,
      vendorId: 'v2',
      vendorName: 'Other Co',
      status: 'In Progress',
      portalOpen: true,
      progressPct: 40,
      answers: { q1: 'Draft' },
      comments: {},
      evidenceByQuestion: {},
      versionLocked: true,
      sentAt: '2026-08-01T00:00:00.000Z',
    });
  });

  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await check('unauthenticated CANNOT submit an open assessment', () =>
    assertFails(updateDoc(doc(unauthDb, 'assessments', ASSESS_B), submitShape)),
  );

  await check('session for assessment A CANNOT submit assessment B', () =>
    assertFails(updateDoc(doc(portalDb, 'assessments', ASSESS_B), submitShape)),
  );

  const portalB = testEnv
    .authenticatedContext('portal-vendor-b', { portalAssessmentId: ASSESS_B })
    .firestore();

  await check('scoped session CANNOT directly submit its own open assessment', () =>
    assertFails(updateDoc(doc(portalB, 'assessments', ASSESS_B), submitShape)),
  );

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await updateDoc(doc(ctx.firestore(), `assessments/${ASSESS_B}`), submitShape);
  });

  await check('scoped session CANNOT submit a second time after server closes portal', () =>
    assertFails(
      updateDoc(doc(portalB, 'assessments', ASSESS_B), {
        ...submitShape,
        completedAt: '2026-08-07T14:00:00.000Z',
        submittedSnapshot: {
          ...submitShape.submittedSnapshot,
          submittedAt: '2026-08-07T14:00:00.000Z',
        },
      }),
    ),
  );

  await check('scoped session CANNOT update evidence after submit', () =>
    assertFails(
      updateDoc(doc(portalB, 'assessments', ASSESS_B), {
        evidenceByQuestion: { q1: [{ name: 'late.pdf' }] },
        updatedAt: '2026-08-07T14:05:00.000Z',
      }),
    ),
  );

  console.log('\nP0-2 evidence trust map (browser cannot write):');

  const ASSESS_T = 'asm-evidence-trust';
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), `assessments/${ASSESS_T}`), {
      organizationId: ORG,
      vendorId: 'v1',
      status: 'In Progress',
      portalOpen: true,
      progressPct: 10,
      answers: {},
      comments: {},
      evidenceByQuestion: {},
      versionLocked: true,
      sentAt: '2026-08-01T00:00:00.000Z',
    });
    await setDoc(doc(ctx.firestore(), 'users/outsider-1'), {
      organizationId: 'other-org',
      role: 'admin',
    });
  });
  const portalT = testEnv
    .authenticatedContext('portal-t', { portalAssessmentId: ASSESS_T })
    .firestore();
  const outsiderDb = testEnv
    .authenticatedContext('outsider-1', { email: 'x@other.example' })
    .firestore();

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), `assessment_reviews/${ASSESS_T}`), {
      organizationId: ORG,
      decisionNotes: 'internal reviewer note',
      decidedBy: 'member-1',
      decidedByName: 'Reviewer <r@org.example>',
      residualRiskLevel: 'High',
      remediationOwner: 'Security',
    });
  });

  await check('portal session CANNOT read reviewer notes for its own assessment', () =>
    assertFails(getDoc(doc(portalT, 'assessment_reviews', ASSESS_T))),
  );
  await check('org member CAN read the reviewer-only assessment record', () =>
    assertSucceeds(getDoc(doc(db, 'assessment_reviews', ASSESS_T))),
  );
  await check('cross-tenant user CANNOT read another org reviewer record', () =>
    assertFails(getDoc(doc(outsiderDb, 'assessment_reviews', ASSESS_T))),
  );
  await check('portal session CAN still read its own assessment for receipt and editing', () =>
    assertSucceeds(getDoc(doc(portalT, 'assessments', ASSESS_T))),
  );

  await check('portal session CANNOT write evidenceTrustByStoragePath', () =>
    assertFails(
      updateDoc(doc(portalT, 'assessments', ASSESS_T), {
        evidenceTrustByStoragePath: { portal__x: { state: 'clean' } },
        updatedAt: '2026-08-15T12:00:00.000Z',
      }),
    ),
  );

  await check('org member CANNOT write evidenceTrustByStoragePath', () =>
    assertFails(
      updateDoc(doc(db, 'assessments', ASSESS_T), {
        evidenceTrustByStoragePath: { portal__x: { state: 'clean' } },
      }),
    ),
  );

  await check('cross-tenant admin CANNOT write trust results onto another org assessment', () =>
    assertFails(
      updateDoc(doc(outsiderDb, 'assessments', ASSESS_T), {
        evidenceTrustByStoragePath: { portal__x: { state: 'clean' } },
      }),
    ),
  );

  await check('org member CANNOT finalize an approved decision via the browser client', () =>
    assertFails(
      updateDoc(doc(db, 'assessments', ASSESS_T), {
        decisionOutcome: 'approved',
        decidedAt: '2026-08-15T12:00:00.000Z',
        decidedBy: 'member-1',
        status: 'Completed',
        portalOpen: false,
      }),
    ),
  );

  await check('org member CANNOT archive an empty assessment via browser decision fields', () =>
    assertFails(
      updateDoc(doc(db, 'assessments', ASSESS_T), {
        status: 'Completed',
        portalOpen: false,
        progressPct: 0,
        progress: 0,
        completedAt: '2026-08-15T12:00:00.000Z',
        archivedAt: '2026-08-15T12:00:00.000Z',
        archiveReason: 'Legacy empty snapshot',
        decisionOutcome: 'rejected',
        decisionNotes: 'Archived empty assessment: Legacy empty snapshot',
        decidedAt: '2026-08-15T12:00:00.000Z',
        decidedBy: 'member-1',
      }),
    ),
  );

  console.log('\n#124 terminal assessment immutability:');

  const terminalShape = {
    organizationId: ORG,
    vendorId: 'v1',
    vendorName: 'Terminal Co',
    status: 'Completed',
    portalOpen: false,
    progressPct: 100,
    progress: 100,
    answers: { q1: 'Yes' },
    comments: { q1: 'original' },
    evidenceByQuestion: { q1: [{ name: 'frozen.pdf' }] },
    versionLocked: true,
    sentAt: '2026-08-01T00:00:00.000Z',
    decidedAt: '2026-08-20T12:00:00.000Z',
    decidedBy: 'member-1',
  };

  for (const outcome of ['approved', 'conditional', 'rejected']) {
    const id = `asm-terminal-${outcome}`;
    const reopenedId = `asm-terminal-open-${outcome}`;
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `assessments/${id}`), {
        ...terminalShape,
        decisionOutcome: outcome,
      });
      await setDoc(doc(ctx.firestore(), `assessments/${reopenedId}`), {
        ...terminalShape,
        decisionOutcome: outcome,
        status: 'In Progress',
        portalOpen: true,
      });
    });
    const portal = testEnv
      .authenticatedContext(`portal-terminal-${outcome}`, { portalAssessmentId: reopenedId })
      .firestore();

    await check(`org member CANNOT rewrite answers after ${outcome}`, () =>
      assertFails(updateDoc(doc(db, 'assessments', id), { answers: { q1: 'Tampered' } })),
    );
    await check(`org member CANNOT rewrite comments after ${outcome}`, () =>
      assertFails(updateDoc(doc(db, 'assessments', id), { comments: { q1: 'changed' } })),
    );
    await check(`org member CANNOT rewrite evidence after ${outcome}`, () =>
      assertFails(
        updateDoc(doc(db, 'assessments', id), {
          evidenceByQuestion: { q1: [{ name: 'replaced.pdf' }] },
        }),
      ),
    );
    for (const [field, value] of [
      ['vendorName', 'Renamed Co'],
      ['frameworkName', 'Other Framework'],
      ['dueAt', '2027-01-01T00:00:00.000Z'],
      ['dueDate', '2027-01-01'],
    ]) {
      await check(`org member CANNOT change ${field} after ${outcome}`, () =>
        assertFails(updateDoc(doc(db, 'assessments', id), { [field]: value })),
      );
    }
    await check(`org member CANNOT correction-reopen a ${outcome} assessment`, () =>
      assertFails(
        updateDoc(doc(db, 'assessments', id), {
          portalOpen: true,
          status: 'In Progress',
          correctionReopenedAt: '2026-08-21T09:00:00.000Z',
          correctionReopenedBy: 'admin@example.com',
          correctionReason: 'too late',
        }),
      ),
    );
    await check(`portal CANNOT rewrite answers after ${outcome} even if the portal looks open`, () =>
      assertFails(
        updateDoc(doc(portal, 'assessments', reopenedId), {
          answers: { q1: 'Replaced' },
          status: 'In Progress',
          updatedAt: '2026-08-21T10:00:00.000Z',
        }),
      ),
    );
  }

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'assessments/asm-remediate-open'), {
      ...terminalShape,
      decisionOutcome: 'remediate',
      status: 'Under Review',
      portalOpen: true,
    });
    await setDoc(doc(ctx.firestore(), 'assessments/asm-dated-nonterminal'), {
      ...terminalShape,
      status: 'In Progress',
      portalOpen: true,
    });
  });

  // Changed 20 Dec 2026 (Cursor scan, HIGH): answers under review are the vendor's
  // statement. After a remediate decision the vendor corrects them in the portal;
  // an org browser does not.
  await check('org member CANNOT rewrite answers after a nonterminal remediate decision', () =>
    assertFails(
      updateDoc(doc(db, 'assessments', 'asm-remediate-open'), {
        answers: { q1: 'Yes', q2: 'Updated' },
      }),
    ),
  );
  await check('org member CANNOT correction-reopen a nonterminal remediate decision from the browser', () =>
    assertFails(
      updateDoc(doc(db, 'assessments', 'asm-remediate-open'), {
        portalOpen: true,
        status: 'In Progress',
        correctionReopenedAt: '2026-08-21T09:00:00.000Z',
        correctionReopenedBy: 'admin@example.com',
        correctionReason: 'Follow-up evidence',
      }),
    ),
  );
  // #481: what a "remediate" decision leaves behind, and what the portal session
  // turns it into on the vendor's next visit.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const returned = {
      ...terminalShape,
      decisionOutcome: 'remediate',
      status: 'Under Review',
      portalOpen: true,
      submittedSnapshot: { answers: { q1: 'No' }, earlierSubmissions: [{ answers: { q1: 'No' } }] },
    };
    await setDoc(doc(ctx.firestore(), 'assessments/asm-returned'), returned);
    await setDoc(doc(ctx.firestore(), 'assessments/asm-correcting'), { ...returned, status: 'In Progress' });
  });
  const returnedPortal = (id) => testEnv.authenticatedContext(`portal-${id}`, { portalAssessmentId: id }).firestore();
  const saveCorrection = (id) =>
    updateDoc(
      doc(returnedPortal(id), 'assessments', id),
      'progressPct', 100, 'progress', 100, 'status', 'In Progress', 'updatedAt', '2026-12-26T12:00:00.000Z',
      new FieldPath('answers', 'q1'), 'Corrected',
    );
  await check('portal draft on a returned assessment is refused until the server moved it on', () =>
    assertFails(saveCorrection('asm-returned')),
  );
  await check('portal draft on a returned assessment is accepted once it is In Progress', () =>
    assertSucceeds(saveCorrection('asm-correcting')),
  );
  for (const [who, fs] of [['portal session', returnedPortal('asm-correcting')], ['org admin', db]]) {
    await check(`${who} CANNOT change the submissions kept from earlier rounds`, () =>
      assertFails(
        updateDoc(doc(fs, 'assessments', 'asm-correcting'), {
          'submittedSnapshot.earlierSubmissions': [],
          updatedAt: '2026-12-26T12:00:00.000Z',
        }),
      ),
    );
  }
  await check('org member CANNOT change a working field after a nonterminal remediate decision', () =>
    assertFails(
      updateDoc(doc(db, 'assessments', 'asm-remediate-open'), {
        internalTag: 'follow-up',
      }),
    ),
  );
  await check('org member CANNOT write answers when only decidedAt is set', () =>
    assertFails(
      updateDoc(doc(db, 'assessments', 'asm-dated-nonterminal'), {
        answers: { q1: 'Still editable' },
      }),
    ),
  );

  await check('encoded trust-map keys with periods stay distinct map entries', async () => {
    const pathV2 = `portal/${ASSESS_T}/policy.v2.pdf`;
    const pathPdf = `portal/${ASSESS_T}/policy.pdf`;
    const keyV2 = encodeURIComponent(pathV2).replace(/\./g, '%2E');
    const keyPdf = encodeURIComponent(pathPdf).replace(/\./g, '%2E');
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), `assessments/${ASSESS_T}`), {
        evidenceTrustByStoragePath: {
          [keyV2]: { state: 'scan_pending', storagePath: pathV2, updatedAt: 't' },
          [keyPdf]: { state: 'quarantined', storagePath: pathPdf, updatedAt: 't' },
        },
      });
    });
    const snap = await getDoc(doc(db, 'assessments', ASSESS_T));
    const map = snap.data()?.evidenceTrustByStoragePath || {};
    if (map[keyV2]?.state !== 'scan_pending') {
      throw new Error(`missing v2 record, keys=${Object.keys(map).join(',')}`);
    }
    if (map[keyPdf]?.state !== 'quarantined') {
      throw new Error('policy.pdf record was overwritten or nested');
    }
    if (map.policy || map['policy.v2']) {
      throw new Error('period in filename was interpreted as nested fields');
    }
  });

  // --- Issue #41 sample-seed writeBatch under live rules (PR #49) ---
  console.log('\nSample-seed writeBatch (issue #41 / PR #49):');

  const ORG_A = 'org-seed-a';
  const ORG_B = 'org-seed-b';
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await setDoc(doc(fs, 'users/seed-admin-a'), { organizationId: ORG_A, role: 'admin' });
    await setDoc(doc(fs, 'users/seed-admin-b'), { organizationId: ORG_B, role: 'admin' });
    await setDoc(doc(fs, `organizations/${ORG_A}`), {
      name: 'Seed A',
      industry: 'SaaS',
      seatCount: 1,
      vendorCount: 0,
      vendorCap: 25,
    });
    await setDoc(doc(fs, `organizations/${ORG_B}`), {
      name: 'Seed B',
      industry: 'SaaS',
      seatCount: 1,
      vendorCount: 0,
      vendorCap: 25,
    });
  });

  const seedDb = testEnv.authenticatedContext('seed-admin-a', { email: 'a@example.com' }).firestore();

  function sampleSeedBatch(targetOrg) {
    const batch = writeBatch(seedDb);
    const stamp = '2026-09-07T00:00:00.000Z';
    const id = (col, slug) => `${targetOrg}__sample_v1__${col}__${slug}`;
    batch.set(doc(seedDb, `risks/${id('risks', 'r1')}`), {
      organizationId: targetOrg,
      title: 'Sample risk',
      category: 'Third-Party Risk',
      severity: 'High',
      status: 'Open',
      impact: 4,
      likelihood: 3,
      isSample: true,
      sampleSeedVersion: 'v1',
      createdAt: stamp,
    });
    batch.set(doc(seedDb, `policies/${id('policies', 'p1')}`), {
      organizationId: targetOrg,
      title: 'Sample policy',
      category: 'Governance',
      status: 'Active',
      version: '1.0',
      isSample: true,
      sampleSeedVersion: 'v1',
      createdAt: stamp,
      updatedAt: stamp,
    });
    batch.set(doc(seedDb, `vendors/${id('vendors', 'v1')}`), {
      organizationId: targetOrg,
      name: 'Sample Vendor',
      category: 'Infrastructure',
      criticality: 'High',
      status: 'Active',
      riskScore: 80,
      isSample: true,
      sampleSeedVersion: 'v1',
      createdAt: stamp,
    });
    batch.set(doc(seedDb, `compliance/${id('compliance', 'c1')}`), {
      organizationId: targetOrg,
      name: 'ISO 27001:2022',
      status: 'In Progress',
      progress: 0,
      isSample: true,
      sampleSeedVersion: 'v1',
      createdAt: stamp,
    });
    batch.set(doc(seedDb, `incidents/${id('incidents', 'i1')}`), {
      organizationId: targetOrg,
      title: 'Sample incident',
      severity: 'Medium',
      status: 'Resolved',
      isSample: true,
      sampleSeedVersion: 'v1',
      createdAt: stamp,
    });
    batch.set(doc(seedDb, `audit_readiness/${id('audit_readiness', 'iso27001')}`), {
      organizationId: targetOrg,
      framework: 'ISO 27001:2022',
      frameworkId: 'iso27001',
      readinessScore: 72,
      status: 'Near Ready',
      isSample: true,
      sampleSeedVersion: 'v1',
      createdAt: stamp,
    });
    batch.set(doc(seedDb, `connectors/${id('connectors', 'aws')}`), {
      organizationId: targetOrg,
      name: 'Main AWS Account',
      type: 'AWS',
      status: 'Connected',
      findings: 1,
      health: 90,
      isSample: true,
      sampleSeedVersion: 'v1',
      createdAt: stamp,
    });
    batch.set(doc(seedDb, `calendar_events/${id('calendar_events', 'e1')}`), {
      organizationId: targetOrg,
      title: 'Internal ISMS Review',
      startDate: stamp,
      type: 'Internal Review',
      isSample: true,
      sampleSeedVersion: 'v1',
      createdAt: stamp,
    });
    batch.set(doc(seedDb, `identities/${id('identities', 'devon')}`), {
      organizationId: targetOrg,
      name: 'Devon Lane',
      email: 'devon@guardentra.com',
      device: 'MacBook',
      accessLevel: 'Global Admin',
      dataSensitivity: 'Level 5',
      deviceHealth: 100,
      riskScore: 5,
      isSample: true,
      sampleSeedVersion: 'v1',
    });
    batch.set(
      doc(seedDb, `organizations/${targetOrg}`),
      { sampleSeedVersion: 'v1', sampleSeededAt: stamp },
      { merge: true },
    );
    return batch;
  }

  await check('client sample-seed batch containing a vendor create is rejected', () =>
    assertFails(sampleSeedBatch(ORG_A).commit()),
  );

  await check('rejected sample batch is atomic — no partial sample risk is written', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const snap = await getDoc(
        doc(ctx.firestore(), `risks/${ORG_A}__sample_v1__risks__r1`),
      );
      if (snap.exists()) throw new Error('rejected sample batch partially committed');
    });
  });

  await check('Org A admin CANNOT write Org B sample data in a cross-tenant batch', () =>
    assertFails(sampleSeedBatch(ORG_B).commit()),
  );

  console.log('\nIssue #61 tenant enrollment / ownership integrity:');

  const attackerDb = testEnv
    .authenticatedContext('attacker-fresh', { email: 'attacker@example.com' })
    .firestore();
  const founderDb = testEnv
    .authenticatedContext('founder-1', { email: 'founder@example.com' })
    .firestore();
  const invitedDb = testEnv
    .authenticatedContext('invited-61', { email: 'invited61@example.com', email_verified: true })
    .firestore();

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await setDoc(doc(fs, 'organizations/victim-org'), {
      name: 'Victim',
      seatCount: 1,
      vendorCount: 1,
      vendorCap: 25,
    });
    await setDoc(doc(fs, 'vendors/victim-vendor'), {
      organizationId: 'victim-org',
      name: 'Victim Vendor',
    });
    await setDoc(doc(fs, 'assessments/victim-asm'), {
      organizationId: 'victim-org',
      vendorId: 'victim-vendor',
    });
    await setDoc(doc(fs, 'org_invites/inv-member-61'), {
      email: 'invited61@example.com',
      status: 'pending',
      organizationId: ORG,
      role: 'member',
    });
    await setDoc(doc(fs, `vendors/${ORG}-v-owned`), {
      organizationId: ORG,
      name: 'Owned Vendor',
      category: 'SaaS',
      criticality: 'Low',
      riskScore: 1,
    });
    await setDoc(doc(fs, `assessments/${ORG}-asm-owned`), {
      organizationId: ORG,
      vendorId: `${ORG}-v-owned`,
      status: 'Sent',
    });
    await setDoc(doc(fs, `risks/${ORG}-risk-owned`), {
      organizationId: ORG,
      title: 'Owned risk',
    });
    await setDoc(doc(fs, `vendor_assessments/${ORG}-sparse-vendor-assessment`), {
      organizationId: ORG,
      status: 'Draft',
    });
    await setDoc(doc(fs, `evidence/${ORG}-sparse-evidence`), {
      organizationId: ORG,
      name: 'Legacy sparse evidence',
    });
    // Ensure invite-create seat headroom after earlier suite increments.
    await setDoc(
      doc(fs, `organizations/${ORG}`),
      { seatCount: 1, seatCap: 10 },
      { merge: true },
    );
  });

  await check('fresh user CANNOT self-enroll into an arbitrary existing tenant', () =>
    assertFails(
      setDoc(doc(attackerDb, 'users/attacker-fresh'), {
        organizationId: ORG,
        role: 'member',
      }),
    ),
  );

  await check('fresh user CANNOT self-assign admin on an existing tenant', () =>
    assertFails(
      setDoc(doc(attackerDb, 'users/attacker-fresh'), {
        organizationId: ORG,
        role: 'admin',
      }),
    ),
  );

  await check('member invite CANNOT be used to self-assign admin', () =>
    assertFails(
      setDoc(doc(invitedDb, 'users/invited-61'), {
        organizationId: ORG,
        role: 'admin',
        inviteId: 'inv-member-61',
      }),
    ),
  );

  await check('invited bootstrap without seatCountApplied is REJECTED', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'org_invites/inv-nomarker-61'), {
        email: 'nomarker61@example.com',
        status: 'pending',
        organizationId: ORG,
        role: 'member',
      });
    });
    const nomarkerDb = testEnv
      .authenticatedContext('invited-nomarker-61', {
        email: 'nomarker61@example.com',
        email_verified: true,
      })
      .firestore();
    await assertFails(
      setDoc(doc(nomarkerDb, 'users/invited-nomarker-61'), {
        organizationId: ORG,
        role: 'member',
        inviteId: 'inv-nomarker-61',
      }),
    );
  });

  await check('invited bootstrap CANNOT write seatCountApplied true at create', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'org_invites/inv-preclaimed-61'), {
        email: 'preclaimed61@example.com',
        status: 'pending',
        organizationId: ORG,
        role: 'member',
      });
    });
    const preclaimedDb = testEnv
      .authenticatedContext('invited-preclaimed-61', {
        email: 'preclaimed61@example.com',
        email_verified: true,
      })
      .firestore();
    await assertFails(
      setDoc(doc(preclaimedDb, 'users/invited-preclaimed-61'), {
        organizationId: ORG,
        role: 'member',
        inviteId: 'inv-preclaimed-61',
        seatCountApplied: true,
      }),
    );
  });

  await check('invited bootstrap WITHOUT using up the invitation is DENIED', () =>
    assertFails(
      setDoc(doc(invitedDb, 'users/invited-61'), {
        organizationId: ORG,
        role: 'member',
        inviteId: 'inv-member-61',
        seatCountApplied: false,
      }),
    ),
  );
  await check('invited bootstrap that accepts the invitation in ANOTHER account\'s name is DENIED', () => {
    const batch = writeBatch(invitedDb);
    batch.update(doc(invitedDb, 'org_invites/inv-member-61'), { status: 'accepted', acceptedByUid: 'someone-else' });
    batch.set(doc(invitedDb, 'users/invited-61'), { organizationId: ORG, role: 'member', inviteId: 'inv-member-61', seatCountApplied: false });
    return assertFails(batch.commit());
  });
  await check('valid invited bootstrap (member + inviteId + unclaimed marker + invitation accepted) SUCCEEDS', () => {
    const batch = writeBatch(invitedDb);
    batch.update(doc(invitedDb, 'org_invites/inv-member-61'), { status: 'accepted', acceptedByUid: 'invited-61', acceptedAt: 'now' });
    batch.set(doc(invitedDb, 'users/invited-61'), { organizationId: ORG, role: 'member', inviteId: 'inv-member-61', seatCountApplied: false });
    return assertSucceeds(batch.commit());
  });
  await check('a second account with the same address CANNOT join on the used invitation', () => {
    const twinDb = testEnv.authenticatedContext('invited-61-twin', { email: 'invited61@example.com', email_verified: true }).firestore();
    const batch = writeBatch(twinDb);
    batch.update(doc(twinDb, 'org_invites/inv-member-61'), { status: 'accepted', acceptedByUid: 'invited-61-twin' });
    batch.set(doc(twinDb, 'users/invited-61-twin'), { organizationId: ORG, role: 'member', inviteId: 'inv-member-61', seatCountApplied: false });
    return assertFails(batch.commit());
  });

  await check('founder bootstrap of a brand-new org + admin profile SUCCEEDS', async () => {
    const batch = writeBatch(founderDb);
    batch.set(doc(founderDb, 'organizations/founder-org-61'), {
      name: "Founder's Organization",
      autoCreated: true,
      seatCount: 1,
      vendorCount: 0,
      vendorCap: 25,
    });
    batch.set(doc(founderDb, 'users/founder-1'), {
      organizationId: 'founder-org-61',
      role: 'admin',
      email: 'founder@example.com',
    });
    await assertSucceeds(batch.commit());
  });

  await check('founder bootstrap CANNOT store an unclaimed seat marker', async () => {
    const markedFounderDb = testEnv
      .authenticatedContext('founder-marker-61', { email: 'founder-marker@example.com' })
      .firestore();
    const batch = writeBatch(markedFounderDb);
    batch.set(doc(markedFounderDb, 'organizations/founder-marker-org-61'), {
      name: "Founder's Organization",
      autoCreated: true,
      seatCount: 1,
      vendorCount: 0,
      vendorCap: 25,
    });
    batch.set(doc(markedFounderDb, 'users/founder-marker-61'), {
      organizationId: 'founder-marker-org-61',
      role: 'admin',
      email: 'founder-marker@example.com',
      seatCountApplied: false,
    });
    await assertFails(batch.commit());
  });

  // #160: create-time meters. Update rules already freeze vendorCount, so a founder
  // batch is the remaining way to start the cap check below zero or omit the seat.
  async function denyFounderCounters(label, orgFields, omit = []) {
    const uid = `founder-160-${label}`;
    const orgId = `founder-org-160-${label}`;
    const data = {
      name: "Founder's Organization",
      autoCreated: true,
      seatCount: 1,
      vendorCount: 0,
      vendorCap: 25,
      ...orgFields,
    };
    for (const key of omit) delete data[key];
    await check(`founder create DENIES ${label} (#160)`, async () => {
      const fs = testEnv.authenticatedContext(uid, { email: `${uid}@example.com` }).firestore();
      const batch = writeBatch(fs);
      batch.set(doc(fs, `organizations/${orgId}`), data);
      batch.set(doc(fs, `users/${uid}`), {
        organizationId: orgId,
        role: 'admin',
        email: `${uid}@example.com`,
      });
      await assertFails(batch.commit());
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const org = await getDoc(doc(ctx.firestore(), `organizations/${orgId}`));
        const user = await getDoc(doc(ctx.firestore(), `users/${uid}`));
        if (org.exists() || user.exists()) {
          throw new Error('denied founder batch persisted documents');
        }
      });
    });
  }
  await denyFounderCounters('negative-vendorCount', { vendorCount: -1 });
  await denyFounderCounters('fractional-vendorCount', { vendorCount: 1.5 });
  await denyFounderCounters('string-vendorCount', { vendorCount: '0' });
  await denyFounderCounters('null-vendorCount', { vendorCount: null });
  await denyFounderCounters('omitted-vendorCount', {}, ['vendorCount']);
  await denyFounderCounters('nonzero-vendorCount', { vendorCount: 25 });
  await denyFounderCounters('negative-seatCount', { seatCount: -1 });
  await denyFounderCounters('fractional-seatCount', { seatCount: 0.5 });
  await denyFounderCounters('string-seatCount', { seatCount: '1' });
  await denyFounderCounters('null-seatCount', { seatCount: null });
  await denyFounderCounters('omitted-seatCount', {}, ['seatCount']);
  await denyFounderCounters('zero-seatCount', { seatCount: 0 });
  await denyFounderCounters('extra-seatCount', { seatCount: 2 });

  await check('existing member CANNOT reassign a tenant document to another org', () =>
    assertFails(
      updateDoc(doc(db, `risks/${ORG}-risk-owned`), { organizationId: 'victim-org' }),
    ),
  );

  await check('existing member CANNOT re-parent an assessment onto another tenant vendor', () =>
    assertFails(
      updateDoc(doc(db, `assessments/${ORG}-asm-owned`), {
        organizationId: ORG,
        vendorId: 'victim-vendor',
      }),
    ),
  );

  await check('legacy sparse vendor child CANNOT attach a cross-tenant vendor on update', () =>
    assertFails(
      updateDoc(doc(db, `vendor_assessments/${ORG}-sparse-vendor-assessment`), {
        vendorId: 'victim-vendor',
      }),
    ),
  );

  await check('legacy sparse assessment child CANNOT attach a cross-tenant assessment on update', () =>
    assertFails(
      updateDoc(doc(db, `evidence/${ORG}-sparse-evidence`), {
        assessmentId: 'victim-asm',
      }),
    ),
  );

  await check('legacy sparse vendor child CAN attach a valid same-tenant vendor once', () =>
    assertSucceeds(
      updateDoc(doc(db, `vendor_assessments/${ORG}-sparse-vendor-assessment`), {
        vendorId: `${ORG}-v-owned`,
      }),
    ),
  );

  await check('legacy sparse assessment child CAN attach a valid same-tenant assessment once', () =>
    assertSucceeds(
      updateDoc(doc(db, `evidence/${ORG}-sparse-evidence`), {
        assessmentId: `${ORG}-asm-owned`,
      }),
    ),
  );

  await check('child vendor parent field CANNOT be empty when present', () =>
    assertFails(
      setDoc(doc(db, 'vendor_assessments/empty-parent-61'), {
        organizationId: ORG,
        vendorId: '',
      }),
    ),
  );

  await check('child assessment parent field CANNOT be non-string when present', () =>
    assertFails(
      setDoc(doc(db, 'evidence/non-string-parent-61'), {
        organizationId: ORG,
        assessmentId: 61,
      }),
    ),
  );

  await check('child evidence CANNOT be created for another tenant', () =>
    assertFails(
      setDoc(doc(db, 'evidence/forged-ev'), {
        organizationId: 'victim-org',
        assessmentId: 'victim-asm',
      }),
    ),
  );

  await check('child response CANNOT forge a parent assessment in another tenant', () =>
    assertFails(
      setDoc(doc(db, 'assessment_responses/forged-r'), {
        organizationId: ORG,
        assessmentId: 'victim-asm',
        answer: 'x',
      }),
    ),
  );

  await check('child assessment CANNOT bind a vendor owned by another tenant', () =>
    assertFails(
      setDoc(doc(db, 'assessments/forged-asm'), {
        organizationId: ORG,
        vendorId: 'victim-vendor',
      }),
    ),
  );

  await check('org member CAN create evidence bound to their own assessment', () =>
    assertSucceeds(
      setDoc(doc(db, 'evidence/own-ev'), {
        organizationId: ORG,
        assessmentId: `${ORG}-asm-owned`,
      }),
    ),
  );

  await check('already-enrolled user CANNOT create a second organization', () =>
    assertFails(
      setDoc(doc(db, 'organizations/second-org-61'), { name: 'Second org' }),
    ),
  );

  await check('admin CANNOT create an invite with a forged privileged role', () =>
    assertFails(
      setDoc(doc(db, 'org_invites/inv-forged-role'), {
        organizationId: ORG,
        email: 'forged@example.com',
        role: 'superadmin',
        status: 'pending',
        createdAt: '2026-09-18T00:00:00.000Z',
      }),
    ),
  );

  // #436 B4: invitations are created by the recorded server route only.
  await check('admin CANNOT create a member invite from a browser, even with an allowlisted role', () =>
    assertFails(
      setDoc(doc(db, 'org_invites/inv-ok-role'), {
        organizationId: ORG,
        email: 'ok61@example.com',
        role: 'member',
        status: 'pending',
        createdAt: '2026-09-18T00:00:00.000Z',
      }),
    ),
  );


  console.log('\nIssue #61 continuation: atomic founder enrollment:');

  await check('fresh user CANNOT reserve a nonexistent tenant with an orphan admin profile', () =>
    assertFails(setDoc(doc(attackerDb, 'users/attacker-fresh'), {
      organizationId: 'orphan-tenant-61', role: 'admin',
    })),
  );
  await check('fresh user CANNOT create an orphan organization', () =>
    assertFails(setDoc(doc(testEnv.authenticatedContext('orphan-founder-61').firestore(),
      'organizations/orphan-org-61'), { name: 'Orphan' })),
  );
  await check('founder batch CANNOT create multiple organizations', async () => {
    const fs = testEnv.authenticatedContext('multi-founder-61').firestore();
    const batch = writeBatch(fs);
    batch.set(doc(fs, 'users/multi-founder-61'), { organizationId: 'multi-org-a', role: 'admin' });
    batch.set(doc(fs, 'organizations/multi-org-a'), { name: 'A' });
    batch.set(doc(fs, 'organizations/multi-org-b'), { name: 'B' });
    await assertFails(batch.commit());
  });
  await check('founder batch CANNOT claim a different organization from the one created', async () => {
    const fs = testEnv.authenticatedContext('mismatch-founder-61').firestore();
    const batch = writeBatch(fs);
    batch.set(doc(fs, 'users/mismatch-founder-61'), { organizationId: 'mismatch-org-a', role: 'admin' });
    batch.set(doc(fs, 'organizations/mismatch-org-b'), { name: 'B' });
    await assertFails(batch.commit());
  });

  console.log('\nInvite email verification + billing-field integrity:');

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'org_invites/inv-unverified'), {
      email: 'victim-invitee@example.com',
      status: 'pending',
      organizationId: ORG,
      role: 'admin',
    });
  });
  const squatterDb = testEnv
    .authenticatedContext('squatter-1', { email: 'victim-invitee@example.com', email_verified: false })
    .firestore();
  const verifiedInviteeDb = testEnv
    .authenticatedContext('invitee-ok', { email: 'victim-invitee@example.com', email_verified: true })
    .firestore();

  // orgBootstrap.ts queries pending invites by email immediately after signup, before
  // the user can verify. That lookup must keep working or every password signup breaks.
  await check('UNVERIFIED new signup CAN run the pending-invite lookup query', () =>
    assertSucceeds(getDocs(query(
      collection(testEnv.authenticatedContext('fresh-unverified', { email: 'nobody-invited@example.com', email_verified: false }).firestore(), 'org_invites'),
      where('email', '==', 'nobody-invited@example.com'),
      where('status', '==', 'pending'),
    ))),
  );
  await check('UNVERIFIED account with an invitee email CANNOT join via the invite', () =>
    assertFails(
      setDoc(doc(squatterDb, 'users/squatter-1'), {
        organizationId: ORG,
        role: 'admin',
        inviteId: 'inv-unverified',
      }),
    ),
  );
  await check('VERIFIED invitee CAN read their invite', () =>
    assertSucceeds(getDoc(doc(verifiedInviteeDb, 'org_invites/inv-unverified'))),
  );

  await check('org admin CANNOT raise their own vendorCap', () =>
    assertFails(updateDoc(doc(db, 'organizations', ORG), { vendorCap: 10000 })),
  );
  await check('org admin CANNOT set their own planId', () =>
    assertFails(updateDoc(doc(db, 'organizations', ORG), { planId: 'gov' })),
  );
  await check('org admin CAN still update a non-billing field', () =>
    assertSucceeds(updateDoc(doc(db, 'organizations', ORG), { sampleSeedVersion: 2 })),
  );

  // Stripe webhook ordering cursor (server/lib/stripeWebhookIntegrity.ts). A client-written
  // future cursor would make every real webhook event look stale and freeze billing.
  for (const [field, value] of [
    ['stripeLastEventId', 'evt_zzzzzzzz_forged'],
    ['stripeLastEventCreated', 4102444800],
    ['stripeLastEventType', 'customer.subscription.deleted'],
  ]) {
    await check(`org admin CANNOT write the Stripe cursor field ${field}`, () =>
      assertFails(updateDoc(doc(db, 'organizations', ORG), { [field]: value })),
    );
  }
  await check('member CANNOT write the Stripe cursor on the org', () =>
    assertFails(updateDoc(doc(memberDb, 'organizations', ORG), {
      // Distinct value, so the write still changes the cursor even if an earlier case leaked.
      seatCount: 3, stripeLastEventCreated: 4102444801,
    })),
  );

  // users/{uid} billing mirror: the webhook resolves a customer by users.stripeCustomerId,
  // so a self-written value could hijack or jam another tenant's billing events.
  for (const [field, value] of [
    ['stripeCustomerId', 'cus_victim'],
    ['stripeSubscriptionId', 'sub_forged'],
    ['subscriptionStatus', 'active'],
    ['stripeLastEventId', 'evt_zzzzzzzz_forged'],
    ['stripeLastEventCreated', 4102444800],
    ['stripeLastEventType', 'checkout.session.completed'],
  ]) {
    await check(`user CANNOT write their own profile billing field ${field}`, () =>
      assertFails(updateDoc(doc(db, 'users', 'member-1'), { [field]: value })),
    );
  }
  await check('user CAN still update a normal profile field', () =>
    assertSucceeds(updateDoc(doc(db, 'users', 'member-1'), { displayName: 'Still Fine' })),
  );

  // Founder bootstrap must be an atomic batch (org + admin profile), so both cases use
  // the real shape; the paid-plan case would otherwise fail for the wrong reason.
  const founderBatch = (uid, orgId, org) => {
    const fs = testEnv.authenticatedContext(uid, { email: `${uid}@example.com` }).firestore();
    const batch = writeBatch(fs);
    batch.set(doc(fs, `organizations/${orgId}`), org);
    batch.set(doc(fs, `users/${uid}`), { organizationId: orgId, role: 'admin', email: `${uid}@example.com` });
    return batch.commit();
  };
  await check('founder CANNOT bootstrap an org on a paid plan', () =>
    assertFails(founderBatch('greedy-founder', 'greedy-org', {
      name: 'Greedy', planId: 'growth', vendorCap: 150, seatCap: 10, seatCount: 1, vendorCount: 0,
    })),
  );
  await check('founder CANNOT bootstrap an org with Stripe ids', () =>
    assertFails(founderBatch('stripe-founder', 'stripe-org', {
      name: 'Stripe', seatCount: 1, vendorCount: 0, stripeSubscriptionId: 'sub_forged',
    })),
  );
  await check('founder CANNOT bootstrap an org with a pre-set Stripe cursor', () =>
    assertFails(founderBatch('cursor-founder', 'cursor-org', {
      name: 'Cursor', planId: 'starter', vendorCap: 25, seatCap: 3,
      seatCount: 1, vendorCount: 0, subscriptionStatus: 'none',
      stripeLastEventCreated: 4102444800,
    })),
  );
  await check('founder CANNOT bootstrap a profile with Stripe billing fields', async () => {
    const fs = testEnv.authenticatedContext('profile-stripe-founder', { email: 'psf@example.com' }).firestore();
    const batch = writeBatch(fs);
    batch.set(doc(fs, 'organizations/psf-org'), {
      name: 'PSF', planId: 'starter', vendorCap: 25, seatCap: 3,
      seatCount: 1, vendorCount: 0, subscriptionStatus: 'none',
    });
    batch.set(doc(fs, 'users/profile-stripe-founder'), {
      organizationId: 'psf-org', role: 'admin', email: 'psf@example.com',
      stripeCustomerId: 'cus_victim',
    });
    await assertFails(batch.commit());
  });
  await check('founder CAN bootstrap a Starter org with Starter caps', () =>
    assertSucceeds(founderBatch('fine-founder', 'fine-org', {
      name: 'Fine', planId: 'starter', vendorCap: 25, seatCap: 3,
      seatCount: 1, vendorCount: 0, subscriptionStatus: 'none',
    })),
  );

  // #124 sign-up finding (2026-10-31): the exact orgBootstrap.ts founder payload, run
  // through the real sign-up sequence (unverified email/password token, invite lookup,
  // then the atomic batch). A second founder batch for the same uid, which is what
  // the AuthContext/signUpWithEmail race produced, must stay denied.
  console.log('\n#124 first-workspace sign-up (exact client payload):');
  const signupUid = 'signup-124';
  const signupEmail = 'signup-124@example.com';
  const signupDb = testEnv
    .authenticatedContext(signupUid, { email: signupEmail, email_verified: false })
    .firestore();
  const starterOrg = (name) => ({
    name,
    createdAt: new Date().toISOString(),
    autoCreated: true,
    dataRegion: 'us',
    planId: 'starter',
    vendorCount: 0,
    vendorCap: 25,
    seatCount: 1,
    seatCap: 3,
    subscriptionStatus: 'none',
  });
  const founderProfile = (orgId, displayName) => ({
    email: signupEmail,
    displayName,
    role: 'admin',
    organizationId: orgId,
    onboarded: true,
    createdAt: new Date().toISOString(),
  });
  const signupBatch = (orgId, displayName) => {
    const batch = writeBatch(signupDb);
    batch.set(doc(signupDb, `organizations/${orgId}`), starterOrg(`${displayName}'s Organization`));
    batch.set(doc(signupDb, `users/${signupUid}`), founderProfile(orgId, displayName));
    return batch.commit();
  };
  await check('new sign-up CAN run the pending-invite lookup exactly as orgBootstrap does', () =>
    assertSucceeds(getDocs(query(
      collection(signupDb, 'org_invites'),
      where('email', '==', signupEmail),
      where('status', '==', 'pending'),
    ))),
  );
  await check('new unverified sign-up CAN create its first workspace with the exact client payload', () =>
    assertSucceeds(signupBatch('signup-org-124-a', 'Dana Smith')),
  );
  await check('founder CAN read the new org and own profile right after sign-up', async () => {
    await assertSucceeds(getDoc(doc(signupDb, 'organizations/signup-org-124-a')));
    await assertSucceeds(getDoc(doc(signupDb, `users/${signupUid}`)));
  });
  await check('a second concurrent founder batch for the same uid is DENIED (no duplicate org)', () =>
    assertFails(signupBatch('signup-org-124-b', 'New User')),
  );
  await check('the denied race left no second organization behind', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const snap = await getDoc(doc(ctx.firestore(), 'organizations/signup-org-124-b'));
      if (snap.exists()) throw new Error('duplicate org was created');
      const profile = await getDoc(doc(ctx.firestore(), `users/${signupUid}`));
      if (profile.data()?.organizationId !== 'signup-org-124-a') throw new Error('profile moved tenant');
    });
  });
  await check('founder CANNOT move their profile to another tenant after sign-up', () =>
    assertFails(updateDoc(doc(signupDb, `users/${signupUid}`), { organizationId: ORG })),
  );
  await check('new founder CANNOT read another tenant\'s organization', () =>
    assertFails(getDoc(doc(signupDb, `organizations/${ORG}`))),
  );

  // #167/#209: vendor_invites is written only by the server (Admin SDK) in the same
  // transaction as the welcome mail queue entry and its vendor.invite_queued audit intent.
  const INVITE = 'vinv-209';
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), `vendor_invites/${INVITE}`), {
      organizationId: ORG, vendorId: 'v-209', email: 'vendor@example.com', invitedBy: 'member-1',
    });
  });
  await check('org admin CANNOT create a vendor_invites record from the browser', () =>
    assertFails(setDoc(doc(db, 'vendor_invites/forged-admin'), {
      organizationId: ORG, vendorId: 'v-209', email: 'vendor@example.com', invitedBy: 'member-1',
    })),
  );
  await check('org member CANNOT create a vendor_invites record from the browser', () =>
    assertFails(setDoc(doc(memberDb, 'vendor_invites/forged-member'), {
      organizationId: ORG, vendorId: 'v-209', email: 'vendor@example.com', invitedBy: 'member-2',
    })),
  );
  await check('cross-tenant user CANNOT create a vendor_invites record for another org', () =>
    assertFails(setDoc(doc(outsiderDb, 'vendor_invites/forged-outsider'), {
      organizationId: ORG, vendorId: 'v-209', email: 'vendor@example.com', invitedBy: 'outsider-1',
    })),
  );
  await check('same-tenant member CAN read a server-written vendor_invites record', () =>
    assertSucceeds(getDoc(doc(memberDb, `vendor_invites/${INVITE}`))),
  );
  await check('cross-tenant user CANNOT read another org vendor_invites record', () =>
    assertFails(getDoc(doc(outsiderDb, `vendor_invites/${INVITE}`))),
  );
  await check('org member CANNOT update a vendor_invites record', () =>
    assertFails(updateDoc(doc(memberDb, `vendor_invites/${INVITE}`), { email: 'attacker@example.com' })),
  );
  await check('org member (non-admin) CANNOT delete a vendor_invites record', () =>
    assertFails(deleteDoc(doc(memberDb, `vendor_invites/${INVITE}`))),
  );
  await check('cross-tenant admin CANNOT delete another org vendor_invites record', () =>
    assertFails(deleteDoc(doc(outsiderDb, `vendor_invites/${INVITE}`))),
  );
  await check('org admin CAN delete a vendor_invites record', () =>
    assertSucceeds(deleteDoc(doc(db, `vendor_invites/${INVITE}`))),
  );

  // #216: decidedByName is a server-written decision field like decidedBy.
  await check('org member CANNOT write decidedByName on an assessment via the browser', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS_T), { decidedByName: 'Forged Reviewer' })),
  );
  await check('org member CANNOT change the remediation due date of a decision', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS_T), { remediationDueAt: '2027-06-01T00:00:00.000Z' })));
  await check('org member CANNOT hide a remediation due date behind an allowed change', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS_T), { status: 'In Progress', remediationDueAt: '2027-06-01T00:00:00.000Z' })));
  for (const patch of [{ archivedAt: '2027-01-01' }, { archivedBy: 'x' }, { archiveReason: 'x' }, { createdAt: '2020-01-01' }]) {
    await check(`org member CANNOT set ${Object.keys(patch)[0]} on an assessment`, () =>
      assertFails(updateDoc(doc(db, 'assessments', ASSESS_T), patch)));
  }
  await check('org member CANNOT reinsert residualRiskLevel on an assessment', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS_T), { residualRiskLevel: 'Low' })),
  );
  await check('org member CANNOT reinsert remediationOwner on an assessment', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS_T), { remediationOwner: 'Forged Owner' })),
  );
  await check('org member CANNOT add a field the server does not keep', () =>
    assertFails(updateDoc(doc(db, 'assessments', ASSESS_T), { reviewerViewedAt: '2026-08-02T00:00:00.000Z' })),
  );

  // #210: a custom client must not convert its scoped portal token into an
  // organization identity; AuthContext's portal skip is not an authority check.
  const portalFounderUid = 'portal_bootstrap-negative';
  const portalFounderOrg = 'portal-bootstrap-negative-org';
  const portalFounder = testEnv.authenticatedContext(portalFounderUid, {
    portalAssessmentId: ASSESS_T,
  }).firestore();
  await check('portal token CANNOT atomically founder-bootstrap an admin organization', async () => {
    const batch = writeBatch(portalFounder);
    batch.set(doc(portalFounder, 'organizations', portalFounderOrg), {
      planId: 'starter', vendorCap: 25, seatCap: 3, subscriptionStatus: 'none',
      vendorCount: 0, seatCount: 1,
    });
    batch.set(doc(portalFounder, 'users', portalFounderUid), {
      organizationId: portalFounderOrg, role: 'admin',
    });
    await assertFails(batch.commit());
    await testEnv.withSecurityRulesDisabled(async ctx => {
      for (const path of [`organizations/${portalFounderOrg}`, `users/${portalFounderUid}`]) {
        if ((await getDoc(doc(ctx.firestore(), path))).exists()) {
          throw new Error('Rejected portal bootstrap left persisted documents');
        }
      }
    });
  });
  const legacyPortal = testEnv.authenticatedContext('portal_legacy-admin', {
    portalAssessmentId: ASSESS_T,
  }).firestore();
  await testEnv.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'users/portal_legacy-admin'), {
      organizationId: ORG, role: 'admin', seatCountApplied: true,
    });
    await setDoc(doc(ctx.firestore(), 'policies/portal-isolation-sensitive'), {
      organizationId: ORG, title: 'Internal tenant policy',
    });
    await setDoc(doc(ctx.firestore(), 'org_invites/portal-claim-invite'), {
      organizationId: ORG, role: 'member', status: 'pending', email: 'portal-invite@synthetic.example',
    });
  });
  await check('portal token with legacy admin profile CANNOT read organization metadata', () =>
    assertFails(getDoc(doc(legacyPortal, 'organizations', ORG))),
  );
  await check('portal token with legacy admin profile CANNOT read a reviewer record', () =>
    assertFails(getDoc(doc(legacyPortal, 'assessment_reviews', ASSESS_T))),
  );
  await check('portal token with legacy admin profile CANNOT read unrelated tenant policies', () =>
    assertFails(getDoc(doc(legacyPortal, 'policies/portal-isolation-sensitive'))),
  );
  await check('ordinary organization principal CAN still read the same tenant policy', () =>
    assertSucceeds(getDoc(doc(db, 'policies/portal-isolation-sensitive'))),
  );
  const invitedPortal = testEnv.authenticatedContext('portal_invited', {
    portalAssessmentId: ASSESS_T, email: 'portal-invite@synthetic.example', email_verified: true,
  }).firestore();
  await check('portal token CANNOT join an organization even with a matching verified invite', () =>
    assertFails(setDoc(doc(invitedPortal, 'users/portal_invited'), {
      organizationId: ORG, role: 'member', inviteId: 'portal-claim-invite', seatCountApplied: false,
    })),
  );
  await check('portal token CANNOT update its legacy organization profile', () =>
    assertFails(updateDoc(doc(legacyPortal, 'users/portal_legacy-admin'), { displayName: 'Forbidden' })),
  );
  await check('portal token with legacy admin profile CAN still read its scoped assessment', () =>
    assertSucceeds(getDoc(doc(legacyPortal, 'assessments', ASSESS_T))),
  );
  await check('portal token with legacy admin profile CANNOT mutate organization fields', () =>
    assertFails(updateDoc(doc(legacyPortal, 'organizations', ORG), { name: 'Forbidden' })),
  );

  // #124: a legacy reviewer field must never be disclosed by a whole-document
  // portal read. Server projection preserves the vendor flow without migration.
  for (const field of ['decisionNotes', 'decidedBy', 'decidedByName', 'residualRiskLevel', 'remediationOwner']) {
    const legacyId = `legacy-review-${field}`;
    await testEnv.withSecurityRulesDisabled(async ctx => {
      await setDoc(doc(ctx.firestore(), 'assessments', legacyId), {
        organizationId: ORG, status: 'Completed', portalOpen: false,
        [field]: 'internal reviewer value',
      });
    });
    const legacy = testEnv.authenticatedContext(`portal_${legacyId}`, { portalAssessmentId: legacyId }).firestore();
    await check(`portal CANNOT directly read a legacy document carrying ${field}`, () =>
      assertFails(getDoc(doc(legacy, 'assessments', legacyId))),
    );
  }
  await check('org reviewer CAN still read the original historical record', () =>
    assertSucceeds(getDoc(doc(db, 'assessments/legacy-review-decisionNotes'))),
  );
  await testEnv.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'assessments/legacy-editable'), {
      organizationId: ORG, status: 'In Progress', portalOpen: true,
      decisionNotes: 'internal', questions: [{ id: 'q1', required: true }],
      answers: {}, progressPct: 0,
    });
  });
  const legacyEditable = testEnv.authenticatedContext('portal_legacy-editable', {
    portalAssessmentId: 'legacy-editable',
  }).firestore();
  await check('legacy projected portal CAN still save its allowed answer fields', () =>
    assertSucceeds(updateDoc(doc(legacyEditable, 'assessments/legacy-editable'), { answers: { q1: 'Yes' } })),
  );

  console.log('\nRequester branding is frozen after create (Dec 9 scan finding):');

  const BRANDING = {
    requesterOrgName: 'Acme Cybersec',
    requesterLogoUrl: 'https://cdn.example.com/acme-logo.png',
  };
  const brandingBase = {
    organizationId: ORG,
    vendorId: 'v1',
    vendorName: 'Branding Co',
    answers: { q1: 'Yes' },
    comments: {},
    evidenceByQuestion: {},
  };
  const brandingStates = {
    'Draft (Not Started, pre-send)': { status: 'Not Started', portalOpen: false },
    Sent: {
      status: 'Sent',
      portalOpen: true,
      versionLocked: true,
      questions: [{ id: 'q1', question: 'Do you encrypt data at rest?' }],
      sentAt: '2026-08-01T00:00:00.000Z',
    },
    'approved Completed': {
      status: 'Completed',
      portalOpen: false,
      versionLocked: true,
      questions: [{ id: 'q1', question: 'Do you encrypt data at rest?' }],
      sentAt: '2026-08-01T00:00:00.000Z',
      decisionOutcome: 'approved',
      decidedAt: '2026-08-20T12:00:00.000Z',
      decidedBy: 'member-1',
    },
  };
  const roles = { member: memberDb, admin: db };

  for (const [label, state] of Object.entries(brandingStates)) {
    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const brandedId = `asm-branding-${slug}`;
    const unbrandedId = `asm-branding-none-${slug}`;
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `assessments/${brandedId}`), { ...brandingBase, ...state, ...BRANDING });
      await setDoc(doc(ctx.firestore(), `assessments/${unbrandedId}`), { ...brandingBase, ...state });
    });

    for (const [role, roleDb] of Object.entries(roles)) {
      await check(`${role} CANNOT change requesterOrgName on ${label}`, () =>
        assertFails(updateDoc(doc(roleDb, 'assessments', brandedId), { requesterOrgName: 'Forged Bank' })),
      );
      await check(`${role} CANNOT change requesterLogoUrl on ${label}`, () =>
        assertFails(updateDoc(doc(roleDb, 'assessments', brandedId), {
          requesterLogoUrl: 'https://attacker.example/logo.png',
        })),
      );
      await check(`${role} CANNOT delete requesterOrgName on ${label}`, () =>
        assertFails(updateDoc(doc(roleDb, 'assessments', brandedId), { requesterOrgName: deleteField() })),
      );
      await check(`${role} CANNOT delete requesterLogoUrl on ${label}`, () =>
        assertFails(updateDoc(doc(roleDb, 'assessments', brandedId), { requesterLogoUrl: deleteField() })),
      );
    }

    await check(`member CANNOT add requester branding where none exists on ${label}`, () =>
      assertFails(updateDoc(doc(memberDb, 'assessments', unbrandedId), { ...BRANDING })),
    );
    // After a terminal decision the assessment identity is frozen too (#302), so there
    // only a save that leaves branding (and identity) unchanged may succeed.
    const terminal = Boolean(state.decisionOutcome) && state.decisionOutcome !== 'remediate';
    if (terminal) {
      await check(`member CANNOT edit vendorName on ${label} (identity frozen, #302)`, () =>
        assertFails(updateDoc(doc(memberDb, 'assessments', brandedId), { vendorName: `Renamed ${label}` })),
      );
      await check(`member CAN save with requester branding unchanged on ${label}`, () =>
        assertSucceeds(updateDoc(doc(memberDb, 'assessments', brandedId), { ...BRANDING })),
      );
    } else {
      // The vendor name is set by the server at creation and cannot be changed
      // from a browser in any state (security review 2026-12, #360).
      await check(`member CANNOT edit vendorName on ${label} (set at creation)`, () =>
        assertFails(updateDoc(doc(memberDb, 'assessments', brandedId), { vendorName: `Renamed ${label}` })),
      );
      await check(`member CAN save with requester branding unchanged on ${label}`, () =>
        assertSucceeds(updateDoc(doc(memberDb, 'assessments', brandedId), { ...BRANDING })),
      );
    }
  }

  const brandingPortalId = 'asm-branding-sent';
  const brandingPortal = testEnv
    .authenticatedContext('portal-branding', { portalAssessmentId: brandingPortalId })
    .firestore();
  await check('portal session CANNOT change requester branding', () =>
    assertFails(updateDoc(doc(brandingPortal, 'assessments', brandingPortalId), {
      requesterOrgName: 'Forged Bank',
      requesterLogoUrl: 'https://attacker.example/logo.png',
    })),
  );
  await check('member still CANNOT change organizations name', () =>
    assertFails(updateDoc(doc(memberDb, 'organizations', ORG), { name: 'Forged Bank' })),
  );
  await check('member still CANNOT change organizations logoUrl', () =>
    assertFails(updateDoc(doc(memberDb, 'organizations', ORG), { logoUrl: 'https://attacker.example/logo.png' })),
  );

  console.log('\nNo-upload launch switch (system/uploads, Dec 13 launch checklist):');

  const UPL = 'asm-uploads-off';
  const UPL_EV = 'asm-uploads-off-existing';
  const existingEvidence = {
    q1: [{
      fileName: 'existing.pdf',
      contentType: 'application/pdf',
      sizeBytes: 8,
      storagePath: `portal/${UPL_EV}/existing.pdf`,
      uploadedAt: '2026-08-02T00:00:00.000Z',
      questionId: 'q1',
    }],
  };
  const newEvidence = (id) => ({
    q1: [{
      fileName: 'new.pdf',
      contentType: 'application/pdf',
      sizeBytes: 8,
      storagePath: `portal/${id}/new.pdf`,
      uploadedAt: '2026-12-13T00:00:00.000Z',
      questionId: 'q1',
    }],
  });
  const attachA = { fileName: 'a.pdf', storagePath: 'orgs/org1/vendors/v-upl/attachments/a.pdf' };
  const attachB = { fileName: 'b.pdf', storagePath: 'orgs/org1/vendors/v-upl/attachments/b.pdf' };
  const attachC = { fileName: 'c.pdf', storagePath: 'orgs/org1/vendors/v-upl/attachments/c.pdf' };
  const uplBase = {
    organizationId: ORG,
    vendorId: 'v1',
    vendorName: 'Uploads Co',
    status: 'In Progress',
    portalOpen: true,
    answers: { q1: 'Yes' },
    comments: {},
    versionLocked: true,
    sentAt: '2026-08-01T00:00:00.000Z',
  };
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await deleteDoc(doc(fs, 'system/uploads'));
    // Server-created assessments carry no evidenceByQuestion field.
    await setDoc(doc(fs, `assessments/${UPL}`), uplBase);
    await setDoc(doc(fs, `assessments/${UPL_EV}`), { ...uplBase, evidenceByQuestion: existingEvidence });
    await setDoc(doc(fs, 'vendors/v-upl'), {
      organizationId: ORG, name: 'Uploads Co', attachments: [attachA, attachB],
    });
  });
  const setUploadsSwitch = (data) =>
    testEnv.withSecurityRulesDisabled(async (ctx) => {
      const ref0 = doc(ctx.firestore(), 'system/uploads');
      if (data === null) await deleteDoc(ref0);
      else await setDoc(ref0, data);
    });
  const uplPortal = testEnv.authenticatedContext('portal-uploads', { portalAssessmentId: UPL }).firestore();
  const uplPortalEv = testEnv.authenticatedContext('portal-uploads-ev', { portalAssessmentId: UPL_EV }).firestore();
  const portalSave = (fs, id, evidence) =>
    updateDoc(doc(fs, 'assessments', id), {
      answers: { q1: 'Yes' },
      evidenceByQuestion: evidence,
      status: 'In Progress',
      updatedAt: '2026-12-13T12:00:00.000Z',
    });

  await check('org member CAN read the uploads switch', () =>
    assertSucceeds(getDoc(doc(memberDb, 'system', 'uploads'))),
  );
  await check('portal session CAN read the uploads switch', () =>
    assertSucceeds(getDoc(doc(uplPortal, 'system', 'uploads'))),
  );
  await check('signed-out caller CANNOT read the uploads switch', () =>
    assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), 'system', 'uploads'))),
  );
  await check('org admin CANNOT turn uploads on from the client', () =>
    assertFails(setDoc(doc(db, 'system', 'uploads'), { enabled: true })),
  );
  await check('org member CANNOT turn uploads on from the client', () =>
    assertFails(setDoc(doc(memberDb, 'system', 'uploads'), { enabled: true })),
  );
  await check('portal session CANNOT turn uploads on from the client', () =>
    assertFails(setDoc(doc(uplPortal, 'system', 'uploads'), { enabled: true })),
  );

  await check('uploads off: first portal autosave (empty evidence map) still works', () =>
    assertSucceeds(portalSave(uplPortal, UPL, {})),
  );
  await check('uploads off: portal autosave with stored evidence unchanged still works', () =>
    assertSucceeds(portalSave(uplPortalEv, UPL_EV, existingEvidence)),
  );
  await check('uploads off: portal session CANNOT attach a file reference', () =>
    assertFails(portalSave(uplPortal, UPL, newEvidence(UPL))),
  );
  await check('uploads off: portal session CANNOT add a reference next to existing evidence', () =>
    assertFails(portalSave(uplPortalEv, UPL_EV, {
      q1: [...existingEvidence.q1, ...newEvidence(UPL_EV).q1],
    })),
  );
  // #436 B8: the portal now saves one field per changed question, so two people
  // on one link do not overwrite each other. Same session, same four fields.
  const perQuestionSave = (fs, id, ...fields) =>
    updateDoc(
      doc(fs, 'assessments', id),
      'progressPct', 50, 'progress', 50, 'status', 'In Progress', 'updatedAt', '2026-12-26T12:00:00.000Z',
      ...fields,
    );
  await check('per-question portal save: one answer and its note are accepted', () =>
    assertSucceeds(perQuestionSave(uplPortal, UPL,
      new FieldPath('answers', 'q2'), 'No', new FieldPath('comments', 'q2'), 'Planned'))
  );
  await check('per-question portal save: the answer saved before is still there', async () => {
    const snap = await assertSucceeds(getDoc(doc(uplPortal, 'assessments', UPL)));
    const answers = snap.data().answers;
    if (answers.q1 !== 'Yes' || answers.q2 !== 'No') throw new Error(`answers were ${JSON.stringify(answers)}`);
  });
  await check('per-question portal save: a question id with a dot is one field, not a path', async () => {
    await assertSucceeds(perQuestionSave(uplPortal, UPL, new FieldPath('answers', 'soc2.cc6.1'), 'Yes'));
    const snap = await getDoc(doc(uplPortal, 'assessments', UPL));
    if (snap.data().answers['soc2.cc6.1'] !== 'Yes') throw new Error('dotted id was split');
  });
  await check('per-question portal save: clearing one answer leaves the others', async () => {
    await assertSucceeds(perQuestionSave(uplPortal, UPL, new FieldPath('answers', 'soc2.cc6.1'), deleteField()));
    const answers = (await getDoc(doc(uplPortal, 'assessments', UPL))).data().answers;
    if ('soc2.cc6.1' in answers || answers.q1 !== 'Yes' || answers.q2 !== 'No') {
      throw new Error(`answers were ${JSON.stringify(answers)}`);
    }
  });
  await check('per-question portal save: a session for another assessment is refused', () =>
    assertFails(perQuestionSave(uplPortal, UPL_EV, new FieldPath('answers', 'q2'), 'No'))
  );
  await check('per-question portal save: a signed-out caller is refused', () =>
    assertFails(perQuestionSave(testEnv.unauthenticatedContext().firestore(), UPL, new FieldPath('answers', 'q2'), 'Yes'))
  );
  await check('per-question portal save: CANNOT carry a decision along', () =>
    assertFails(perQuestionSave(uplPortal, UPL, new FieldPath('answers', 'q2'), 'Yes', 'decisionOutcome', 'approved'))
  );
  await check('per-question portal save: CANNOT reopen or close the portal', () =>
    assertFails(perQuestionSave(uplPortal, UPL, new FieldPath('answers', 'q2'), 'Yes', 'portalOpen', false))
  );
  await check('uploads off: per-question portal save CANNOT attach a file reference', () =>
    assertFails(perQuestionSave(uplPortal, UPL, new FieldPath('evidenceByQuestion', 'q1'), newEvidence(UPL).q1))
  );
  await check('uploads off: per-question portal save CANNOT add a reference next to existing evidence', () =>
    assertFails(perQuestionSave(uplPortalEv, UPL_EV,
      new FieldPath('evidenceByQuestion', 'q1'), [...existingEvidence.q1, ...newEvidence(UPL_EV).q1]))
  );
  await check('uploads off: org member CANNOT attach a file reference to an assessment', () =>
    assertFails(updateDoc(doc(memberDb, 'assessments', UPL), { evidenceByQuestion: newEvidence(UPL) })),
  );
  await check('uploads off: org admin CANNOT attach a file reference to an assessment', () =>
    assertFails(updateDoc(doc(db, 'assessments', UPL), { evidenceByQuestion: newEvidence(UPL) })),
  );
  await check('uploads off: org member CANNOT add a vendor attachment reference', () =>
    assertFails(updateDoc(doc(memberDb, 'vendors', 'v-upl'), { attachments: [attachA, attachB, attachC] })),
  );
  await check('uploads off: org member CANNOT swap a vendor attachment for a new one', () =>
    assertFails(updateDoc(doc(memberDb, 'vendors', 'v-upl'), { attachments: [attachA, attachC] })),
  );
  await check('uploads off: org member CAN still remove a vendor attachment', () =>
    assertSucceeds(updateDoc(doc(memberDb, 'vendors', 'v-upl'), { attachments: [attachA] })),
  );
  await check('uploads off: org member CAN still edit other vendor fields', () =>
    assertSucceeds(updateDoc(doc(memberDb, 'vendors', 'v-upl'), { category: 'Hosting' })),
  );

  // Dot's Dec 13 check: an open legacy assessment whose stored evidence row has a
  // field the projected portal view omits (server/lib/portalAssessmentView.ts keeps
  // only six). The portal loads evidence from that view, so a save that echoes the
  // evidence map sends shortened rows.
  const LEGACY_ROW = 'asm-uploads-off-legacy-row';
  const legacyRow = { ...existingEvidence.q1[0], storagePath: `portal/${LEGACY_ROW}/existing.pdf`, downloadUrl: 'https://legacy.example/token' };
  const { downloadUrl: _omitted, ...projectedRow } = legacyRow;
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), `assessments/${LEGACY_ROW}`), { ...uplBase, evidenceByQuestion: { q1: [legacyRow] } });
  });
  const legacyRowPortal = testEnv.authenticatedContext('portal-legacy-row', { portalAssessmentId: LEGACY_ROW }).firestore();
  await check('uploads off, legacy row: a save that echoes the projected (shortened) evidence is denied', () =>
    assertFails(portalSave(legacyRowPortal, LEGACY_ROW, { q1: [projectedRow] })),
  );
  await check('uploads off, legacy row: a save that leaves evidence out persists the changed answer', () =>
    assertSucceeds(updateDoc(doc(legacyRowPortal, 'assessments', LEGACY_ROW), {
      answers: { q1: 'Partially' },
      comments: { q1: 'MFA is enforced for admins only.' },
      status: 'In Progress',
      updatedAt: '2026-12-14T09:00:00.000Z',
    })),
  );
  await check('uploads off, legacy row: after reload the answer persisted and the stored row is intact', async () => {
    let stored;
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      stored = (await getDoc(doc(ctx.firestore(), `assessments/${LEGACY_ROW}`))).data();
    });
    if (stored.answers.q1 !== 'Partially') throw new Error(`answer not persisted: ${stored.answers.q1}`);
    if (stored.comments.q1 !== 'MFA is enforced for admins only.') throw new Error('comment not persisted');
    if (JSON.stringify(stored.evidenceByQuestion) !== JSON.stringify({ q1: [legacyRow] })) {
      throw new Error(`evidence changed: ${JSON.stringify(stored.evidenceByQuestion)}`);
    }
  });

  // #304 finding: clearing the evidence map must not lift the approval block that
  // a quarantined, failed, pending or unreadable stored entry causes.
  const CLEAR = 'asm-uploads-off-clear';
  const clearPortal = testEnv.authenticatedContext('portal-clear', { portalAssessmentId: CLEAR }).firestore();
  const seedClear = (fields) => testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), `assessments/${CLEAR}`), { ...uplBase, ...fields });
  });
  const twoRows = { q1: existingEvidence.q1, q2: newEvidence(CLEAR).q1 };
  for (const [who, fs] of [['portal session', clearPortal], ['org member', memberDb], ['org admin', db]]) {
    const write = (patch) => updateDoc(doc(fs, 'assessments', CLEAR), patch);
    await seedClear({ evidenceByQuestion: twoRows });
    await check(`uploads off: ${who} CANNOT clear stored evidence to an empty map`, () =>
      assertFails(write({ evidenceByQuestion: {} })),
    );
    await seedClear({ evidenceByQuestion: twoRows });
    await check(`uploads off: ${who} CANNOT delete the stored evidence field`, () =>
      assertFails(write({ evidenceByQuestion: deleteField() })),
    );
    await seedClear({ evidenceByQuestion: twoRows });
    await check(`uploads off: ${who} CANNOT drop one question's stored evidence`, () =>
      assertFails(write({ evidenceByQuestion: { q2: twoRows.q2 } })),
    );
    await seedClear({ evidenceByQuestion: { q1: [null] } });
    await check(`uploads off: ${who} CANNOT clear an unreadable stored entry`, () =>
      assertFails(write({ evidenceByQuestion: {} })),
    );
    // Only the portal session writes answers. An org browser sends an empty
    // map only when it rebuilds a questionnaire whose snapshot is empty.
    const isPortal = who === 'portal session';
    const emptyMapWrite = isPortal
      ? { evidenceByQuestion: {}, answers: { q1: 'No' } }
      : { evidenceByQuestion: {}, answers: {}, comments: {}, progressPct: 0, progress: 0 };
    const snapshot = isPortal ? {} : { questions: [] };
    await seedClear({ evidenceByQuestion: {}, ...snapshot });
    await check(`uploads off: ${who} CAN resend an already empty map`, () =>
      assertSucceeds(write(emptyMapWrite)),
    );
    await seedClear({ ...snapshot });
    await check(`uploads off: ${who} CAN send an empty map when none is stored`, () =>
      assertSucceeds(write(emptyMapWrite)),
    );
    if (!isPortal) {
      await seedClear({ ...snapshot });
      await check(`${who} CANNOT write an answer while rebuilding an empty questionnaire`, () =>
        assertFails(write({ evidenceByQuestion: {}, answers: { q1: 'Yes' }, progressPct: 0, progress: 0 })),
      );
      await seedClear({ ...snapshot });
      await check(`${who} CANNOT write an attestation while rebuilding an empty questionnaire`, () =>
        assertFails(write({ answers: {}, attestations: { accuracy: true, authority: true, attestedByName: 'Forged' } })),
      );
      await seedClear({ questions: [{ id: 'q1', question: 'MFA?', required: true }] });
      await check(`${who} CANNOT reset the answer maps when the questionnaire has questions`, () =>
        assertFails(write({ answers: {}, comments: {}, progressPct: 0, progress: 0 })),
      );
      const stamped = [{ id: 'q1', question: 'MFA?', required: true }];
      await seedClear({ questions: [], portalOpen: false });
      await check(`${who} CAN rebuild an empty questionnaire and open its portal`, () =>
        assertSucceeds(write({ questions: stamped, portalOpen: true, answers: {}, comments: {}, evidenceByQuestion: {}, progressPct: 0, progress: 0 })),
      );
      await seedClear({ questions: [], evidenceByQuestion: twoRows, answers: { q1: 'stray' } });
      await check(`uploads off: ${who} CAN rebuild an empty questionnaire that has stored evidence, leaving the evidence`, () =>
        assertSucceeds(write({ questions: stamped, answers: {}, comments: {}, progressPct: 0, progress: 0 })),
      );
      await seedClear({ questions: [], portalOpen: false });
      await check(`${who} CANNOT open the portal of an empty questionnaire without rebuilding it`, () =>
        assertFails(write({ portalOpen: true })),
      );
      await seedClear({ questions: stamped, portalOpen: false });
      await check(`${who} CANNOT open the portal of a questionnaire that has questions`, () =>
        assertFails(write({ portalOpen: true })),
      );
      await seedClear({ questions: stamped, versionLocked: true });
      await check(`${who} CANNOT unlock a questionnaire`, () =>
        assertFails(write({ versionLocked: false })),
      );
      await seedClear({ questions: stamped, versionLocked: false, answers: { q1: 'Yes' } });
      await check(`${who} CANNOT empty a questionnaire that has questions, even when it is unlocked`, () =>
        assertFails(write({ questions: [] })),
      );
      await check(`${who} CANNOT remove the questions field of a questionnaire that has questions`, () =>
        assertFails(write({ questions: deleteField() })),
      );
      await check(`${who} CANNOT lock or unlock a questionnaire by adding the flag`, () =>
        assertFails(write({ versionLocked: true })),
      );
      await check(`${who} CANNOT read a vendor's private link key`, () =>
        assertFails(getDoc(doc(fs, 'assessment_portal_links', CLEAR))),
      );
      await check(`${who} CANNOT write a vendor's private link key`, () =>
        assertFails(setDoc(doc(fs, 'assessment_portal_links', CLEAR), { organizationId: 'org1', key: 'x' })),
      );
    } else {
      await check('portal session CANNOT read its own private link key', () =>
        assertFails(getDoc(doc(fs, 'assessment_portal_links', CLEAR))),
      );
    }
  }

  // #304 finding: the impact page must save notes and remove a file for a vendor
  // whose stored rows carry fields the page does not keep.
  const IMPACT = 'v-upl-impact';
  const fullRow = (name) => ({
    fileName: name, contentType: 'application/pdf', sizeBytes: 8,
    storagePath: `orgs/org1/vendors/${IMPACT}/attachments/${name}`,
    uploadedAt: '2026-08-02T00:00:00.000Z', uploadedBy: 'Original Uploader',
  });
  const impactRows = [fullRow('a.pdf'), fullRow('b.pdf')];
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), `vendors/${IMPACT}`), {
      organizationId: ORG, name: 'Impact Co', attachments: impactRows,
    });
  });
  // #436 B4: the impact rating itself is saved by the recorded server route.
  await check('uploads off: org member CANNOT save impact notes from a browser', () =>
    assertFails(updateDoc(doc(memberDb, 'vendors', IMPACT), { impactNotes: 'Core workflow', impactLevel: 'High' })),
  );
  await check('uploads off: org member CANNOT rewrite who uploaded a stored attachment', () =>
    assertFails(updateDoc(doc(memberDb, 'vendors', IMPACT), {
      attachments: impactRows.map((row) => ({ ...row, uploadedBy: 'Someone Else' })),
    })),
  );
  await check('uploads off: org member CAN remove an attachment by keeping the other stored row', () =>
    assertSucceeds(updateDoc(doc(memberDb, 'vendors', IMPACT), { attachments: [impactRows[1]] })),
  );

  await setUploadsSwitch({ enabled: 'true' });
  await check('switch set to the string "true": portal session still CANNOT attach a reference', () =>
    assertFails(portalSave(uplPortal, UPL, newEvidence(UPL))),
  );

  await setUploadsSwitch({ enabled: true });
  await check('uploads on: portal session CAN attach a file reference (the denials came from the switch)', () =>
    assertSucceeds(portalSave(uplPortal, UPL, newEvidence(UPL))),
  );
  await check('uploads on: org member CAN add a vendor attachment reference', () =>
    assertSucceeds(updateDoc(doc(memberDb, 'vendors', 'v-upl'), { attachments: [attachA, attachC] })),
  );
  await setUploadsSwitch(null);

  console.log('\nAnswers-only approval basis is server-only (Dec 14):');
  const BASIS_OPEN = 'asm-basis-under-review';
  const BASIS_DONE = 'asm-basis-approved';
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await setDoc(doc(fs, `assessments/${BASIS_OPEN}`), { ...uplBase, status: 'Under Review', portalOpen: false });
    await setDoc(doc(fs, `assessments/${BASIS_DONE}`), {
      ...uplBase,
      status: 'Completed',
      portalOpen: false,
      decisionOutcome: 'approved',
      decidedAt: '2026-12-14T09:00:00.000Z',
      decidedBy: 'member-1',
      approvalBasis: 'answers_only',
    });
  });
  for (const [role, fs] of [['member', memberDb], ['admin', db]]) {
    await check(`${role} CANNOT stamp approvalBasis on an undecided assessment`, () =>
      assertFails(updateDoc(doc(fs, 'assessments', BASIS_OPEN), { approvalBasis: 'answers_only' })),
    );
    await check(`${role} CANNOT remove approvalBasis from an approved assessment`, () =>
      assertFails(updateDoc(doc(fs, 'assessments', BASIS_DONE), { approvalBasis: deleteField() })),
    );
  }
  await check('portal session CANNOT stamp approvalBasis', () =>
    assertFails(updateDoc(doc(uplPortal, 'assessments', UPL), { approvalBasis: 'answers_only' })),
  );

  // ---------------------------------------------------------------
  // Partner (MSP) workspaces, slice 1: partner_links and org_memberships.
  // The records are server-written only, readable by the people they concern,
  // and grant NO tenant data access (isOrgMember is unchanged).
  // ---------------------------------------------------------------
  console.log('\nPartner workspaces: link and membership records');
  const P_ORG = 'partnerOrg';
  const X_ORG = 'outsiderOrg';
  const LINK = `${P_ORG}_${ORG}`;
  const MEMBERSHIP = `pstaff_${ORG}`;
  const linkData = { partnerOrgId: P_ORG, clientOrgId: ORG, status: 'active' };
  const membershipData = { uid: 'pstaff', organizationId: ORG, partnerOrgId: P_ORG, role: 'member', status: 'active' };
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await setDoc(doc(fs, 'users/padmin'), { organizationId: P_ORG, role: 'admin' });
    await setDoc(doc(fs, 'users/pstaff'), { organizationId: P_ORG, role: 'member' });
    await setDoc(doc(fs, 'users/pstaff2'), { organizationId: P_ORG, role: 'member' });
    await setDoc(doc(fs, 'users/punclaimed'), { organizationId: P_ORG, role: 'admin', seatCountApplied: false });
    await setDoc(doc(fs, 'users/xadmin'), { organizationId: X_ORG, role: 'admin' });
    await setDoc(doc(fs, 'organizations/' + P_ORG), { name: 'Partner Co', seatCount: 3, vendorCount: 0 });
    await setDoc(doc(fs, 'organizations/' + X_ORG), { name: 'Outsider Co', seatCount: 1, vendorCount: 0 });
    await setDoc(doc(fs, 'partner_links', LINK), linkData);
    await setDoc(doc(fs, 'org_memberships', MEMBERSHIP), membershipData);
    await setDoc(doc(fs, 'vendors/pw-client-vendor'), { organizationId: ORG, name: 'Client vendor' });
  });
  const pAdmin = testEnv.authenticatedContext('padmin', { email: 'pa@example.com' }).firestore();
  const pStaff = testEnv.authenticatedContext('pstaff', { email: 'ps@example.com' }).firestore();
  const pStaff2 = testEnv.authenticatedContext('pstaff2', { email: 'ps2@example.com' }).firestore();
  const pUnclaimed = testEnv.authenticatedContext('punclaimed', { email: 'pu@example.com' }).firestore();
  const xAdmin = testEnv.authenticatedContext('xadmin', { email: 'x@example.com' }).firestore();
  const noProfile = testEnv.authenticatedContext('nobody', { email: 'n@example.com' }).firestore();
  const pwPortal = testEnv.authenticatedContext('pstaff', { portalAssessmentId: 'any-assessment' }).firestore();
  const anon = testEnv.unauthenticatedContext().firestore();
  const clientAdmin = db;
  const clientMember = testEnv.authenticatedContext('member-2', { email: 'm2@example.com' }).firestore();

  await check('client admin CAN read the partner link', () => assertSucceeds(getDoc(doc(clientAdmin, 'partner_links', LINK))));
  await check('partner admin CAN read the partner link', () => assertSucceeds(getDoc(doc(pAdmin, 'partner_links', LINK))));
  await check('client admin CAN list links for the own organization', () =>
    assertSucceeds(getDocs(query(collection(clientAdmin, 'partner_links'), where('clientOrgId', '==', ORG)))));
  await check('client member (not admin) CANNOT read the partner link', () => assertFails(getDoc(doc(clientMember, 'partner_links', LINK))));
  await check('partner staff (not admin) CANNOT read the partner link', () => assertFails(getDoc(doc(pStaff, 'partner_links', LINK))));
  await check('admin of an unrelated organization CANNOT read the partner link', () => assertFails(getDoc(doc(xAdmin, 'partner_links', LINK))));
  await check('unrelated admin CANNOT list links of another organization', () =>
    assertFails(getDocs(query(collection(xAdmin, 'partner_links'), where('clientOrgId', '==', ORG)))));
  await check('partner admin with an unclaimed seat CANNOT read the partner link', () => assertFails(getDoc(doc(pUnclaimed, 'partner_links', LINK))));
  await check('signed-in user without a profile CANNOT read the partner link', () => assertFails(getDoc(doc(noProfile, 'partner_links', LINK))));
  await check('anonymous CANNOT read the partner link', () => assertFails(getDoc(doc(anon, 'partner_links', LINK))));

  // A partner's program plan (server/lib/partner/partnerPlan.ts) is a server-only record:
  // no browser may read it or give its own company a plan.
  for (const [who, fs] of [['partner admin', pAdmin], ['client admin', clientAdmin], ['partner staff', pStaff], ['anonymous', anon]]) {
    await check(`${who} CANNOT read a partner plan record`, () => assertFails(getDoc(doc(fs, 'partner_plans', 'partner-plan-probe'))));
    await check(`${who} CANNOT write a partner plan record`, () =>
      assertFails(setDoc(doc(fs, 'partner_plans', 'partner-plan-probe'), { planId: 'elite', status: 'active' })));
  }

  await check('the named person CAN read the own membership', () => assertSucceeds(getDoc(doc(pStaff, 'org_memberships', MEMBERSHIP))));
  await check('client admin CAN read who has access', () => assertSucceeds(getDoc(doc(clientAdmin, 'org_memberships', MEMBERSHIP))));
  await check('client admin CAN list memberships of the own organization', () =>
    assertSucceeds(getDocs(query(collection(clientAdmin, 'org_memberships'), where('organizationId', '==', ORG)))));
  await check('partner admin CAN read the staff assignment', () => assertSucceeds(getDoc(doc(pAdmin, 'org_memberships', MEMBERSHIP))));
  await check('another partner staff member CANNOT read the membership', () => assertFails(getDoc(doc(pStaff2, 'org_memberships', MEMBERSHIP))));
  await check('client member (not admin) CANNOT read the membership', () => assertFails(getDoc(doc(clientMember, 'org_memberships', MEMBERSHIP))));
  await check('unrelated admin CANNOT read the membership', () => assertFails(getDoc(doc(xAdmin, 'org_memberships', MEMBERSHIP))));
  await check('unrelated admin CANNOT list memberships of another organization', () =>
    assertFails(getDocs(query(collection(xAdmin, 'org_memberships'), where('organizationId', '==', ORG)))));
  await check('portal session with the same uid CANNOT read the membership', () => assertFails(getDoc(doc(pwPortal, 'org_memberships', MEMBERSHIP))));
  await check('anonymous CANNOT read the membership', () => assertFails(getDoc(doc(anon, 'org_memberships', MEMBERSHIP))));

  // Cases a fresh review asked to pin (PR 355).
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    await setDoc(doc(fs, 'users/pmoved'), { organizationId: X_ORG, role: 'member' });
    await setDoc(doc(fs, 'org_memberships', `pmoved_${ORG}`), { ...membershipData, uid: 'pmoved' });
    await setDoc(doc(fs, 'org_memberships', `punclaimed_${ORG}`), { ...membershipData, uid: 'punclaimed' });
    await setDoc(doc(fs, 'org_memberships', `nobody_${ORG}`), { ...membershipData, uid: 'nobody' });
    await setDoc(doc(fs, 'users/cunclaimed'), { organizationId: ORG, role: 'admin', seatCountApplied: false });
  });
  const pMoved = testEnv.authenticatedContext('pmoved', { email: 'pm@example.com' }).firestore();
  const cUnclaimed = testEnv.authenticatedContext('cunclaimed', { email: 'cu@example.com' }).firestore();
  const adminPortal = testEnv.authenticatedContext('member-1', { portalAssessmentId: 'any-assessment' }).firestore();
  await check('a person who left the partner CANNOT read the leftover own membership', () =>
    assertFails(getDoc(doc(pMoved, 'org_memberships', `pmoved_${ORG}`))));
  await check('a person with an unclaimed seat CANNOT read the own membership', () =>
    assertFails(getDoc(doc(pUnclaimed, 'org_memberships', `punclaimed_${ORG}`))));
  await check('a signed-in user without a profile CANNOT read the own membership', () =>
    assertFails(getDoc(doc(noProfile, 'org_memberships', `nobody_${ORG}`))));
  await check('client admin with an unclaimed seat CANNOT read a membership', () =>
    assertFails(getDoc(doc(cUnclaimed, 'org_memberships', MEMBERSHIP))));
  await check('portal session on an admin uid CANNOT read the partner link', () =>
    assertFails(getDoc(doc(adminPortal, 'partner_links', LINK))));
  await check('portal session on an admin uid CANNOT list partner links', () =>
    assertFails(getDocs(query(collection(adminPortal, 'partner_links'), where('clientOrgId', '==', ORG)))));
  await check('portal session on an admin uid CANNOT list memberships', () =>
    assertFails(getDocs(query(collection(adminPortal, 'org_memberships'), where('organizationId', '==', ORG)))));
  for (const [who, fs] of [['client admin', clientAdmin], ['partner admin', pAdmin], ['partner staff', pStaff]]) {
    await check(`${who} CANNOT list all partner links unfiltered`, () => assertFails(getDocs(collection(fs, 'partner_links'))));
    await check(`${who} CANNOT list all memberships unfiltered`, () => assertFails(getDocs(collection(fs, 'org_memberships'))));
  }
  await check('client admin CANNOT list links by partner (would include other clients)', () =>
    assertFails(getDocs(query(collection(clientAdmin, 'partner_links'), where('partnerOrgId', '==', P_ORG)))));
  await check('the named person CAN list the own memberships by uid and partner', () =>
    assertSucceeds(getDocs(query(collection(pStaff, 'org_memberships'), where('uid', '==', 'pstaff'), where('partnerOrgId', '==', P_ORG)))));

  for (const [who, fs] of [
    ['client admin', clientAdmin], ['partner admin', pAdmin], ['partner staff', pStaff],
    ['unrelated admin', xAdmin], ['anonymous', anon],
  ]) {
    await check(`${who} CANNOT create a partner link`, () =>
      assertFails(setDoc(doc(fs, 'partner_links', `${X_ORG}_${ORG}`), { partnerOrgId: X_ORG, clientOrgId: ORG, status: 'active' })));
    await check(`${who} CANNOT change a partner link`, () =>
      assertFails(updateDoc(doc(fs, 'partner_links', LINK), { status: 'revoked' })));
    await check(`${who} CANNOT delete a partner link`, () => assertFails(deleteDoc(doc(fs, 'partner_links', LINK))));
    await check(`${who} CANNOT create a membership`, () =>
      assertFails(setDoc(doc(fs, 'org_memberships', `xadmin_${ORG}`), { ...membershipData, uid: 'xadmin', partnerOrgId: X_ORG })));
    await check(`${who} CANNOT change a membership`, () =>
      assertFails(updateDoc(doc(fs, 'org_memberships', MEMBERSHIP), { role: 'admin' })));
    await check(`${who} CANNOT delete a membership`, () => assertFails(deleteDoc(doc(fs, 'org_memberships', MEMBERSHIP))));
  }

  // The records exist and are active, and still open nothing in the client tenant.
  await check('partner staff with an active membership still CANNOT read a client vendor', () =>
    assertFails(getDoc(doc(pStaff, 'vendors/pw-client-vendor'))));
  await check('partner staff with an active membership still CANNOT list client vendors', () =>
    assertFails(getDocs(query(collection(pStaff, 'vendors'), where('organizationId', '==', ORG)))));
  await check('partner staff with an active membership still CANNOT read the client organization', () =>
    assertFails(getDoc(doc(pStaff, 'organizations', ORG))));
  await check('partner admin under an active link still CANNOT read a client vendor', () =>
    assertFails(getDoc(doc(pAdmin, 'vendors/pw-client-vendor'))));
  await check('partner staff still CANNOT write a client vendor', () =>
    assertFails(updateDoc(doc(pStaff, 'vendors/pw-client-vendor'), { name: 'changed' })));

  // ---------------------------------------------------------------
  // Partner (MSP) workspaces, slice 3: assigned partner staff work like a
  // team member on the client's vendors and assessments (owner decision
  // 20 Dec 2026), only while system/partner_access says enabled, the
  // membership AND the partner link are active, and the person is still a
  // settled member of the partner organization. Never billing, team,
  // settings or any other collection, and never an administrator's rights.
  // ---------------------------------------------------------------
  console.log('\nPartner workspaces: assigned staff in the client tenant (system/partner_access)');
  {
    const PV = 'vendors/pw-client-vendor';
    const PA = 'pw-client-assessment';
    const admin = (fn) => testEnv.withSecurityRulesDisabled((ctx) => fn(ctx.firestore()));
    await admin(async (fs) => {
      await setDoc(doc(fs, 'assessments', PA), {
        organizationId: ORG, vendorId: 'pw-client-vendor', vendorName: 'Client vendor', status: 'In Progress',
        portalOpen: true, answers: {}, comments: {}, versionLocked: true, sentAt: '2026-08-01T00:00:00.000Z',
        questions: [{ id: 'q1', question: 'MFA?', required: true }],
      });
      await setDoc(doc(fs, 'assessment_reviews', PA), { organizationId: ORG, reviewerNotes: 'internal' });
      await setDoc(doc(fs, 'vendor_triage/pw-client-vendor'), { organizationId: ORG, tier: 'High' });
      await setDoc(doc(fs, 'vendor_invites/pw-client-invite'), { organizationId: ORG, vendorId: 'pw-client-vendor' });
      await setDoc(doc(fs, 'risks/pw-client-risk'), { organizationId: ORG, title: 'Client risk' });
      await setDoc(doc(fs, 'policies/pw-client-policy'), { organizationId: ORG, title: 'Client policy' });
      await setDoc(doc(fs, 'evidence/pw-client-evidence'), { organizationId: ORG, name: 'file' });
      await setDoc(doc(fs, 'org_invites/pw-client-invite'), { organizationId: ORG, email: 'new@example.com', role: 'member' });
      await setDoc(doc(fs, 'vendors/pw-outsider-vendor'), { organizationId: X_ORG, name: 'Outsider vendor' });
      await setDoc(doc(fs, 'vendors/pw-partner-vendor'), { organizationId: P_ORG, name: 'Partner own vendor' });
      // A partner administrator who is also assigned to the client.
      await setDoc(doc(fs, 'users/padmin2'), { organizationId: P_ORG, role: 'admin' });
      await setDoc(doc(fs, 'org_memberships', `padmin2_${ORG}`), { ...membershipData, uid: 'padmin2' });
    });
    const pAdmin2 = testEnv.authenticatedContext('padmin2', { email: 'pa2@example.com' }).firestore();
    const setSwitch = (value) => admin((fs) => (value === null
      ? deleteDoc(doc(fs, 'system/partner_access'))
      : setDoc(doc(fs, 'system/partner_access'), value)));
    const readVendor = (fs) => getDoc(doc(fs, PV));
    const listVendors = (fs) => getDocs(query(collection(fs, 'vendors'), where('organizationId', '==', ORG)));
    const editVendor = (fs) => updateDoc(doc(fs, PV), { name: 'Client vendor' });
    const readAssessment = (fs) => getDoc(doc(fs, 'assessments', PA));
    const listAssessments = (fs) => getDocs(query(collection(fs, 'assessments'), where('organizationId', '==', ORG)));
    const editAssessment = (fs) => updateDoc(doc(fs, 'assessments', PA), { vendorName: 'Client vendor' });
    const everyPartnerAction = [
      ['read a client vendor', readVendor], ['list client vendors', listVendors], ['change a client vendor', editVendor],
      ['read a client assessment', readAssessment], ['list client assessments', listAssessments],
      ['save a client assessment', editAssessment],
      ['read the reviewer notes', (fs) => getDoc(doc(fs, 'assessment_reviews', PA))],
      ['read the vendor triage', (fs) => getDoc(doc(fs, 'vendor_triage/pw-client-vendor'))],
    ];

    // Switch states that must keep everything closed.
    for (const [label, value] of [
      ['missing', null], ['enabled false', { enabled: false }], ['enabled "true" (a string)', { enabled: 'true' }],
      ['without the field', { on: true }],
    ]) {
      await setSwitch(value);
      for (const [what, run] of everyPartnerAction) {
        await check(`switch ${label}: assigned partner staff CANNOT ${what}`, () => assertFails(run(pStaff)));
      }
    }
    await check('nobody but the server can write the partner access switch', async () => {
      for (const fs of [pStaff, pAdmin, clientAdmin, xAdmin, anon]) {
        await assertFails(setDoc(doc(fs, 'system/partner_access'), { enabled: true }));
      }
    });

    await setSwitch({ enabled: true });
    for (const [what, run] of everyPartnerAction) {
      await check(`switch on: assigned partner staff CAN ${what}`, () => assertSucceeds(run(pStaff)));
    }
    await check('switch on: the client member and admin keep their own access', async () => {
      await assertSucceeds(readVendor(clientMember));
      await assertSucceeds(editVendor(clientAdmin));
      await assertSucceeds(editAssessment(clientMember));
    });
    await check('switch on: partner staff keep access to their own organization', () =>
      assertSucceeds(getDoc(doc(pStaff, 'vendors/pw-partner-vendor'))));
    await check('switch on: the client member CANNOT read the partner organization\'s vendor (access is one way)', () =>
      assertFails(getDoc(doc(clientMember, 'vendors/pw-partner-vendor'))));

    // People without a valid assignment.
    for (const [who, fs] of [
      ['partner admin without an assignment', pAdmin], ['partner staff without an assignment', pStaff2],
      ['admin of an unrelated organization', xAdmin], ['signed-in user without a profile', noProfile],
      ['portal session on the assigned uid', pwPortal], ['anonymous', anon],
    ]) {
      for (const [what, run] of everyPartnerAction) {
        await check(`switch on: ${who} CANNOT ${what}`, () => assertFails(run(fs)));
      }
    }
    await check('switch on: assigned partner staff CANNOT read a vendor of an unrelated organization', () =>
      assertFails(getDoc(doc(pStaff, 'vendors/pw-outsider-vendor'))));
    await check('switch on: assigned partner staff CANNOT list vendors without naming the organization', () =>
      assertFails(getDocs(collection(pStaff, 'vendors'))));
    await check('switch on: assigned partner staff CANNOT list vendors of an unrelated organization', () =>
      assertFails(getDocs(query(collection(pStaff, 'vendors'), where('organizationId', '==', X_ORG)))));

    // Member-like, never more: the limits a client member has also bind partner staff.
    await check('partner staff CANNOT move a client vendor to another organization', () =>
      assertFails(updateDoc(doc(pStaff, PV), { organizationId: P_ORG })));
    // #409 point 19: the server writes "<name> (partner staff)" as the owner of a vendor
    // that partner staff add. They cannot rewrite or drop that name from a browser,
    // alone or inside another allowed change. A client member still can.
    await admin((fs) => updateDoc(doc(fs, PV), { ownerName: 'Pat Partner (partner staff)' }));
    await check('partner staff CANNOT change the owner name on a client vendor', () =>
      assertFails(updateDoc(doc(pStaff, PV), { ownerName: 'Casey Client' })));
    await check('partner staff CANNOT change the owner name inside another allowed change', () =>
      assertFails(updateDoc(doc(pStaff, PV), { ownerName: 'Casey Client', category: 'Hosting' })));
    await check('partner staff CANNOT remove the owner name from a client vendor', () =>
      assertFails(updateDoc(doc(pStaff, PV), { ownerName: deleteField() })));
    await check('partner staff CAN still change another vendor field (category)', () =>
      assertSucceeds(updateDoc(doc(pStaff, PV), { category: 'Hosting' })));
    await admin((fs) => updateDoc(doc(fs, PV), { riskScore: 80 }));
    for (const patch of [{ riskScore: 1 }, { trustScore: 99 }, { riskScore: deleteField() }, { category: 'Hosting 2', riskScore: 1 }]) {
      await check(`partner staff CANNOT change a client vendor's scores (${Object.keys(patch).join(' + ')})`, () =>
        assertFails(updateDoc(doc(pStaff, PV), patch)));
    }
    await check('client member CAN still change the owner name on its own vendor', () =>
      assertSucceeds(updateDoc(doc(clientMember, PV), { ownerName: 'Casey Client' })));
    await check('partner staff CANNOT move a client assessment to another organization', () =>
      assertFails(updateDoc(doc(pStaff, 'assessments', PA), { organizationId: P_ORG })));
    await check('partner staff CANNOT write a decision or completion onto a client assessment', async () => {
      await assertFails(updateDoc(doc(pStaff, 'assessments', PA), { completedAt: '2026-12-20T00:00:00.000Z' }));
      await assertFails(updateDoc(doc(pStaff, 'assessments', PA), { decisionOutcome: 'approve', decidedAt: '2026-12-20T00:00:00.000Z' }));
      await assertFails(updateDoc(doc(pStaff, 'assessments', PA), { remediationDueAt: '2027-06-01T00:00:00.000Z' }));
      await assertFails(updateDoc(doc(pStaff, 'assessments', PA), { answers: { q1: 'Yes' } }));
    });
    await check('partner staff CANNOT create a client vendor or assessment from the browser', async () => {
      await assertFails(setDoc(doc(pStaff, 'vendors/pw-new'), { organizationId: ORG, name: 'New' }));
      await assertFails(setDoc(doc(pStaff, 'assessments/pw-new'), { organizationId: ORG, vendorId: 'pw-client-vendor', status: 'Draft' }));
    });
    for (const [who, fs] of [['partner staff', pStaff], ['an assigned partner ADMIN', pAdmin2]]) {
      await check(`${who} CANNOT delete a client vendor`, () => assertFails(deleteDoc(doc(fs, PV))));
      await check(`${who} CANNOT delete a client assessment`, () => assertFails(deleteDoc(doc(fs, 'assessments', PA))));
      await check(`${who} CANNOT delete a client vendor invite`, () => assertFails(deleteDoc(doc(fs, 'vendor_invites/pw-client-invite'))));
      await check(`${who} CANNOT write reviewer notes or triage`, async () => {
        await assertFails(setDoc(doc(fs, 'assessment_reviews', PA), { organizationId: ORG, reviewerNotes: 'x' }));
        await assertFails(setDoc(doc(fs, 'vendor_triage/pw-client-vendor'), { organizationId: ORG, tier: 'Low' }));
      });
      // Billing, team and settings stay closed, and so does every other collection.
      await check(`${who} CANNOT read the client organization record (plan, seats, billing)`, () =>
        assertFails(getDoc(doc(fs, 'organizations', ORG))));
      await check(`${who} CANNOT change the client organization record`, () =>
        assertFails(updateDoc(doc(fs, 'organizations', ORG), { name: 'changed' })));
      await check(`${who} CANNOT read a client team member`, () => assertFails(getDoc(doc(fs, 'users/member-2'))));
      await check(`${who} CANNOT list the client team`, () =>
        assertFails(getDocs(query(collection(fs, 'users'), where('organizationId', '==', ORG)))));
      await check(`${who} CANNOT read or create client team invites`, async () => {
        await assertFails(getDoc(doc(fs, 'org_invites/pw-client-invite')));
        await assertFails(setDoc(doc(fs, 'org_invites/pw-x'), { organizationId: ORG, email: 'x@example.com', role: 'admin' }));
      });
      for (const path of ['risks/pw-client-risk', 'policies/pw-client-policy', 'evidence/pw-client-evidence', 'vendor_invites/pw-client-invite']) {
        await check(`${who} CANNOT read ${path.split('/')[0]} of the client`, () => assertFails(getDoc(doc(fs, path))));
      }
      await check(`${who} CANNOT create a risk in the client tenant`, () =>
        assertFails(setDoc(doc(fs, 'risks/pw-new-risk'), { organizationId: ORG, title: 'x' })));
      await check(`${who} CANNOT read the audit journal`, () => assertFails(getDoc(doc(fs, 'audit_material_intents/any'))));
    }
    await check('an assigned partner ADMIN CAN read and save like a member', async () => {
      await assertSucceeds(readVendor(pAdmin2));
      await assertSucceeds(editAssessment(pAdmin2));
    });
    await check('assigned partner staff (not admin) still CANNOT read the partner link', () =>
      assertFails(getDoc(doc(pStaff, 'partner_links', LINK))));

    // Every way an assignment stops being valid closes the door at once.
    const membershipRef = (fs) => doc(fs, 'org_memberships', MEMBERSHIP);
    const linkRef = (fs) => doc(fs, 'partner_links', LINK);
    const closed = async (label, breakIt, restore) => {
      await admin(breakIt);
      for (const [what, run] of everyPartnerAction) {
        await check(`${label}: partner staff CANNOT ${what}`, () => assertFails(run(pStaff)));
      }
      await admin(restore);
    };
    const restoreMembership = (fs) => setDoc(membershipRef(fs), membershipData);
    const restoreLink = (fs) => setDoc(linkRef(fs), linkData);
    await closed('membership removed', (fs) => setDoc(membershipRef(fs), { ...membershipData, status: 'removed' }), restoreMembership);
    await closed('membership without a status', (fs) => setDoc(membershipRef(fs), { uid: 'pstaff', organizationId: ORG, partnerOrgId: P_ORG, role: 'member' }), restoreMembership);
    await closed('membership deleted', (fs) => deleteDoc(membershipRef(fs)), restoreMembership);
    await closed('membership names another person', (fs) => setDoc(membershipRef(fs), { ...membershipData, uid: 'pstaff2' }), restoreMembership);
    await closed('membership names another client', (fs) => setDoc(membershipRef(fs), { ...membershipData, organizationId: X_ORG }), restoreMembership);
    await closed('membership names another partner', (fs) => setDoc(membershipRef(fs), { ...membershipData, partnerOrgId: X_ORG }), restoreMembership);
    await closed('membership with an unknown role', (fs) => setDoc(membershipRef(fs), { ...membershipData, role: 'admin' }), restoreMembership);
    await closed('partner link removed', (fs) => setDoc(linkRef(fs), { ...linkData, status: 'removed' }), restoreLink);
    // A client's request the partner has not confirmed, or has declined, opens nothing,
    // even with an active membership record in place.
    await closed('partner link pending (not confirmed by the partner)', (fs) => setDoc(linkRef(fs), { ...linkData, status: 'pending' }), restoreLink);
    await closed('partner link declined by the partner', (fs) => setDoc(linkRef(fs), { ...linkData, status: 'declined', declinedFrom: 'active' }), restoreLink);
    await closed('partner link deleted', (fs) => deleteDoc(linkRef(fs)), restoreLink);
    await closed('partner link names another client', (fs) => setDoc(linkRef(fs), { ...linkData, clientOrgId: X_ORG }), restoreLink);
    await closed('partner link names another partner', (fs) => setDoc(linkRef(fs), { ...linkData, partnerOrgId: X_ORG }), restoreLink);
    await closed('person moved to another organization',
      (fs) => setDoc(doc(fs, 'users/pstaff'), { organizationId: X_ORG, role: 'member' }),
      (fs) => setDoc(doc(fs, 'users/pstaff'), { organizationId: P_ORG, role: 'member' }));
    await closed('person with an unclaimed seat',
      (fs) => setDoc(doc(fs, 'users/pstaff'), { organizationId: P_ORG, role: 'member', seatCountApplied: false }),
      (fs) => setDoc(doc(fs, 'users/pstaff'), { organizationId: P_ORG, role: 'member' }));
    await closed('person without a profile', (fs) => deleteDoc(doc(fs, 'users/pstaff')),
      (fs) => setDoc(doc(fs, 'users/pstaff'), { organizationId: P_ORG, role: 'member' }));
    await check('after every record is restored, partner staff CAN read the client vendor again', () =>
      assertSucceeds(readVendor(pStaff)));

    // Organization ids may contain "_", so two different pairs can share a
    // document id: (home "pw_a", client "b") and (home "pw", client "a_b")
    // both give partner_links/pw_a_b. The fields inside the records decide.
    await admin(async (fs) => {
      await setDoc(doc(fs, 'users/pw-under'), { organizationId: 'pw', role: 'member' });
      await setDoc(doc(fs, 'vendors/pw-under-vendor'), { organizationId: 'a_b', name: 'Underscore client vendor' });
      await setDoc(doc(fs, 'partner_links/pw_a_b'), { partnerOrgId: 'pw_a', clientOrgId: 'b', status: 'active' });
      await setDoc(doc(fs, 'org_memberships/pw-under_a_b'), { uid: 'pw-under', organizationId: 'a_b', partnerOrgId: 'pw', role: 'member', status: 'active' });
    });
    const pUnder = testEnv.authenticatedContext('pw-under', { email: 'under@example.com' }).firestore();
    await check('a link stored under the same id for ANOTHER pair does not open the client', () =>
      assertFails(getDoc(doc(pUnder, 'vendors/pw-under-vendor'))));
    await admin((fs) => setDoc(doc(fs, 'partner_links/pw_a_b'), { partnerOrgId: 'pw', clientOrgId: 'a_b', status: 'active' }));
    await check('the link for the right pair under that id does open the client', () =>
      assertSucceeds(getDoc(doc(pUnder, 'vendors/pw-under-vendor'))));

    // The longest path through the heaviest rule: rebuilding a questionnaire
    // whose snapshot is empty stamps the questions and opens the portal.
    await admin((fs) => setDoc(doc(fs, 'assessments/pw-empty-snapshot'), {
      organizationId: ORG, vendorId: 'pw-client-vendor', vendorName: 'Client vendor', status: 'Draft',
      portalOpen: false, answers: {}, comments: {}, questions: [],
    }));
    const rebuild = (fs) => updateDoc(doc(fs, 'assessments/pw-empty-snapshot'), {
      questions: [{ id: 'q1', question: 'MFA?', required: true }], portalOpen: true,
    });
    await check('partner staff CAN rebuild an empty questionnaire snapshot like a member', () => assertSucceeds(rebuild(pStaff)));
    await admin((fs) => updateDoc(doc(fs, 'assessments/pw-empty-snapshot'), { questions: [], portalOpen: false }));
    await check('the client member CAN still rebuild an empty questionnaire snapshot', () => assertSucceeds(rebuild(clientMember)));
    // The same with uploads on and stale values to reset: the most the rules ever evaluate.
    for (const [who, fs] of [['partner staff', pStaff], ['the client admin', clientAdmin]]) {
      await admin(async (sfs) => {
        await setDoc(doc(sfs, 'system/uploads'), { enabled: true });
        await updateDoc(doc(sfs, 'assessments/pw-empty-snapshot'), {
          questions: [], portalOpen: false, answers: { q1: 'old' }, comments: { q1: 'old' }, progressPct: 5, progress: 5,
          evidenceByQuestion: { q1: [{ name: 'old.pdf' }] },
        });
      });
      const patch = {
        questions: [{ id: 'q1', question: 'MFA?', required: true }], frameworkPackIds: ['soc2-v2'], questionBankVersion: 'v2',
        questionCount: 1, progressPct: 0, progress: 0, portalOpen: true, answers: {}, comments: {}, evidenceByQuestion: {},
        recoveredAt: '2026-12-30T00:00:00.000Z', recoveredFrom: 'empty_snapshot',
      };
      for (const [what, bad] of [
        ['and keep an old comment', { comments: { q1: 'old' } }], ['and keep progress', { progressPct: 5 }],
        ['and keep the older progress field', { progress: 5 }],
        ['and write a file reference', { evidenceByQuestion: { q1: [{ name: 'new.pdf' }] } }],
        ['and close the portal', { portalOpen: null }], ['and open the portal without questions', { questions: [] }],
      ]) {
        await check(`uploads on: ${who} CANNOT rebuild an empty questionnaire ${what}`, () =>
          assertFails(updateDoc(doc(fs, 'assessments/pw-empty-snapshot'), { ...patch, ...bad })));
      }
      await admin((sfs) => setDoc(doc(sfs, 'system/uploads'), { enabled: false }));
      await check(`uploads off: ${who} CANNOT clear stored files while rebuilding an empty questionnaire`, () =>
        assertFails(updateDoc(doc(fs, 'assessments/pw-empty-snapshot'), patch)));
      await admin((sfs) => setDoc(doc(sfs, 'system/uploads'), { enabled: true }));
      for (const [what, bad] of [
        ['after a final decision', { decisionOutcome: 'rejected' }], ['once it was submitted', { submittedSnapshot: { answers: {} } }],
        ['while it is under review', { status: 'Under Review' }], ['that has no status', { status: deleteField() }],
      ]) {
        await admin((sfs) => updateDoc(doc(sfs, 'assessments/pw-empty-snapshot'), bad));
        await check(`uploads on: ${who} CANNOT rebuild an empty questionnaire ${what}`, () =>
          assertFails(updateDoc(doc(fs, 'assessments/pw-empty-snapshot'), patch)));
        await admin((sfs) => updateDoc(doc(sfs, 'assessments/pw-empty-snapshot'), {
          decisionOutcome: deleteField(), submittedSnapshot: deleteField(), status: 'Draft',
        }));
      }
      await check(`uploads on: ${who} CAN rebuild an empty questionnaire and reset its old values`, () =>
        assertSucceeds(updateDoc(doc(fs, 'assessments/pw-empty-snapshot'), patch)));
    }
    await admin((sfs) => deleteDoc(doc(sfs, 'system/uploads')));

    // Every field of an assessment belongs to the server or to the vendor.
    // The one thing an organization browser writes is the rebuild of a
    // questionnaire whose question snapshot is empty. This goes through every
    // stored field, and one nobody uses yet, in each state and for each role.
    {
      const FULL = 'pw-every-field';
      const at = '2026-08-01T00:00:00.000Z';
      const full = {
        organizationId: ORG, vendorId: 'pw-client-vendor', vendorName: 'Client vendor', inviteEmail: 'real@vendor.test',
        frameworks: ['soc2'], frameworkPackIds: ['soc2-v1'], frameworkName: 'SOC 2', questionBankVersion: 'v1',
        questionCount: 1, sourceQuestionCount: 1, questions: [{ id: 'q1', question: 'MFA?', required: true }],
        customQuestionnaires: [{ id: 'cq_1', name: 'Own', questionCount: 1 }], customQuestionnairesVersion: 1,
        versionLocked: true, allowAnswerReuse: true, triageTier: 'Tier 1', reviewCadence: 'annual',
        reminderScheduleId: 'standard', reminderSchedule: { days: [7] }, lastReminderKind: 'k', lastReminderAt: at,
        lastReminderRevision: 1, vendorMailHeld: 'x', submittedNoticeFor: at, decisionNoticeFor: at,
        requesterOrgName: 'Org', requesterLogoUrl: '/logo.png', portalLinkProtected: true, portalLinkVersion: 0,
        status: 'Sent', portalOpen: true, createdAt: at, sentAt: at, updatedAt: at,
        dueAt: at, dueDate: '2026-08-01', dueRevision: 1, dueDateChangedAt: at, dueDateChangedBy: 'x',
        answers: { q1: 'No' }, comments: { q1: 'c' }, evidenceByQuestion: {}, evidenceTrustByStoragePath: {},
        attestations: { accuracy: true }, answerProposals: {}, confirmedAnswerIds: [], progressPct: 50, progress: 50,
        rebaselinedAt: at, unmatchedAnswersOnRebaseline: [], recoveredAt: at, recoveredFrom: 'x',
      };
      const submitted = { status: 'Under Review', portalOpen: false, submittedAt: at, completedAt: at, submittedSnapshot: { answers: { q1: 'No' } } };
      const decided = {
        ...submitted, status: 'Completed', decisionOutcome: 'approved', decisionNotes: 'n', decidedAt: at, decidedBy: 'x',
        decidedByName: 'X', residualRiskLevel: 'High', remediationOwner: 'x', remediationDueAt: at, approvalBasis: 'x',
        correctionReopenedAt: at, correctionReopenedBy: 'x', correctionReason: 'x',
        archivedAt: at, archivedBy: 'x', archiveReason: 'x',
      };
      const emptied = { questions: [], answers: {}, comments: {}, attestations: {}, progressPct: 0, progress: 0, portalOpen: false };
      const states = { sent: {}, submitted, decided, 'decided, empty questionnaire': { ...decided, questions: [], answers: {}, comments: {}, progressPct: 0, progress: 0 } };
      const fields = [...new Set([...Object.keys(full), ...Object.keys(decided), 'aFieldNobodyUses'])];
      const rebuild = {
        questions: [{ id: 'q1', question: 'MFA?', required: true }], frameworkPackIds: ['soc2-v2'], questionBankVersion: 'v2',
        questionCount: 2, progressPct: 0, progress: 0, portalOpen: true, answers: {}, comments: {}, evidenceByQuestion: {},
        recoveredAt: '2026-12-30T00:00:00.000Z', recoveredFrom: 'empty_snapshot',
      };
      const seedFull = (extra) => admin((fs) => setDoc(doc(fs, 'assessments', FULL), { ...full, ...extra }));
      // Returns the writes that went through; a refused write changes nothing,
      // so the record is seeded again only after one that was accepted.
      const accepted = async (fs, state, patches) => {
        const through = [];
        for (const [name, patch] of patches) {
          try { await updateDoc(doc(fs, 'assessments', FULL), patch); } catch (err) {
            if (!/permission|evaluation error|false for/i.test(String(err?.message))) throw err;
            continue;
          }
          through.push(name);
          await seedFull(state);
        }
        return through;
      };
      const expectNone = (through) => { if (through.length) throw new Error(`accepted: ${through.join(', ')}`); };
      for (const [who, fs] of [['client member', clientMember], ['client admin', clientAdmin], ['partner staff', pStaff]]) {
        for (const [label, state] of Object.entries(states)) {
          await seedFull(state);
          await check(`every field (${label}): ${who} CANNOT change or remove one`, async () => expectNone(await accepted(fs, state, [
            ...fields.map((f) => [`change ${f}`, { [f]: 'changed from a browser' }]),
            ...fields.filter((f) => f in { ...full, ...state }).map((f) => [`remove ${f}`, { [f]: deleteField() }]),
          ])));
          await check(`every field (${label}): ${who} CAN save without changing anything`, () =>
            assertSucceeds(updateDoc(doc(fs, 'assessments', FULL), { vendorName: 'Client vendor' })));
        }
        await seedFull(emptied);
        await check(`every field (empty questionnaire): ${who} CANNOT change another field together with the rebuild`, async () =>
          expectNone(await accepted(fs, emptied, fields.filter((f) => !(f in rebuild))
            .map((f) => [f, { ...rebuild, [f]: 'changed from a browser' }]))));
        await check(`every field (empty questionnaire): ${who} CAN rebuild it exactly as the page does`, () =>
          assertSucceeds(updateDoc(doc(fs, 'assessments', FULL), rebuild)));
      }
    }

    await setSwitch(null);
    await check('switch removed again: partner staff CANNOT read the client vendor', () => assertFails(readVendor(pStaff)));
  }

  // Private link version (#360 follow-up): after an administrator re-addresses
  // the vendor's link, a session opened with the earlier link loses the
  // assessment at once.
  {
    const LV = 'asm-link-version';
    const seedLv = (fields) => testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `assessments/${LV}`), {
        organizationId: ORG, vendorId: 'v1', vendorName: 'Link Co', status: 'In Progress', portalOpen: true,
        answers: {}, comments: {}, versionLocked: true, sentAt: '2026-08-01T00:00:00.000Z',
        questions: [{ id: 'q1', question: 'MFA?', required: true }], ...fields,
      });
    });
    const v0 = testEnv.authenticatedContext('portal_lv', { portalAssessmentId: LV }).firestore();
    const v1 = testEnv.authenticatedContext('portal_lv', { portalAssessmentId: LV, portalLinkVersion: 1 }).firestore();
    const v2 = testEnv.authenticatedContext('portal_lv', { portalAssessmentId: LV, portalLinkVersion: 2 }).firestore();
    const answer = (fs) => updateDoc(doc(fs, 'assessments', LV), { answers: { q1: 'Yes' } });
    const read = (fs) => getDoc(doc(fs, 'assessments', LV));

    await seedLv({});
    await check('link version: a session from the original link CAN read and answer before any re-address', async () => {
      await assertSucceeds(read(v0));
      await assertSucceeds(answer(v0));
    });
    await check('link version: a session claiming a newer version than the assessment CANNOT read or answer', async () => {
      await assertFails(read(v1));
      await assertFails(answer(v1));
    });
    await seedLv({ portalLinkVersion: 1 });
    await check('link version: after a re-address the earlier session CANNOT read the assessment', () => assertFails(read(v0)));
    await check('link version: after a re-address the earlier session CANNOT answer', () => assertFails(answer(v0)));
    await check('link version: the session from the new link CAN read and answer', async () => {
      await assertSucceeds(read(v1));
      await assertSucceeds(answer(v1));
    });
    await seedLv({ portalLinkVersion: 2 });
    await check('link version: after a second re-address the first new session CANNOT answer', () => assertFails(answer(v1)));
    await check('link version: the newest session CAN answer', () => assertSucceeds(answer(v2)));
    for (const [who, fs] of [['portal session', v2], ['org member', memberDb], ['org admin', db]]) {
      await check(`link version: ${who} CANNOT change portalLinkVersion`, () =>
        assertFails(updateDoc(doc(fs, 'assessments', LV), { portalLinkVersion: 0 })));
    }
    await seedLv({ questions: { a: 1 }, versionLocked: false, answers: { q1: 'Yes' } });
    await check('org member CANNOT empty a questionnaire stored in an unexpected shape', () =>
      assertFails(updateDoc(doc(memberDb, 'assessments', LV), { questions: [] })));
  }

  // What a vendor is asked is set by the server when the assessment is created.
  // An organization browser cannot rewrite it afterwards, sent or not, and never
  // writes the record of the workspace's own questionnaires that were used.
  {
    const SNAP = 'asm-unsent-snapshot';
    const asked = [{ id: 'q1', question: 'MFA?', required: true }];
    const base = {
      organizationId: ORG,
      vendorId: 'v1',
      vendorName: 'Snapshot Co',
      status: 'Not Started',
      portalOpen: true,
      answers: {},
      comments: {},
      questions: asked,
      frameworks: ['soc2'],
      frameworkPackIds: ['soc2-v1'],
      questionBankVersion: 'v1',
    };
    const seedSnap = (fields) => testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `assessments/${SNAP}`), { ...base, ...fields });
    });
    const shapes = [
      ['unsent and locked', { versionLocked: true }],
      ['unsent and without the lock flag', {}],
      ['sent without the lock flag', { sentAt: '2026-08-01T00:00:00.000Z' }],
      ['sent and locked', { versionLocked: true, sentAt: '2026-08-01T00:00:00.000Z' }],
    ];
    const rewrites = [
      ['add a question', { questions: [...asked, { id: 'q2', question: 'Own question?', required: true }] }],
      ['reword a question', { questions: [{ id: 'q1', question: 'Reworded?', required: true }] }],
      ['change the frameworks', { frameworks: ['soc2', 'custom'] }],
      ['change the packs', { frameworkPackIds: ['soc2-v2'] }],
      ['change the question bank version', { questionBankVersion: 'v2' }],
      ['record own questionnaires', { customQuestionnaires: [{ id: 'cq_1', name: 'Own', questionCount: 1 }] }],
      ['record a questionnaire version', { customQuestionnairesVersion: 3 }],
      ['change the question count shown to the vendor', { questionCount: 99 }],
      ['change the source question count', { sourceQuestionCount: 99 }],
      ['change the lock flag', { versionLocked: false }],
    ];
    for (const [who, fs] of [['org member', memberDb], ['org admin', db]]) {
      for (const [shape, fields] of shapes) {
        for (const [what, patch] of rewrites) {
          await seedSnap(fields);
          await check(`snapshot (${shape}): ${who} CANNOT ${what}`, () =>
            assertFails(updateDoc(doc(fs, 'assessments', SNAP), patch)));
        }
      }
      await seedSnap({ versionLocked: true, customQuestionnaires: [{ id: 'cq_1', name: 'Own', questionCount: 1 }], customQuestionnairesVersion: 2 });
      await check(`snapshot: ${who} CANNOT remove the record of own questionnaires`, () =>
        assertFails(updateDoc(doc(fs, 'assessments', SNAP), { customQuestionnaires: deleteField() })));
      for (const [shape, fields] of shapes) {
        await seedSnap({ ...fields, questions: null });
        await check(`snapshot (${shape}): ${who} CANNOT write questions over a stored null`, () =>
          assertFails(updateDoc(doc(fs, 'assessments', SNAP), { questions: asked })));
      }
      await seedSnap({ questions: [], portalOpen: false });
      await check(`snapshot: ${who} CANNOT record own questionnaires while rebuilding an empty questionnaire`, () =>
        assertFails(updateDoc(doc(fs, 'assessments', SNAP), {
          questions: asked, portalOpen: true, answers: {}, comments: {}, progressPct: 0, progress: 0,
          customQuestionnaires: [{ id: 'cq_1', name: 'Own', questionCount: 1 }],
        })));
      await seedSnap({ questions: [], portalOpen: false });
      await check(`snapshot: ${who} CAN still rebuild an empty questionnaire with its packs`, () =>
        assertSucceeds(updateDoc(doc(fs, 'assessments', SNAP), {
          questions: asked, frameworkPackIds: ['soc2-v2'], questionBankVersion: 'v2', questionCount: 1,
          portalOpen: true, answers: {}, comments: {}, progressPct: 0, progress: 0,
        })));
      await seedSnap({ versionLocked: true });
      await check(`snapshot: ${who} CANNOT stamp the change date of an unsent assessment`, () =>
        assertFails(updateDoc(doc(fs, 'assessments', SNAP), { updatedAt: '2026-12-30T10:00:00.000Z' })));
    }
  }

  {
    // A removed member's invitations are closed without an address (server/lib/orgMembers.ts),
    // so the person cannot reopen one and rejoin.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'org_invites/removed-member-inv'), {
        organizationId: ORG, email: '', removedEmail: 'gone@example.com', role: 'admin', status: 'removed', acceptedByUid: 'gone-1',
      });
    });
    const goneDb = testEnv.authenticatedContext('gone-1', { email: 'gone@example.com', email_verified: true }).firestore();
    await check('removed member CANNOT read their closed invitation', () =>
      assertFails(getDoc(doc(goneDb, 'org_invites/removed-member-inv'))));
    await check('removed member CANNOT reopen their closed invitation', () =>
      assertFails(updateDoc(doc(goneDb, 'org_invites/removed-member-inv'), { status: 'pending' })));
    await check('removed member CANNOT rejoin with their closed invitation', () =>
      assertFails(setDoc(doc(goneDb, 'users/gone-1'), {
        organizationId: ORG, role: 'admin', inviteId: 'removed-member-inv', seatCountApplied: false,
      })));
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      // An invitation the removal did not find: still carries the address.
      for (const status of ['accepted', 'revoked']) {
        await setDoc(doc(ctx.firestore(), `org_invites/missed-${status}`), {
          organizationId: ORG, email: 'gone@example.com', role: 'admin', status, acceptedByUid: 'decoy',
        });
      }
    });
    for (const status of ['accepted', 'revoked']) {
      await check(`removed member CANNOT reopen a ${status} invitation that the removal missed`, () =>
        assertFails(updateDoc(doc(goneDb, `org_invites/missed-${status}`), { status: 'pending' })));
      await check(`removed member CANNOT rejoin with a ${status} invitation that the removal missed`, () =>
        assertFails(setDoc(doc(goneDb, 'users/gone-1'), {
          organizationId: ORG, role: 'admin', inviteId: `missed-${status}`, seatCountApplied: false,
        })));
      await check(`removed member CANNOT reopen and rejoin in one batch (${status})`, () => {
        const batch = writeBatch(goneDb);
        batch.update(doc(goneDb, `org_invites/missed-${status}`), { status: 'pending' });
        batch.set(doc(goneDb, 'users/gone-1'), { organizationId: ORG, role: 'admin', inviteId: `missed-${status}`, seatCountApplied: false });
        return assertFails(batch.commit());
      });
    }
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'org_invites/admin-edit-inv'), { organizationId: ORG, email: 'p@example.com', role: 'member', status: 'pending' });
    });
    await check('org admin CANNOT write who accepted a pending invitation', () =>
      assertFails(updateDoc(doc(db, 'org_invites/admin-edit-inv'), { acceptedByUid: 'gone-1' })));
    await check('removed member CANNOT rejoin by reopening and joining in one batch', () => {
      const batch = writeBatch(goneDb);
      batch.update(doc(goneDb, 'org_invites/removed-member-inv'), { status: 'pending' });
      batch.set(doc(goneDb, 'users/gone-1'), { organizationId: ORG, role: 'admin', inviteId: 'removed-member-inv', seatCountApplied: false });
      return assertFails(batch.commit());
    });
  }

  {
    // Seat limit: the cap holds where the seat is taken, and an invitation is used once.
    const S_ORG = 'seat-org';
    const seed = async (seatCount, seatCap = 3) => testEnv.withSecurityRulesDisabled(async (ctx) => {
      const fs = ctx.firestore();
      await setDoc(doc(fs, 'organizations', S_ORG), { name: 'Seats', planId: 'starter', seatCount, seatCap, vendorCount: 0, vendorCap: 25 });
      await setDoc(doc(fs, 'users/seat-admin'), { organizationId: S_ORG, role: 'admin' });
      await setDoc(doc(fs, 'users/seat-joiner'), { organizationId: S_ORG, role: 'member', inviteId: 'seat-inv', seatCountApplied: false });
      for (const status of ['pending', 'accepted', 'revoked', 'removed']) {
        await setDoc(doc(fs, `org_invites/seat-${status}`), { organizationId: S_ORG, email: 'joiner@seat.test', role: 'member', status });
      }
    });
    const sAdmin = testEnv.authenticatedContext('seat-admin', { email: 'admin@seat.test', email_verified: true }).firestore();
    const sJoiner = testEnv.authenticatedContext('seat-joiner', { email: 'joiner@seat.test', email_verified: true }).firestore();
    const claim = (from) => {
      const batch = writeBatch(sJoiner);
      batch.update(doc(sJoiner, 'organizations', S_ORG), { seatCount: from + 1 });
      batch.update(doc(sJoiner, 'users/seat-joiner'), { seatCountApplied: true });
      return batch.commit();
    };
    await seed(3);
    await check('seat limit: an invited person CANNOT claim a seat when the organization is full (3 of 3)', () => assertFails(claim(3)));
    await seed(5, 3);
    await check('seat limit: an invited person CANNOT claim a seat when the count is already over the cap', () => assertFails(claim(5)));
    await seed(2);
    await check('seat limit: an invited person CAN claim the last free seat (2 of 3)', () => assertSucceeds(claim(2)));
    await seed(2);
    for (const status of ['accepted', 'revoked', 'removed']) {
      await check(`seat limit: admin CANNOT make a ${status} invitation pending again`, () =>
        assertFails(updateDoc(doc(sAdmin, `org_invites/seat-${status}`), { status: 'pending' })));
      await check(`seat limit: admin CANNOT point a ${status} invitation at another address`, () =>
        assertFails(updateDoc(doc(sAdmin, `org_invites/seat-${status}`), { email: 'second@seat.test', status: 'pending' })));
      await check(`seat limit: the invitee CANNOT accept a ${status} invitation`, () =>
        assertFails(updateDoc(doc(sJoiner, `org_invites/seat-${status}`), { status: 'accepted', acceptedByUid: 'seat-joiner' })));
    }
    await check('seat limit: admin CANNOT point a pending invitation at another address', () =>
      assertFails(updateDoc(doc(sAdmin, 'org_invites/seat-pending'), { email: 'second@seat.test' })));
    await check('seat limit: admin CANNOT mark a pending invitation accepted', () =>
      assertFails(updateDoc(doc(sAdmin, 'org_invites/seat-pending'), { status: 'accepted' })));
    await check('seat limit: the invitee CANNOT set a pending invitation to anything but accepted', () =>
      assertFails(updateDoc(doc(sJoiner, 'org_invites/seat-pending'), { status: 'pending', acceptedByUid: 'x' })));
    await check('seat limit: admin CANNOT create an invitation that is already accepted', () =>
      assertFails(setDoc(doc(sAdmin, 'org_invites/seat-new-accepted'), { organizationId: S_ORG, email: 'x@seat.test', role: 'member', status: 'accepted' })));
    await check('seat limit: admin CANNOT create a pending invitation from a browser, even below the cap', () =>
      assertFails(setDoc(doc(sAdmin, 'org_invites/seat-new'), { organizationId: S_ORG, email: 'x@seat.test', role: 'member', status: 'pending' })));
    await check('seat limit: the invitee CANNOT accept in the name of another account', () =>
      assertFails(updateDoc(doc(sJoiner, 'org_invites/seat-pending'), { status: 'accepted', acceptedByUid: 'decoy' })));
    await check('seat limit: the invitee CANNOT accept without saying who accepted', () =>
      assertFails(updateDoc(doc(sJoiner, 'org_invites/seat-pending'), { status: 'accepted' })));
    await check('seat limit: the invitee CANNOT change who accepted a used invitation', () =>
      assertFails(updateDoc(doc(sJoiner, 'org_invites/seat-accepted'), { acceptedByUid: 'decoy' })));
    await check('seat limit: the invitee CAN accept a pending invitation', () =>
      assertSucceeds(updateDoc(doc(sJoiner, 'org_invites/seat-pending'), { status: 'accepted', acceptedByUid: 'seat-joiner', acceptedAt: 'now' })));
    await seed(2);
    await check('seat limit: admin CANNOT revoke a pending invitation from a browser', () =>
      assertFails(updateDoc(doc(sAdmin, 'org_invites/seat-pending'), { status: 'revoked' })));
  }

  {
    // An assessment that was sent is a record and cannot be deleted from a browser.
    const seedDel = (id, data) => testEnv.withSecurityRulesDisabled(async (ctx) =>
      setDoc(doc(ctx.firestore(), 'assessments', id), { organizationId: ORG, vendorId: 'v-del', ...data }));
    const kept = {
      'del-sent': { status: 'Sent', sentAt: 't' },
      'del-progress': { status: 'In Progress', sentAt: 't' },
      'del-review': { status: 'Under Review', sentAt: 't', submittedAt: 't' },
      'del-approved': { status: 'Completed', sentAt: 't', submittedAt: 't', completedAt: 't', decidedAt: 't', decisionOutcome: 'approved' },
      'del-relabelled': { status: 'Not Started', sentAt: 't' },
      'del-decided-draft': { status: 'Not Started', decisionOutcome: 'approved' },
      'del-legacy-decision': { status: 'Not Started', decision: 'approved' },
      'del-no-status': {},
    };
    for (const [id, data] of Object.entries(kept)) {
      await seedDel(id, data);
      await check(`org admin CANNOT delete an assessment that left draft (${id})`, () =>
        assertFails(deleteDoc(doc(db, 'assessments', id))));
    }
    await seedDel('del-draft', { status: 'Not Started' });
    await check('org member CANNOT delete a draft assessment', () =>
      assertFails(deleteDoc(doc(memberDb, 'assessments', 'del-draft'))));
    await testEnv.withSecurityRulesDisabled(async (ctx) =>
      setDoc(doc(ctx.firestore(), 'users', 'del-other-admin'), { organizationId: 'del-other-org', role: 'admin', email: 'del-other@example.test' }));
    const delOtherAdmin = testEnv.authenticatedContext('del-other-admin', { email: 'del-other@example.test', email_verified: true }).firestore();
    await check('admin of ANOTHER organization CANNOT delete a draft assessment', () =>
      assertFails(deleteDoc(doc(delOtherAdmin, 'assessments', 'del-draft'))));
    const delPortal = testEnv.authenticatedContext('del-portal', { portalAssessmentId: 'del-draft' }).firestore();
    await check('vendor portal session CANNOT delete its own draft assessment', () =>
      assertFails(deleteDoc(doc(delPortal, 'assessments', 'del-draft'))));
    await check('org admin CAN delete a draft assessment that was never sent', () =>
      assertSucceeds(deleteDoc(doc(db, 'assessments', 'del-draft'))));
  }

  {
    // Security review 2026-12 (#360): the vendor's contact and an assessment's
    // labels are set by the server; a browser cannot change them afterwards.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'vendors', 'v-contact'), {
        organizationId: ORG, name: 'Contact Vendor', primaryContactEmail: 'real@vendor.test', primaryContactName: 'Real Person', riskScore: 50,
      });
      await setDoc(doc(ctx.firestore(), 'assessments', 'asm-labels'), {
        organizationId: ORG, vendorId: 'v-contact', vendorName: 'Contact Vendor', frameworkName: 'SOC 2',
        status: 'Sent', sentAt: 't', inviteEmail: 'real@vendor.test', dueAt: '2027-01-01T00:00:00.000Z',
      });
    });
    for (const [who, fs] of [['member', memberDb], ['admin', db]]) {
      await check(`org ${who} CANNOT change a vendor's contact email from a browser`, () =>
        assertFails(updateDoc(doc(fs, 'vendors', 'v-contact'), { primaryContactEmail: 'me@elsewhere.test' })));
      await check(`org ${who} CANNOT change a vendor's contact name from a browser`, () =>
        assertFails(updateDoc(doc(fs, 'vendors', 'v-contact'), { primaryContactName: 'Someone Else' })));
      await check(`org ${who} CANNOT remove a vendor's contact email from a browser`, () =>
        assertFails(updateDoc(doc(fs, 'vendors', 'v-contact'), { primaryContactEmail: deleteField() })));
      await check(`org ${who} CANNOT change frameworkName on a sent assessment`, () =>
        assertFails(updateDoc(doc(fs, 'assessments', 'asm-labels'), { frameworkName: 'ISO 27001' })));
      await check(`org ${who} CANNOT change the invited address on a sent assessment`, () =>
        assertFails(updateDoc(doc(fs, 'assessments', 'asm-labels'), { inviteEmail: 'me@elsewhere.test' })));
    }
    await testEnv.withSecurityRulesDisabled(async (ctx) =>
      setDoc(doc(ctx.firestore(), 'vendors', 'v-no-contact'), { organizationId: ORG, name: 'No Contact Vendor', riskScore: 50 }));
    await check('org member CANNOT add a contact email to a vendor that has none', () =>
      assertFails(updateDoc(doc(memberDb, 'vendors', 'v-no-contact'), { primaryContactEmail: 'me@elsewhere.test' })));
    await check('org member CANNOT rename a vendor from a browser', () =>
      assertFails(updateDoc(doc(memberDb, 'vendors', 'v-contact'), { name: 'Renamed Vendor' })));
    await check('org admin CANNOT rename a vendor from a browser', () =>
      assertFails(updateDoc(doc(db, 'vendors', 'v-contact'), { name: 'Renamed Vendor' })));
    await check('org member CAN still change other vendor fields (category)', () =>
      assertSucceeds(updateDoc(doc(memberDb, 'vendors', 'v-contact'), { category: 'Hosting' })));
    // Answer reuse (#370): the choice is made once, when the assessment is created
    // through the server (recorded in the audit trail). A browser of the customer's
    // own organization cannot switch it on or off afterwards.
    await testEnv.withSecurityRulesDisabled(async (ctx) =>
      setDoc(doc(ctx.firestore(), 'assessments', 'asm-reuse-on'), {
        organizationId: ORG, vendorId: 'v-contact', vendorName: 'Contact Vendor', frameworkName: 'SOC 2',
        status: 'Sent', sentAt: 't', inviteEmail: 'real@vendor.test', dueAt: '2027-01-01T00:00:00.000Z', allowAnswerReuse: true,
      }));
    for (const [who, fs] of [['member', memberDb], ['admin', db]]) {
      await check(`org ${who} CANNOT switch answer reuse on for an existing assessment from a browser`, () =>
        assertFails(updateDoc(doc(fs, 'assessments', 'asm-labels'), { allowAnswerReuse: true })));
      await check(`org ${who} CANNOT switch answer reuse on together with another field`, () =>
        assertFails(updateDoc(doc(fs, 'assessments', 'asm-labels'), { allowAnswerReuse: true, updatedAt: '2026-12-26T10:00:00.000Z' })));
      await check(`org ${who} CANNOT switch answer reuse off from a browser`, () =>
        assertFails(updateDoc(doc(fs, 'assessments', 'asm-reuse-on'), { allowAnswerReuse: false })));
      await check(`org ${who} CANNOT remove the answer reuse choice from a browser`, () =>
        assertFails(updateDoc(doc(fs, 'assessments', 'asm-reuse-on'), { allowAnswerReuse: deleteField() })));
    }
    await check('org member CAN still save an assessment with answer reuse on without changing it (control)', () =>
      assertSucceeds(updateDoc(doc(memberDb, 'assessments', 'asm-reuse-on'), { allowAnswerReuse: true })));
    await check('org member CANNOT change the due date of a sent assessment from a browser', () =>
      assertFails(updateDoc(doc(memberDb, 'assessments', 'asm-labels'), { dueAt: '2027-02-01T00:00:00.000Z' })));
  }

  // #436 B4 slice 6: actions that moved to recorded server routes can no longer
  // be done from a browser, where they would leave no entry in the audit journal.
  {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const fs = ctx.firestore();
      await setDoc(doc(fs, 'org_invites/b4-pending'), { organizationId: ORG, email: 'b4-new@example.com', role: 'member', status: 'pending' });
      await setDoc(doc(fs, 'org_invites/b4-accepted'), { organizationId: ORG, email: 'b4-old@example.com', role: 'member', status: 'accepted', acceptedByUid: 'someone' });
      await setDoc(doc(fs, 'vendors/b4-vendor'), { organizationId: ORG, name: 'B4 Vendor', riskScore: 40, criticality: 'Low', impactLevel: 'Low', finalRating: 'Low' });
      await setDoc(doc(fs, 'assessments/b4-asm'), {
        organizationId: ORG, vendorId: 'b4-vendor', status: 'Sent', sentAt: '2026-12-01T00:00:00.000Z',
        dueAt: '2027-01-15T00:00:00.000Z', dueDate: '2027-01-15', dueRevision: 1,
      });
    });

    await check('B4: org admin CANNOT create a team invitation from a browser', () =>
      assertFails(setDoc(doc(db, 'org_invites/b4-client-created'), { organizationId: ORG, email: 'b4-x@example.com', role: 'member', status: 'pending' })));
    await check('B4: org member CANNOT create a team invitation from a browser', () =>
      assertFails(setDoc(doc(memberDb, 'org_invites/b4-client-created-2'), { organizationId: ORG, email: 'b4-y@example.com', role: 'member', status: 'pending' })));
    await check('B4: org admin CANNOT revoke a pending invitation from a browser', () =>
      assertFails(updateDoc(doc(db, 'org_invites/b4-pending'), { status: 'revoked' })));
    await check('B4: org admin CANNOT change the role on a pending invitation from a browser', () =>
      assertFails(updateDoc(doc(db, 'org_invites/b4-pending'), { role: 'admin' })));
    await check('B4: org admin CANNOT delete an invitation record from a browser', () =>
      assertFails(deleteDoc(doc(db, 'org_invites/b4-accepted'))));
    await check('B4: org admin CAN still read the invitations of their organization', () =>
      assertSucceeds(getDoc(doc(db, 'org_invites/b4-pending'))));

    for (const [who, fs] of [['admin', db], ['member', memberDb]]) {
      for (const [field, value] of [
        ['impactLevel', 'Critical'], ['criticality', 'Critical'], ['finalRating', 'High'],
        ['impactNotes', 'typed in a browser'], ['impactCompletedAt', '2026-12-23T00:00:00.000Z'], ['impactCompletedBy', 'someone'],
      ]) {
        await check(`B4: org ${who} CANNOT write vendor ${field} from a browser`, () =>
          assertFails(updateDoc(doc(fs, 'vendors', 'b4-vendor'), { [field]: value })));
      }
      for (const [field, value] of [
        ['dueAt', '2027-06-01T00:00:00.000Z'], ['dueDate', '2027-06-01'], ['dueRevision', 2],
        ['dueDateChangedAt', '2026-12-23T00:00:00.000Z'], ['dueDateChangedBy', 'someone'],
        ['lastReminderKind', 'overdue'], ['lastReminderAt', '2026-12-23T00:00:00.000Z'], ['lastReminderRevision', 1],
      ]) {
        await check(`B4: org ${who} CANNOT write assessment ${field} from a browser`, () =>
          assertFails(updateDoc(doc(fs, 'assessments', 'b4-asm'), { [field]: value })));
      }
    }
    await check('B4: org member CAN still change other vendor fields (category)', () =>
      assertSucceeds(updateDoc(doc(memberDb, 'vendors', 'b4-vendor'), { category: 'Hosting' })));

    for (const [field, value] of [['name', 'Renamed In Browser'], ['industry', 'Other'], ['frameworkPackDefaults', ['soc2']], ['settingsUpdatedAt', '2026-12-23T00:00:00.000Z']]) {
      await check(`B4: org admin CANNOT write organization ${field} from a browser`, () =>
        assertFails(updateDoc(doc(db, 'organizations', ORG), { [field]: value })));
    }
    await check('B4: org member CANNOT write the organization name from a browser', () =>
      assertFails(updateDoc(doc(memberDb, 'organizations', ORG), { name: 'Renamed By Member' })));
    await check('B4: org admin CAN still write other organization fields (sample data marker)', () =>
      assertSucceeds(updateDoc(doc(db, 'organizations', ORG), { sampleSeedVersion: 3 })));
  }

  {
    // The result of a review lives on the vendor record: the residual risk the
    // reviewer recorded, the review dates and the assessment status. The server
    // stamps them with the decision, triage, send and submit; the vendor list,
    // dashboard, readiness count and reports read them. A browser cannot change
    // them. The reminder controls of an assessment are server-held the same way.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'vendors', 'v-posture'), {
        organizationId: ORG, name: 'Posture Vendor', riskScore: 0, criticality: 'High',
        residualRiskLevel: 'Critical', assessmentStatus: 'Under Review',
        nextReviewAt: '2026-11-01T00:00:00.000Z', lastAssessmentAt: '2026-10-01T00:00:00.000Z',
        reviewReminderFor: '2026-11-01T00:00:00.000Z',
      });
      await setDoc(doc(ctx.firestore(), 'vendors', 'v-unreviewed'), {
        organizationId: ORG, name: 'Unreviewed Vendor', riskScore: 0, criticality: 'High', assessmentStatus: 'Not Started',
      });
      await setDoc(doc(ctx.firestore(), 'assessments', 'asm-reminders'), {
        organizationId: ORG, vendorId: 'v-posture', vendorName: 'Posture Vendor', frameworkName: 'SOC 2',
        status: 'Sent', sentAt: 't', inviteEmail: 'real@vendor.test', dueAt: '2027-01-01T00:00:00.000Z',
        reminderScheduleId: 'standard', reminderSchedule: { daysBeforeDue: [7, 1], onDue: true, daysAfterDue: [3] },
        lastReminderKind: 'before-7', lastReminderAt: '2026-12-20T00:00:00.000Z',
      });
    });
    const vendorForgeries = [
      ['lower the recorded residual risk', { residualRiskLevel: 'Low' }],
      ['remove the recorded residual risk', { residualRiskLevel: deleteField() }],
      ['mark the vendor assessment Completed', { assessmentStatus: 'Completed' }],
      ['move the next review date', { nextReviewAt: '2031-01-01T00:00:00.000Z' }],
      ['remove the next review date', { nextReviewAt: deleteField() }],
      ['change the last assessment date', { lastAssessmentAt: '2026-12-24T00:00:00.000Z' }],
      ['change the review reminder stamp', { reviewReminderFor: deleteField() }],
      ['change the risk score', { riskScore: 1 }],
      ['remove the risk score', { riskScore: deleteField() }],
      ['add a trust score', { trustScore: 99 }],
      ['hide a score behind an allowed field', { category: 'Hosting', riskScore: 1 }],
      ['hide a forged field behind an allowed one', { impactNotes: 'ok', residualRiskLevel: 'Low' }],
    ];
    const reminderForgeries = [
      ['switch reminders off', { reminderScheduleId: 'none' }],
      ['rewrite the reminder schedule', { reminderSchedule: { daysBeforeDue: [], onDue: false, daysAfterDue: [] } }],
      ['mark a reminder as already sent', { lastReminderKind: 'on-due' }],
      ['clear the last reminder so it is sent again', { lastReminderKind: deleteField(), lastReminderAt: deleteField() }],
      ['set the mail hold note', { vendorMailHeld: true }],
      ['stamp a submitted time that stops reminders', { submittedAt: '2026-12-24T00:00:00.000Z' }],
      ['mark the submitted email as already sent', { submittedNoticeFor: 'x' }],
      ['mark the decision email as already sent', { decisionNoticeFor: 'x' }],
    ];
    for (const [who, fs] of [['member', memberDb], ['admin', db]]) {
      for (const [what, patch] of vendorForgeries) {
        await check(`org ${who} CANNOT ${what} on a vendor from a browser`, () =>
          assertFails(updateDoc(doc(fs, 'vendors', 'v-posture'), patch)));
      }
      for (const [what, patch] of reminderForgeries) {
        await check(`org ${who} CANNOT ${what} on a sent assessment from a browser`, () =>
          assertFails(updateDoc(doc(fs, 'assessments', 'asm-reminders'), patch)));
      }
    }
    await check('org member CANNOT add a residual risk to a vendor that was never reviewed', () =>
      assertFails(updateDoc(doc(memberDb, 'vendors', 'v-unreviewed'), { residualRiskLevel: 'Low' })));
    await check('org member CANNOT add a next review date to a vendor that has none', () =>
      assertFails(updateDoc(doc(memberDb, 'vendors', 'v-unreviewed'), { nextReviewAt: '2031-01-01T00:00:00.000Z' })));
    // #436 B4: the impact rating is saved by the recorded server route.
    await check('org member CANNOT save an impact assessment on a reviewed vendor from a browser', () =>
      assertFails(updateDoc(doc(memberDb, 'vendors', 'v-posture'), {
        impactLevel: 'High', impactNotes: 'Core workflow', impactCompletedAt: 't', impactCompletedBy: 'm',
        finalRating: 'High', criticality: 'High',
      })));
    await check('org member CAN still save a vendor with the server fields sent back unchanged', () =>
      assertSucceeds(updateDoc(doc(memberDb, 'vendors', 'v-posture'), { category: 'Hosting', riskScore: 0, residualRiskLevel: 'Critical', assessmentStatus: 'Under Review' })));
    await check('org member CANNOT change the due date of an assessment with reminders from a browser', () =>
      assertFails(updateDoc(doc(memberDb, 'assessments', 'asm-reminders'), { dueAt: '2027-02-01T00:00:00.000Z' })));
  }

  // #436 B4 slice 2: an invitation saved by the server (it also carries who
  // invited and when) is accepted by the invitee exactly as before.
  {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'org_invites/b4-server-made'), {
        organizationId: ORG, email: 'b4-server-invitee@example.com', role: 'member', status: 'pending',
        createdAt: '2026-12-24T00:00:00.000Z', invitedByUid: 'admin-1', invitedByEmail: 'admin@example.com',
      });
    });
    const inviteeDb = testEnv.authenticatedContext('b4-server-invitee', { email: 'b4-server-invitee@example.com', email_verified: true }).firestore();
    await check('B4: the invitee CANNOT rewrite who invited them on a server-made invitation', () =>
      assertFails(updateDoc(doc(inviteeDb, 'org_invites/b4-server-made'), { status: 'accepted', acceptedByUid: 'b4-server-invitee', acceptedAt: 'now', invitedByUid: 'b4-server-invitee' })));
    await check('B4: the invitee CAN accept a server-made invitation and join', () => {
      const batch = writeBatch(inviteeDb);
      batch.update(doc(inviteeDb, 'org_invites/b4-server-made'), { status: 'accepted', acceptedByUid: 'b4-server-invitee', acceptedAt: 'now' });
      batch.set(doc(inviteeDb, 'users/b4-server-invitee'), { organizationId: ORG, role: 'member', inviteId: 'b4-server-made', seatCountApplied: false });
      return assertSucceeds(batch.commit());
    });
  }

  // #472 outside checks: the record is kept by the server only. No rule names
  // the collection, and this proves that stays true for a member, an
  // administrator of the same workspace and a signed-in stranger.
  {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'vendor_signals/v-outside'), {
        organizationId: ORG, vendorId: 'v-outside', manualDomain: '', domain: 'vendor.example.org', checks: [], changes: [],
      });
      await setDoc(doc(ctx.firestore(), 'users/outside-admin'), { organizationId: ORG, role: 'admin' });
      await setDoc(doc(ctx.firestore(), 'users/outside-member'), { organizationId: ORG, role: 'member' });
    });
    for (const [who, uid] of [['an administrator', 'outside-admin'], ['a member', 'outside-member'], ['a signed-in stranger', 'outside-stranger']]) {
      const fs = testEnv.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: true }).firestore();
      await check(`outside checks: ${who} CANNOT read a vendor's record from a browser`, () =>
        assertFails(getDoc(doc(fs, 'vendor_signals/v-outside'))));
      await check(`outside checks: ${who} CANNOT change the website that is checked from a browser`, () =>
        assertFails(setDoc(doc(fs, 'vendor_signals/v-outside'), { manualDomain: 'inside.example.org' }, { merge: true })));
      await check(`outside checks: ${who} CANNOT create a record from a browser`, () =>
        assertFails(setDoc(doc(fs, `vendor_signals/made-by-${uid}`), { organizationId: ORG, manualDomain: 'x.example.org' })));
    }
  }

  // #476: the shared request counters are server-only.
  {
    await testEnv.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'rate_limits/seeded'), { count: 9 }));
    const adminDb = testEnv.authenticatedContext('admin-1', { email: 'admin@example.com', email_verified: true }).firestore();
    await check('#476: an admin CANNOT read a request counter', () => assertFails(getDoc(doc(adminDb, 'rate_limits/seeded'))));
    await check('#476: an admin CANNOT reset a request counter', () => assertFails(setDoc(doc(adminDb, 'rate_limits/seeded'), { count: 0 })));
    await check('#476: an admin CANNOT create a request counter', () => assertFails(setDoc(doc(adminDb, 'rate_limits/new'), { count: 0 })));
  }

  // #529: API keys and the per-workspace key ledger are server-only. What gives a workspace API access
  // is its plan: the plan fields and partner_plans are covered by the plan checks above.
  {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'api_keys/seeded'), { organizationId: ORG, createdBy: 'member-1', secretHash: 'x', revokedAt: null });
      await setDoc(doc(ctx.firestore(), `organizations/${ORG}/serverSettings/apiKeys`), { lastCreatedAt: 'x' });
    });
    await check('#529: an admin CANNOT read an API key record of their own workspace', () => assertFails(getDoc(doc(db, 'api_keys/seeded'))));
    await check('#529: an admin CANNOT list API key records', () =>
      assertFails(getDocs(query(collection(db, 'api_keys'), where('organizationId', '==', ORG)))));
    await check('#529: an admin CANNOT create an API key record from a browser', () =>
      assertFails(setDoc(doc(db, 'api_keys/made-in-browser'), { organizationId: ORG, createdBy: 'member-1', secretHash: 'y', revokedAt: null })));
    await check('#529: an admin CANNOT reopen or change an API key record', () =>
      assertFails(setDoc(doc(db, 'api_keys/seeded'), { revokedAt: null, secretHash: 'z' }, { merge: true })));
    await check('#529: a member CANNOT read or delete an API key record', () =>
      Promise.all([assertFails(getDoc(doc(memberDb, 'api_keys/seeded'))), assertFails(deleteDoc(doc(memberDb, 'api_keys/seeded')))]));
    await check('#529: a signed-out visitor CANNOT read an API key record', () =>
      assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(), 'api_keys/seeded'))));
    await check('#529: an admin CANNOT write the server-only API key ledger of their workspace', () =>
      assertFails(setDoc(doc(db, `organizations/${ORG}/serverSettings/apiKeys`), { lastCreatedAt: 'y' })));
    await check('#529: nor read it', () => assertFails(getDoc(doc(db, `organizations/${ORG}/serverSettings/apiKeys`))));
  }

  await testEnv.cleanup();
  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
