// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { PublicFooter } from '../components/public/PublicChrome';

// The footer once said "© 2026" as fixed text, days before a release in January 2027.
describe('public footer year', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it.each([
    ['2027-01-04T09:00:00Z', '© 2027 Guardentra. All rights reserved.'],
    ['2028-06-15T12:00:00Z', '© 2028 Guardentra. All rights reserved.'],
  ])('on %s it shows %s', (now, line) => {
    vi.useFakeTimers({ now: new Date(now) });
    render(<PublicFooter />);
    expect(screen.getByText(line)).toBeTruthy();
  });
});
