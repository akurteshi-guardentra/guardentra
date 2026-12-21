// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PublicFooter } from '../components/public/PublicChrome';
import { STATUS_PAGE_URL } from '../lib/brand';

describe('public footer status link (#367)', () => {
  it('links to the externally hosted status page in a new tab', () => {
    render(<PublicFooter />);
    const link = screen.getByRole('link', { name: /status/i });
    expect(link.getAttribute('href')).toBe(STATUS_PAGE_URL);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(link.getAttribute('rel')).toContain('noreferrer');
  });

  it('points outside our own hosts, so it works while the app is down', () => {
    const host = new URL(STATUS_PAGE_URL).host;
    expect(STATUS_PAGE_URL.startsWith('https://')).toBe(true);
    expect(host).toBe('stats.uptimerobot.com');
    // The exact page: a typo in the page id would send visitors to someone else's page.
    expect(STATUS_PAGE_URL).toBe('https://stats.uptimerobot.com/mt8DGvLABk');
  });
});
