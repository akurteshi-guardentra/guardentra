/**
 * Wording for the Settings "Data region" card.
 *
 * Kept deliberately narrow (see docs/trust/DATA_HANDLING_AND_SERVICES.md): the
 * product must not promise EU-only, US-only or customer-selected residency from
 * repository code. So the card says only what is certain: no choice of region is
 * offered, and a preference recorded with the old "pin" control moved no data.
 */
export interface DataRegionNotice {
  statement: string;
  /** Present when the organization once recorded a region preference. */
  preference: string | null;
}

const PREFERENCE_NAME: Record<string, string> = { eu: 'EU', us: 'US' };

export function dataRegionNotice(orgPreference: unknown): DataRegionNotice {
  const name = typeof orgPreference === 'string' ? PREFERENCE_NAME[orgPreference] : undefined;
  return {
    statement:
      'Guardentra does not offer a choice of data region yet. Every workspace runs on the same hosting, and there is nothing to set here.',
    preference: name
      ? `Your organization recorded a preference for ${name} hosting. The preference is kept on record, but it did not move or relocate any data.`
      : null,
  };
}
