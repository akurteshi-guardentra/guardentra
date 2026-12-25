import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PortalAiFileNotice, portalAiFileNoticeShown } from '../components/portal/PortalAiFileNotice';

describe('#437: vendor notice that AI review may read uploaded files', () => {
  it('is shown only when the server said exactly true for both uploads and file reading', () => {
    expect(portalAiFileNoticeShown({ uploadsEnabled: true, aiFileReading: true })).toBe(true);
    for (const body of [
      {},
      { uploadsEnabled: true },
      { aiFileReading: true },
      { uploadsEnabled: false, aiFileReading: true },
      { uploadsEnabled: true, aiFileReading: false },
      { uploadsEnabled: true, aiFileReading: 'true' },
      { uploadsEnabled: 1, aiFileReading: true },
    ]) {
      expect(portalAiFileNoticeShown(body)).toBe(false);
    }
  });

  it('names the requesting company and the AI provider', () => {
    render(<PortalAiFileNotice requesterOrgName="Acme Bank" />);
    expect(screen.getByTestId('portal-ai-file-notice')).toHaveTextContent(
      'Documents you upload are shared with Acme Bank for this assessment. Acme Bank may use Guardentra’s AI-assisted review, which sends text from your documents to Guardentra’s AI provider (Google) to help their reviewer. The AI does not make the decision.',
    );
  });

  it('reads as a sentence when the company name is not known', () => {
    render(<PortalAiFileNotice requesterOrgName="Requesting organization" />);
    expect(screen.getByTestId('portal-ai-file-notice')).toHaveTextContent(
      'Documents you upload are shared with the requesting organization for this assessment. The requesting organization may use',
    );
  });

  it('is wired into the vendor upload screen from the session answer', () => {
    const portal = readFileSync(path.join(process.cwd(), 'src/pages/VendorPortal.tsx'), 'utf8');
    expect(portal).toContain('setAiFileReading(portalAiFileNoticeShown(body))');
    expect(portal).toContain('{aiFileReading ? <PortalAiFileNotice requesterOrgName={branding.requesterOrgName} /> : null}');
  });
});
