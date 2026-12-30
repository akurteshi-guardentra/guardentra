import { readFileSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { PublicFooter } from '../components/public/PublicChrome';
import { BRAND_LINE, BRAND_SLOGAN } from '../lib/brand';
import { formatTitle } from '../lib/pageTitle';
import { renderMailHtml } from '../../server/lib/mailHtml';

describe('brand slogan', () => {
  it('is the line the owner gave', () => {
    expect(BRAND_LINE).toBe('Guardentra: where trust meets intelligence');
    expect(BRAND_SLOGAN).toBe('Where trust meets intelligence');
  });

  it('is the title and link preview title of the page the server sends', () => {
    const html = readFileSync('index.html', 'utf8');
    expect(html).toContain(`<title>${formatTitle(null)}</title>`);
    expect(html).toContain(`<meta property="og:title" content="${BRAND_LINE}" />`);
    const description = /<meta name="description" content="([^"]+)"/.exec(html)![1];
    expect(html).toContain(`<meta property="og:description" content="${description}" />`);
  });

  it('stands in the footer of the public pages', () => {
    render(
      <MemoryRouter>
        <PublicFooter />
      </MemoryRouter>,
    );
    expect(screen.getByText(`${BRAND_LINE}.`)).toBeTruthy();
  });

  it('closes every email, after the line that names the customer', () => {
    const html = renderMailHtml({
      preview: 'p',
      greeting: 'Hello',
      paragraphs: ['One'],
      organizationName: 'Acme',
    } as any)!;
    expect(html).toContain(`Sent by Guardentra for Acme.<br>${BRAND_LINE}.</td>`);
  });
});
