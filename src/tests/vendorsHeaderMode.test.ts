import { describe, expect, it } from 'vitest';
import { deriveVendorsHeaderMode } from '../lib/vendor/vendorsHeaderMode';

const free = (vendorCount: number) => ({ planName: 'Free', vendorCount, vendorCap: 5 });

describe('deriveVendorsHeaderMode', () => {
  it('empty workspace: full header and the plan banner', () => {
    expect(deriveVendorsHeaderMode({ loading: false, activeVendorCount: 0, planMeter: free(0) })).toEqual({
      compact: false,
      showPlanLine: false,
      showPlanBanner: true,
    });
  });

  it('vendors below the limit: compact, plan line, no banner', () => {
    expect(deriveVendorsHeaderMode({ loading: false, activeVendorCount: 2, planMeter: free(2) })).toEqual({
      compact: true,
      showPlanLine: true,
      showPlanBanner: false,
    });
  });

  it('one below the limit still shows the line; at the limit the banner takes over', () => {
    expect(deriveVendorsHeaderMode({ loading: false, activeVendorCount: 4, planMeter: free(4) }).showPlanLine).toBe(true);
    expect(deriveVendorsHeaderMode({ loading: false, activeVendorCount: 5, planMeter: free(5) })).toEqual({
      compact: true,
      showPlanLine: false,
      showPlanBanner: true,
    });
    expect(deriveVendorsHeaderMode({ loading: false, activeVendorCount: 6, planMeter: free(6) }).showPlanBanner).toBe(true);
  });

  it('plan unknown: compact header, neither line nor banner', () => {
    expect(deriveVendorsHeaderMode({ loading: false, activeVendorCount: 3, planMeter: null })).toEqual({
      compact: true,
      showPlanLine: false,
      showPlanBanner: false,
    });
  });

  it('while loading the header is already compact', () => {
    expect(deriveVendorsHeaderMode({ loading: true, activeVendorCount: 0, planMeter: null }).compact).toBe(true);
    expect(deriveVendorsHeaderMode({ loading: true, activeVendorCount: 0, planMeter: free(2) })).toEqual({
      compact: true,
      showPlanLine: true,
      showPlanBanner: false,
    });
  });

  it('never shows the meter twice', () => {
    for (const loading of [true, false]) {
      for (const count of [0, 1, 5, 9]) {
        const mode = deriveVendorsHeaderMode({ loading, activeVendorCount: count, planMeter: free(count) });
        expect(mode.showPlanLine && mode.showPlanBanner).toBe(false);
        expect(mode.showPlanLine || mode.showPlanBanner).toBe(true);
      }
    }
  });
});
