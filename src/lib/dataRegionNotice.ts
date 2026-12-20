/**
 * Wording for the Settings "Data region" card.
 *
 * Kept deliberately narrow (see docs/trust/DATA_HANDLING_AND_SERVICES.md): the
 * product must not promise EU-only, US-only or customer-selected residency from
 * repository code, and must not hint at features that are not decided. So the card
 * says only what is certain: no choice of region is offered, and a recorded "EU"
 * value moved no data. It does not say who recorded it or how: the field can also
 * be written through the API, so the card cannot know.
 */
export interface DataRegionNotice {
  statement: string;
  /** Present only when the organization has "eu" recorded. */
  earlierSetting: string | null;
}

/**
 * Only `eu` gets a note: every organization is created with `us` by default
 * (src/lib/orgBootstrap.ts), so `us` says nothing about what anyone chose.
 */
export function dataRegionNotice(orgDataRegion: unknown): DataRegionNotice {
  return {
    statement: 'Guardentra does not offer a choice of data region. There is nothing to set here.',
    earlierSetting:
      orgDataRegion === 'eu'
        ? 'Your organization has "EU" recorded from an earlier version of this setting. That record did not move or relocate any data.'
        : null,
  };
}
