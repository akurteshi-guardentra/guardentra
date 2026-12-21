export interface VendorsPlanMeter {
  planName: string;
  vendorCount: number;
  vendorCap: number;
}

export interface VendorsHeaderMode {
  /** Compact header: no introduction sentence, tighter page spacing. */
  compact: boolean;
  /** One-line plan meter under the title, in place of the banner. */
  showPlanLine: boolean;
  /** Full-width plan banner above the stats (empty workspace, or limit reached). */
  showPlanBanner: boolean;
}

/**
 * How the top of the Vendors page is laid out. With vendors on the list the list
 * matters more than the introduction, so the header is compact and the plan meter
 * is one line under the title. The full banner stays for an empty workspace and at
 * the limit, where the upgrade offer belongs. While the list is loading the header
 * is already compact, so it does not change height for workspaces that have vendors.
 * The meter is never shown twice.
 */
export function deriveVendorsHeaderMode(input: {
  loading: boolean;
  activeVendorCount: number;
  planMeter: VendorsPlanMeter | null;
}): VendorsHeaderMode {
  const compact = input.loading || input.activeVendorCount > 0;
  const meter = input.planMeter;
  const belowLimit = Boolean(meter && meter.vendorCount < meter.vendorCap);
  const showPlanLine = compact && belowLimit;
  return { compact, showPlanLine, showPlanBanner: Boolean(meter) && !showPlanLine };
}
