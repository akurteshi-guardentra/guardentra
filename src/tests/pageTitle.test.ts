import { describe, expect, it } from 'vitest';
import { formatTitle, titleForPath } from '../lib/pageTitle';

describe('page titles', () => {
  it('gives each live signed-in page its own tab title', () => {
    const paths = ['/dashboard', '/vendors', '/assessments', '/assessments/new', '/assessments/triage', '/audit-readiness', '/settings', '/pricing', '/docs'];
    const titles = paths.map((p) => titleForPath(p));
    expect(titles.every(Boolean)).toBe(true);
    expect(new Set(titles).size).toBe(paths.length);
  });

  it('matches exact routes only, so unknown addresses keep the default title', () => {
    expect(titleForPath('/assessments/triage')).toBe('Risk triage');
    expect(titleForPath('/assessments/abc')).toBeNull();
    expect(titleForPath('/settings/')).toBe('Settings');
    expect(titleForPath('/vendors/v1/impact')).toBe('Impact assessment');
    expect(titleForPath('/vendorsX')).toBeNull();
  });

  it('falls back to the product title for unknown or hidden routes', () => {
    expect(titleForPath('/risks')).toBeNull();
    expect(titleForPath('/vendors/legacy')).toBeNull();
    expect(formatTitle(null)).toBe('Guardentra | Where trust meets intelligence');
    expect(formatTitle('Vendors')).toBe('Vendors | Guardentra');
  });
});
