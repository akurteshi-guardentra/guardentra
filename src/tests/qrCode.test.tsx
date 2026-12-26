import { render, screen } from '@testing-library/react';
import { encode } from 'uqr';
import { describe, expect, it } from 'vitest';
import QrCode from '../components/QrCode';

const uri = 'otpauth://totp/Guardentra:person%40example.test?secret=JBSWY3DPEHPK3PXP&issuer=Guardentra&algorithm=SHA1&digits=6';

/** Reads the drawn path back into rows of dark and light squares. */
function drawnSquares(svg: Element): boolean[][] {
  const size = Number(svg.getAttribute('viewBox')!.split(' ')[2]);
  const rows = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  for (const [, x, y] of svg.querySelector('path')!.getAttribute('d')!.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
    rows[Number(y)][Number(x)] = true;
  }
  return rows;
}

describe('QR code drawn in the page', () => {
  it('draws exactly the squares of the encoded address, with a light edge around them', () => {
    render(<QrCode value={uri} label="Setup code" />);
    const svg = screen.getByRole('img', { name: 'Setup code' });
    const drawn = drawnSquares(svg);
    expect(drawn).toEqual(encode(uri, { ecc: 'M', border: 4 }).data);
    expect(drawn.slice(0, 4).flat().some(Boolean)).toBe(false);
    expect(drawn.flat().some(Boolean)).toBe(true);
    // Dark on white whatever the theme.
    expect(svg.querySelector('rect')!.getAttribute('fill')).toBe('#fff');
    expect(svg.querySelector('path')!.getAttribute('fill')).toBe('#000');
  });

  it('does not put the secret address into the page as text or an outside image', () => {
    const { container } = render(<QrCode value={uri} label="Setup code" />);
    expect(container.innerHTML).not.toContain('JBSWY3DPEHPK3PXP');
    expect(container.querySelector('img, image, use')).toBeNull();
  });
});
