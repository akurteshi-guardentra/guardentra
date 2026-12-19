/**
 * US buyer packs: one-click starting sets for the assessment wizard.
 *
 * A buyer pack is only a named selection of the existing Guardentra-authored
 * assessment packs (frameworkPacks.ts). It adds no questions of its own and
 * makes no claim about any standard; the wording rules in safePackWording.ts
 * apply to every label here.
 */
import type { FrameworkId } from './types';
import { buildQuestionsForPackIds, resolvePackIdsForFrameworks } from './frameworkPacks';

export type BuyerPackId = 'us_baseline' | 'us_healthcare' | 'us_payments';

export interface BuyerPack {
  id: BuyerPackId;
  name: string;
  /** Who this starting set is for, in the buyer's words. */
  description: string;
  frameworks: FrameworkId[];
}

export const US_BUYER_PACKS: BuyerPack[] = [
  {
    id: 'us_baseline',
    name: 'US baseline',
    description: 'Most software and service vendors. Guardentra SOC 2 and NIST CSF 2.0 packs.',
    frameworks: ['soc2', 'nist_csf_2'],
  },
  {
    id: 'us_healthcare',
    name: 'US healthcare',
    description: 'Vendors that handle protected health information. Adds the Guardentra HIPAA pack.',
    frameworks: ['soc2', 'nist_csf_2', 'hipaa'],
  },
  {
    id: 'us_payments',
    name: 'US payments',
    description: 'Vendors that store, process or transmit card data. Adds the Guardentra PCI DSS 4.0 pack.',
    frameworks: ['soc2', 'nist_csf_2', 'pci_dss_4'],
  },
];

export function getBuyerPack(id: string | null | undefined): BuyerPack | null {
  return US_BUYER_PACKS.find((p) => p.id === id) || null;
}

/** The buyer pack whose selection is exactly these frameworks, in any order. */
export function buyerPackForFrameworks(frameworks: readonly FrameworkId[]): BuyerPack | null {
  const chosen = new Set(frameworks);
  return (
    US_BUYER_PACKS.find(
      (p) => p.frameworks.length === chosen.size && p.frameworks.every((f) => chosen.has(f)),
    ) || null
  );
}

/** Unique questions the vendor would get, after duplicates across packs are removed. */
export function buyerPackQuestionCount(
  pack: BuyerPack,
  packDefaults: Partial<Record<FrameworkId, string>> = {},
): number {
  const packIds = resolvePackIdsForFrameworks([...pack.frameworks], packDefaults);
  return packIds.length ? buildQuestionsForPackIds(packIds).length : 0;
}
