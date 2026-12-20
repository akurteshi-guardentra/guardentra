/**
 * Wording for the Settings "Data region" card.
 *
 * Kept deliberately narrow (see docs/trust/DATA_HANDLING_AND_SERVICES.md): the
 * product must not promise EU-only, US-only or customer-selected residency from
 * repository code, and must not hint at features that are not decided. So the card
 * says only what is certain: no choice of region is offered, and a value an
 * administrator set with the earlier control moved no data.
 */
export interface DataRegionNotice {
  statement: string;
  /** Present only when an administrator set a region with the earlier control. */
  earlierSetting: string | null;
}

/**
 * Only `eu` proves the earlier control was used: every organization is created
 * with `us` by default (src/lib/orgBootstrap.ts), so `us` says nothing about what
 * anyone chose and gets no note.
 */
export function dataRegionNotice(orgDataRegion: unknown): DataRegionNotice {
  return {
    statement: 'Guardentra does not offer a choice of data region. There is nothing to set here.',
    earlierSetting:
      orgDataRegion === 'eu'
        ? 'An administrator of your organization selected "EU" here with an earlier version of this setting. That selection is still recorded, but it did not move or relocate any data.'
        : null,
  };
}
