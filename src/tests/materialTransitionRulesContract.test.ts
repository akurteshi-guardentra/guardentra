import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('#163 server-authoritative material transition contract', () => {
  it('closes direct client create and portal-submit bypasses in Firestore rules', () => {
    const rules = read('firestore.rules');

    const vendorBlock = rules.slice(
      rules.indexOf('match /vendors/{vendorId}'),
      rules.indexOf('match /vendor_invites/{inviteId}'),
    );
    expect(vendorBlock).toContain('allow create: if false;');
    expect(vendorBlock).toContain('allow delete: if false;');
    expect(vendorBlock).toContain('vendorArchiveFieldsUnchanged()');
    expect(vendorBlock).toContain('/api/org/vendor-archive');

    const assessmentBlock = rules.slice(
      rules.indexOf('match /assessments/{assessmentId}'),
      rules.indexOf('match /assessment_responses/{responseId}'),
    );
    expect(assessmentBlock).toContain('allow create: if false;');
    expect(assessmentBlock).not.toContain('portalSubmitTransition()');
    expect(assessmentBlock).not.toContain('portalSubmitFieldsChanged()');
    expect(assessmentBlock).toContain('portalAutosaveStateValid()');
    expect(rules).toContain("match /audit_material_intents/{eventId}");
    expect(rules).toContain('allow read, write: if false;');
  });

  it('hosted create paths use server routes rather than direct addDoc', () => {
    const vendors = read('src/pages/VendorsDirectory.tsx');
    const wizard = read('src/pages/AssessmentWizard.tsx');

    expect(vendors).toContain("fetch('/api/org/vendor-create'");
    expect(vendors).toContain("fetch('/api/org/vendor-archive'");
    expect(wizard).toContain("fetch('/api/org/assessment-create'");
    expect(wizard).not.toContain("addDoc(collection(db, 'assessments')");
  });

  it('local promotion cannot reopen production client-create authority', () => {
    const vendors = read('src/lib/vendor/useOrgVendors.ts');
    const assessments = read('src/lib/vendor/useOrgAssessments.ts');

    expect(vendors).not.toContain("addDoc(collection(db, 'vendors')");
    expect(vendors).toContain("fetch('/api/org/vendor-create'");
    expect(assessments).not.toContain("addDoc(collection(db, 'assessments')");
    expect(assessments).toContain("fetch('/api/org/assessment-create'");
    expect(assessments).toContain('local assessment has material state; leaving it local');
  });

  it('vendor register derives active totals and duplicate checks without archived records', () => {
    const vendors = read('src/pages/VendorsDirectory.tsx');
    expect(vendors).toContain("vendor.status !== 'Archived'");
    expect(vendors).toContain('activeVendors.length');
    expect(vendors).toContain('activeVendors.map((v) => v.name)');
  });

  it('portal final submit is server-only while autosave stays client-scoped', () => {
    const portal = read('src/pages/VendorPortal.tsx');
    const lifecycle = read('src/lib/vendor/assessmentLifecycle.ts');

    expect(portal).toContain("fetch('/api/portal/submit'");
    expect(portal).not.toContain('syncVendorAfterAssessmentSubmit');
    expect(lifecycle).not.toMatch(/status: 'Sent' \| 'In Progress';\s*questions:/);
  });
});

describe('#226 vendor-archive index and staging gate contract', () => {
  it('defines the assessments organizationId+vendorId composite index required by archive', () => {
    const indexes = JSON.parse(read('firestore.indexes.json')) as {
      indexes: Array<{
        collectionGroup: string;
        fields: Array<{ fieldPath: string; order: string }>;
      }>;
    };
    const match = indexes.indexes.find(
      (entry) =>
        entry.collectionGroup === 'assessments' &&
        entry.fields.length === 2 &&
        entry.fields[0]?.fieldPath === 'organizationId' &&
        entry.fields[0]?.order === 'ASCENDING' &&
        entry.fields[1]?.fieldPath === 'vendorId' &&
        entry.fields[1]?.order === 'ASCENDING',
    );
    expect(match).toBeDefined();
  });

  it('documents the staging index-deploy acceptance gate (not performed by source PR)', () => {
    const gate = read('docs/release/VENDOR_ARCHIVE_STAGING_GATE_226.md');
    expect(gate).toContain('#226');
    expect(gate).toContain('INDEX NOT DEPLOYED BY THIS WORK');
    expect(gate).toContain('firebase deploy --only firestore:indexes');
    expect(gate).toContain('organizationId');
    expect(gate).toContain('vendorId');
  });
});
