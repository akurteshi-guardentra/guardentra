import { describe, expect, it } from 'vitest';
import {
  US_BUYER_PACKS,
  buyerPackForFrameworks,
  buyerPackQuestionCount,
  getBuyerPack,
} from '../lib/vendor/buyerPacks';
import { FRAMEWORK_CATALOG } from '../lib/vendor/constants';
import { buildQuestionsForPackIds, resolvePackIdsForFrameworks } from '../lib/vendor/frameworkPacks';
import { UNSUPPORTED_AUTHORITY_CLAIM_RE } from '../lib/vendor/safePackWording';
import { parseFrameworksParam } from '../lib/vendor/fastTrackTriage';
import { deriveSetupChecklist } from '../lib/setupProgress';

describe('US buyer packs', () => {
  it('offers baseline, healthcare and payments starting sets', () => {
    expect(US_BUYER_PACKS.map((p) => [p.id, p.frameworks])).toEqual([
      ['us_baseline', ['soc2', 'nist_csf_2']],
      ['us_healthcare', ['soc2', 'nist_csf_2', 'hipaa']],
      ['us_payments', ['soc2', 'nist_csf_2', 'pci_dss_4']],
    ]);
  });

  it('uses only assessment packs that exist and that the wizard accepts', () => {
    const catalog = new Set(FRAMEWORK_CATALOG.map((f) => f.id));
    for (const pack of US_BUYER_PACKS) {
      for (const f of pack.frameworks) expect(catalog.has(f)).toBe(true);
      expect(parseFrameworksParam(pack.frameworks.join(','))).toEqual(pack.frameworks);
      expect(resolvePackIdsForFrameworks([...pack.frameworks])).toHaveLength(pack.frameworks.length);
    }
  });

  it('counts the unique questions a vendor would receive', () => {
    for (const pack of US_BUYER_PACKS) {
      const expected = buildQuestionsForPackIds(
        resolvePackIdsForFrameworks([...pack.frameworks]),
      ).length;
      expect(buyerPackQuestionCount(pack)).toBe(expected);
      expect(expected).toBeGreaterThan(0);
    }
    const baseline = buyerPackQuestionCount(US_BUYER_PACKS[0]);
    expect(buyerPackQuestionCount(US_BUYER_PACKS[1])).toBeGreaterThanOrEqual(baseline);
    expect(buyerPackQuestionCount(US_BUYER_PACKS[2])).toBeGreaterThanOrEqual(baseline);
  });

  it('respects the workspace pack-version defaults', () => {
    const baseline = US_BUYER_PACKS[0];
    expect(buyerPackQuestionCount(baseline, { nist_csf_2: 'nist_csf_2@1.1' })).toBeLessThanOrEqual(
      buyerPackQuestionCount(baseline),
    );
  });

  it('recognises a selection only when it matches a pack exactly', () => {
    expect(buyerPackForFrameworks(['nist_csf_2', 'soc2'])?.id).toBe('us_baseline');
    expect(buyerPackForFrameworks(['hipaa', 'soc2', 'nist_csf_2'])?.id).toBe('us_healthcare');
    expect(buyerPackForFrameworks(['soc2'])).toBeNull();
    expect(buyerPackForFrameworks(['soc2', 'nist_csf_2', 'iso27001'])).toBeNull();
    expect(buyerPackForFrameworks([])).toBeNull();
  });

  it('ignores unknown pack ids', () => {
    expect(getBuyerPack('us_payments')?.name).toBe('US payments');
    expect(getBuyerPack('eu_baseline')).toBeNull();
    expect(getBuyerPack(null)).toBeNull();
  });

  it('makes no authority claim in its wording', () => {
    for (const pack of US_BUYER_PACKS) {
      expect(`${pack.name} ${pack.description}`).not.toMatch(UNSUPPORTED_AUTHORITY_CLAIM_RE);
      expect(`${pack.name} ${pack.description}`).not.toMatch(/complian(t|ce)/i);
    }
  });
});

describe('setup checklist: first assessment shortcut', () => {
  const input = {
    org: { name: 'Acme', industry: 'SaaS' },
    pendingTeammateInviteCount: 0,
    role: 'admin',
  };
  const primaryIds = (vendorCount: number, assessmentCount: number) =>
    deriveSetupChecklist({ ...input, vendorCount, assessmentCount })
      .filter((i) => i.primary)
      .map((i) => i.id);

  it('points at the first vendor, then the first assessment, then nothing', () => {
    expect(primaryIds(0, 0)).toEqual(['firstVendor']);
    expect(primaryIds(1, 0)).toEqual(['firstAssessment']);
    expect(primaryIds(1, 1)).toEqual([]);
  });
});
