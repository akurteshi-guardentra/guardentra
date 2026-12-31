/**
 * Storage rules unit tests for /portal/{assessmentId}/{fileName}.
 * Run via: npm run test:storage-rules
 * (starts Firestore + Storage emulators, then executes this file)
 *
 * Rules check the assessmentId in the Storage path against that doc's portalOpen AND
 * against a `portalAssessmentId` custom-token claim minted by server/routes/portal.ts.
 *
 * This file originally documented the absence of that bind as accepted behaviour. It is
 * no longer accepted: a session for assessment A reaching assessment B's evidence was a
 * live cross-tenant exposure (docs/KNOWN_ISSUES.md #17), confirmed in production and then
 * closed. The cases below now assert the bind, so a regression fails here rather than
 * silently reopening the hole.
 *
 * `portal(id)` builds a context carrying the claim, which is what a real vendor session
 * looks like. A bare anonymous context — no claim — must now be denied everywhere.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, setDoc, updateDoc } from 'firebase/firestore';
import { deleteObject, getBytes, getDownloadURL, getMetadata, ref, uploadBytes } from 'firebase/storage';
import { initializeApp as initAdmin, deleteApp } from 'firebase-admin/app';
import { getStorage as getAdminStorage } from 'firebase-admin/storage';
import { clearDownloadTokenAtGeneration, DOWNLOAD_TOKEN_REMOVAL_FAILED } from '../../server/lib/downloadToken.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '../..');
const PROJECT_ID = 'demo-guardentra-storage-rules';

const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]); // %PDF-1.4
const pdfMeta = { contentType: 'application/pdf' };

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
  console.log('Loading storage.rules + firestore.rules into emulator test env…');
  const testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync(join(root, 'firestore.rules'), 'utf8'),
      host: '127.0.0.1',
      port: 8080,
    },
    storage: {
      rules: readFileSync(join(root, 'storage.rules'), 'utf8'),
      host: '127.0.0.1',
      port: 9199,
    },
  });
  console.log('Rules loaded (syntax OK).\n');

  await testEnv.clearFirestore();
  await testEnv.clearStorage();

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'assessments/assessmentA'), {
      portalOpen: true,
      organizationId: 'org1',
    });
    // B starts closed — anonymous must not touch closed/foreign closed paths.
    await setDoc(doc(db, 'assessments/assessmentB'), {
      portalOpen: false,
      organizationId: 'org1',
    });
    // C is open — documents remaining cross-open-portal reachability.
    await setDoc(doc(db, 'assessments/assessmentC'), {
      portalOpen: true,
      organizationId: 'org1',
    });
    await setDoc(doc(db, 'users/org-member-1'), {
      organizationId: 'org1',
      role: 'admin',
    });
    await setDoc(doc(db, 'users/org-member-2'), {
      organizationId: 'org2',
      role: 'admin',
    });
    // No-upload launch switch: the matrix below tests the upload rules with
    // uploads ON. The "No-upload launch" section at the end turns it off.
    await setDoc(doc(db, 'system/uploads'), { enabled: true });
  });

  const anon = testEnv.authenticatedContext('anon-vendor-1', {
    firebase: { sign_in_provider: 'anonymous' },
  });
  const member = testEnv.authenticatedContext('org-member-1', {
    email: 'member@example.com',
  });
  const otherOrg = testEnv.authenticatedContext('org-member-2', {
    email: 'other@example.com',
  });
  const unauth = testEnv.unauthenticatedContext();
  // What server/routes/portal.ts actually mints: uid portal_<id> + the scoping claim.
  const portal = (assessmentId) =>
    testEnv.authenticatedContext(`portal_${assessmentId}`, {
      firebase: { sign_in_provider: 'custom' },
      portalAssessmentId: assessmentId,
    });

  // Preflight: prove the Storage emulator can actually read Firestore before trusting
  // any result. If its cross-service lookups fail (e.g. firebase-tools routing them
  // through HTTPS_PROXY), firestore.get() reads as "not found", every ALLOW case is
  // denied, and every DENY case passes for the wrong reason. Stop instead of reporting
  // vacuous denials as passes. Run through `npm run test:storage-rules`.
  try {
    await assertSucceeds(
      uploadBytes(
        ref(portal('assessmentA').storage(), 'portal/assessmentA/preflight.pdf'),
        pdfBytes,
        pdfMeta,
      ),
    );
  } catch (err) {
    console.error(
      'PREFLIGHT FAILED: the Storage emulator could not read the seeded Firestore documents,\n' +
        'so rules results would be meaningless. Most likely cause: HTTPS_PROXY/HTTP_PROXY is set\n' +
        'and firebase-tools sends its emulator-to-emulator calls through it. Run the suite with\n' +
        '`npm run test:storage-rules` (scripts/run-storage-rules-tests.mjs drops those variables).\n' +
        `Underlying error: ${err?.message || err}`,
    );
    await testEnv.cleanup();
    process.exit(2);
  }
  console.log('Preflight OK: Storage emulator reads Firestore (cross-service lookups work).\n');

  console.log('Matrix:');

  await check(
    'scoped portal session CAN write its own /portal/assessmentA/... when portalOpen=true',
    async () => {
      await assertSucceeds(
        uploadBytes(
          ref(portal('assessmentA').storage(), 'portal/assessmentA/evidence-a.pdf'),
          pdfBytes,
          pdfMeta,
        ),
      );
    },
  );

  await check(
    'scoped portal session CANNOT read its own object back through the client SDK',
    async () => {
      await assertFails(
        getBytes(ref(portal('assessmentA').storage(), 'portal/assessmentA/evidence-a.pdf')),
      );
    },
  );

  await check(
    'scoped portal session CANNOT mint a client download URL',
    async () => {
      await assertFails(
        getDownloadURL(ref(portal('assessmentA').storage(), 'portal/assessmentA/evidence-a.pdf')),
      );
    },
  );

  await check(
    'a normal SDK upload still leaves a stored download token that rules cannot reject',
    async () => {
      let tokenVisibleToAdmin = false;
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const meta = await getMetadata(ref(ctx.storage(), 'portal/assessmentA/evidence-a.pdf'));
        tokenVisibleToAdmin = typeof meta.customMetadata?.firebaseStorageDownloadTokens === 'string'
          && meta.customMetadata.firebaseStorageDownloadTokens.length > 0;
        if (!tokenVisibleToAdmin) {
          const url = await getDownloadURL(ref(ctx.storage(), 'portal/assessmentA/evidence-a.pdf'));
          tokenVisibleToAdmin = url.includes('token=');
        }
      });
      if (!tokenVisibleToAdmin) {
        throw new Error('expected the emulator to keep a download token after uploadBytes');
      }
    },
  );

  await check(
    'emulator readback retains the token and the clear wrapper refuses acceptance',
    async () => {
      const located = {};
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const meta = await getMetadata(ref(ctx.storage(), 'portal/assessmentA/evidence-a.pdf'));
        located.bucket = meta.bucket;
      });
      if (!located.bucket) throw new Error('storage bucket missing');
      process.env.FIREBASE_STORAGE_EMULATOR_HOST = '127.0.0.1:9199';
      const adminApp = initAdmin({ projectId: PROJECT_ID, storageBucket: located.bucket }, 'token-boundary');
      try {
        const file = getAdminStorage(adminApp).bucket(located.bucket).file('portal/assessmentA/evidence-a.pdf');
        const [meta] = await file.getMetadata();
        const generation = String(meta.generation);
        if (!/^[1-9][0-9]*$/.test(generation)) {
          throw new Error('emulator generation was not a decimal string');
        }
        const beforeToken = meta.metadata && meta.metadata.firebaseStorageDownloadTokens;
        let refused = false;
        try {
          await clearDownloadTokenAtGeneration(file, generation);
        } catch (err) {
          refused = err instanceof Error && err.message === DOWNLOAD_TOKEN_REMOVAL_FAILED;
        }
        if (!refused) throw new Error('wrapper accepted emulator readback');
        const [after] = await file.getMetadata();
        const afterToken = after.metadata && after.metadata.firebaseStorageDownloadTokens;
        const present = (value) => value != null && String(value).length > 0;
        if (!present(beforeToken) || !present(afterToken) || beforeToken !== afterToken || afterToken === 'null') {
          throw new Error(
            'emulator divergence shape changed'
            + `; beforePresent=${present(beforeToken)}`
            + `; readbackPresent=${present(afterToken)}`
            + `; readbackSameAsBefore=${beforeToken === afterToken}`
            + `; readbackIsLiteralNull=${afterToken === 'null'}`,
          );
        }
      } finally {
        await deleteApp(adminApp);
      }
    },
  );

  await check(
    'org member CANNOT directly read untrusted portal evidence while portal is open',
    async () => {
      await assertFails(getBytes(ref(member.storage(), 'portal/assessmentA/evidence-a.pdf')));
    },
  );

  await check(
    'cross-tenant org member CANNOT read portal evidence',
    async () => {
      await assertFails(getBytes(ref(otherOrg.storage(), 'portal/assessmentA/evidence-a.pdf')));
    },
  );

  await check(
    'bare anonymous session (no portalAssessmentId claim) CANNOT write — KNOWN_ISSUES #17',
    async () => {
      await assertFails(
        uploadBytes(ref(anon.storage(), 'portal/assessmentA/no-claim.pdf'), pdfBytes, pdfMeta),
      );
    },
  );

  await check(
    'anonymous CANNOT write /portal/assessmentB/... when B portalOpen=false',
    async () => {
      await assertFails(
        uploadBytes(ref(anon.storage(), 'portal/assessmentB/evidence-b.pdf'), pdfBytes, pdfMeta),
      );
    },
  );

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await uploadBytes(
      ref(ctx.storage(), 'portal/assessmentB/seeded-b.pdf'),
      pdfBytes,
      pdfMeta,
    );
  });

  await check(
    'anonymous CANNOT read /portal/assessmentB/... when B portalOpen=false',
    async () => {
      await assertFails(getBytes(ref(anon.storage(), 'portal/assessmentB/seeded-b.pdf')));
    },
  );

  await check(
    'session for A CANNOT read assessment B evidence',
    async () => {
      await assertFails(
        getBytes(ref(portal('assessmentA').storage(), 'portal/assessmentB/seeded-b.pdf')),
      );
    },
  );

  await check(
    'session for A CANNOT write to also-open assessment C — the KNOWN_ISSUES #17 fix',
    async () => {
      await assertFails(
        uploadBytes(
          ref(portal('assessmentA').storage(), 'portal/assessmentC/cross-open.pdf'),
          pdfBytes,
          pdfMeta,
        ),
      );
    },
  );

  await check(
    'session for A CANNOT write to the legacy org evidence path — KNOWN_ISSUES #18',
    async () => {
      await assertFails(
        uploadBytes(
          ref(portal('assessmentA').storage(), 'orgs/org1/vendors/v1/evidence/x.pdf'),
          pdfBytes,
          pdfMeta,
        ),
      );
    },
  );

  // Retired path: closed to every client. The stored object is seeded with rules
  // disabled so the read checks fail on the rule, not on a missing file.
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await uploadBytes(ref(ctx.storage(), 'orgs/org1/vendors/v1/evidence/member.pdf'), pdfBytes, pdfMeta);
  });
  await check('org member CANNOT write the retired org evidence path', async () => {
    await assertFails(
      uploadBytes(
        ref(member.storage(), 'orgs/org1/vendors/v1/evidence/new.pdf'),
        pdfBytes,
        pdfMeta,
      ),
    );
  });
  await check('org member CANNOT overwrite a file on the retired org evidence path', () =>
    assertFails(uploadBytes(ref(member.storage(), 'orgs/org1/vendors/v1/evidence/member.pdf'), pdfBytes, pdfMeta)),
  );
  await check('org member CANNOT delete a file on the retired org evidence path', () =>
    assertFails(deleteObject(ref(member.storage(), 'orgs/org1/vendors/v1/evidence/member.pdf'))),
  );
  await check('org member CANNOT read a file on the retired org evidence path', () =>
    assertFails(getBytes(ref(member.storage(), 'orgs/org1/vendors/v1/evidence/member.pdf'))),
  );
  await check('org member CANNOT get a download URL on the retired org evidence path', () =>
    assertFails(getDownloadURL(ref(member.storage(), 'orgs/org1/vendors/v1/evidence/member.pdf'))),
  );

  await check('org member CANNOT write another org\'s evidence path', async () => {
    await assertFails(
      uploadBytes(
        ref(member.storage(), 'orgs/org2/vendors/v1/evidence/foreign.pdf'),
        pdfBytes,
        pdfMeta,
      ),
    );
  });

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users/unclaimed-1'), {
      organizationId: 'org1',
      role: 'member',
      seatCountApplied: false,
    });
    await setDoc(doc(ctx.firestore(), 'users/settled-1'), {
      organizationId: 'org1',
      role: 'member',
      seatCountApplied: true,
    });
  });
  const unclaimed = testEnv.authenticatedContext('unclaimed-1', {
    email: 'unclaimed@example.com',
  });
  const settled = testEnv.authenticatedContext('settled-1', {
    email: 'settled@example.com',
  });

  await check('unclaimed invitee CANNOT read org evidence', async () => {
    await assertFails(getBytes(ref(unclaimed.storage(), 'orgs/org1/vendors/v1/evidence/member.pdf')));
  });
  await check('unclaimed invitee CANNOT write org evidence', async () => {
    await assertFails(
      uploadBytes(
        ref(unclaimed.storage(), 'orgs/org1/vendors/v1/evidence/unclaimed.pdf'),
        pdfBytes,
        pdfMeta,
      ),
    );
  });
  await check('unclaimed invitee CANNOT write vendor attachments', async () => {
    await assertFails(
      uploadBytes(
        ref(unclaimed.storage(), 'orgs/org1/vendors/v1/attachments/unclaimed.pdf'),
        pdfBytes,
        pdfMeta,
      ),
    );
  });
  await check('settled seat claim CANNOT write the retired org evidence path', async () => {
    await assertFails(
      uploadBytes(
        ref(settled.storage(), 'orgs/org1/vendors/v1/evidence/settled.pdf'),
        pdfBytes,
        pdfMeta,
      ),
    );
  });
  await check('settled seat claim CAN write vendor attachments', async () => {
    await assertSucceeds(
      uploadBytes(
        ref(settled.storage(), 'orgs/org1/vendors/v1/attachments/settled.pdf'),
        pdfBytes,
        pdfMeta,
      ),
    );
  });

  await check('org member CAN write vendor attachments', async () => {
    await assertSucceeds(
      uploadBytes(
        ref(member.storage(), 'orgs/org1/vendors/v1/attachments/pack.pdf'),
        pdfBytes,
        pdfMeta,
      ),
    );
  });

  await check("org member CANNOT write another org's vendor attachments", () =>
    assertFails(uploadBytes(ref(member.storage(), 'orgs/org2/vendors/v1/attachments/foreign.pdf'), pdfBytes, pdfMeta)),
  );

  await check('org member CANNOT read attachments via the client SDK', async () => {
    await assertFails(getBytes(ref(member.storage(), 'orgs/org1/vendors/v1/attachments/pack.pdf')));
  });

  // #210: an existing admin-shaped profile must not convert a portal token
  // into an organization Storage principal either.
  await testEnv.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'users/portal_assessmentA'), {
      organizationId: 'org1', role: 'admin', seatCountApplied: true,
    });
  });
  await check('portal token with legacy admin profile CANNOT read organization evidence', () =>
    assertFails(getBytes(ref(portal('assessmentA').storage(), 'orgs/org1/vendors/v1/evidence/member.pdf'))),
  );
  await check('portal token with legacy admin profile CANNOT write organization evidence', () =>
    assertFails(uploadBytes(ref(portal('assessmentA').storage(), 'orgs/org1/vendors/v1/evidence/portal.pdf'), pdfBytes, pdfMeta)),
  );
  await check('portal token with legacy admin profile CANNOT write organization attachments', () =>
    assertFails(uploadBytes(ref(portal('assessmentA').storage(), 'orgs/org1/vendors/v1/attachments/portal.pdf'), pdfBytes, pdfMeta)),
  );
  await check('portal token with legacy profile CAN still upload to its scoped open assessment', () =>
    assertSucceeds(uploadBytes(ref(portal('assessmentA').storage(), 'portal/assessmentA/legacy-profile.pdf'), pdfBytes, pdfMeta)),
  );

  await check('unauthenticated CANNOT write portal path', async () => {
    await assertFails(
      uploadBytes(ref(unauth.storage(), 'portal/assessmentA/noauth.pdf'), pdfBytes, pdfMeta),
    );
  });

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await updateDoc(doc(ctx.firestore(), 'assessments/assessmentA'), { portalOpen: false });
  });

  await check(
    'scoped session CANNOT write after portalOpen=false (approval closes the portal)',
    async () => {
      await assertFails(
        uploadBytes(
          ref(portal('assessmentA').storage(), 'portal/assessmentA/after-close.pdf'),
          pdfBytes,
          pdfMeta,
        ),
      );
    },
  );

  await check(
    'scoped session CANNOT read after portalOpen=false',
    async () => {
      await assertFails(
        getBytes(ref(portal('assessmentA').storage(), 'portal/assessmentA/evidence-a.pdf')),
      );
    },
  );

  await check(
    'org member CANNOT read portal evidence directly (reviewer bypass closed)',
    async () => {
      await assertFails(getBytes(ref(member.storage(), 'portal/assessmentA/evidence-a.pdf')));
    },
  );

  await check(
    'org member CANNOT write /portal/assessmentA/... after portalOpen=false',
    async () => {
      await assertFails(
        uploadBytes(ref(member.storage(), 'portal/assessmentA/member-write.pdf'), pdfBytes, pdfMeta),
      );
    },
  );

  console.log('\nNo-upload launch (system/uploads switch, Dec 13 launch checklist):');

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'assessments/assessmentU'), {
      portalOpen: true,
      organizationId: 'org1',
    });
  });
  const setSwitch = (data) =>
    testEnv.withSecurityRulesDisabled(async (ctx) => {
      const ref0 = doc(ctx.firestore(), 'system/uploads');
      if (data === null) {
        const { deleteDoc } = await import('firebase/firestore');
        await deleteDoc(ref0);
      } else {
        await setDoc(ref0, data);
      }
    });
  const portalUpload = (name) =>
    uploadBytes(ref(portal('assessmentU').storage(), `portal/assessmentU/${name}`), pdfBytes, pdfMeta);

  await check('switch on: portal session CAN upload to its own open assessment (control)', () =>
    assertSucceeds(portalUpload('switch-on.pdf')),
  );

  await setSwitch({ enabled: false });
  await check('uploads off: portal session CANNOT upload to its own open assessment', () =>
    assertFails(portalUpload('off.pdf')),
  );
  await check('uploads off: org admin CANNOT write the org evidence path', () =>
    assertFails(uploadBytes(ref(member.storage(), 'orgs/org1/vendors/v1/evidence/off.pdf'), pdfBytes, pdfMeta)),
  );
  await check('uploads off: settled org member CANNOT write the org evidence path', () =>
    assertFails(uploadBytes(ref(settled.storage(), 'orgs/org1/vendors/v1/evidence/off-member.pdf'), pdfBytes, pdfMeta)),
  );
  await check('uploads off: org admin CANNOT write vendor attachments', () =>
    assertFails(uploadBytes(ref(member.storage(), 'orgs/org1/vendors/v1/attachments/off.pdf'), pdfBytes, pdfMeta)),
  );
  await check('uploads off: settled org member CANNOT write vendor attachments', () =>
    assertFails(uploadBytes(ref(settled.storage(), 'orgs/org1/vendors/v1/attachments/off-member.pdf'), pdfBytes, pdfMeta)),
  );
  await check('uploads off: org admin CANNOT overwrite an existing org evidence file', () =>
    assertFails(uploadBytes(ref(member.storage(), 'orgs/org1/vendors/v1/evidence/member.pdf'), pdfBytes, pdfMeta)),
  );
  await check('uploads off: the retired org evidence path stays unreadable', () =>
    assertFails(getBytes(ref(member.storage(), 'orgs/org1/vendors/v1/evidence/member.pdf'))),
  );
  await check('uploads off: portal evidence stays unreadable from the client (access unchanged)', () =>
    assertFails(getBytes(ref(portal('assessmentU').storage(), 'portal/assessmentU/switch-on.pdf'))),
  );

  await setSwitch(null);
  await check('switch document missing: portal session CANNOT upload (off by default)', () =>
    assertFails(portalUpload('missing.pdf')),
  );
  await check('switch document missing: org admin CANNOT write vendor attachments', () =>
    assertFails(uploadBytes(ref(member.storage(), 'orgs/org1/vendors/v1/attachments/missing.pdf'), pdfBytes, pdfMeta)),
  );

  await setSwitch({ enabled: 'true' });
  await check('switch set to the string "true": uploads stay off', () =>
    assertFails(portalUpload('string-true.pdf')),
  );

  await setSwitch({});
  await check('switch document without enabled: uploads stay off', () =>
    assertFails(portalUpload('no-field.pdf')),
  );

  await setSwitch({ enabled: true });
  await check('switch back on: portal session CAN upload again (the denials came from the switch)', () =>
    assertSucceeds(portalUpload('switch-on-again.pdf')),
  );

  await testEnv.cleanup();

  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
