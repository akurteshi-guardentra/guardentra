import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import {
  LEGAL_PAGES,
  LEGAL_PAGES_MODE,
  isApprovedMeta,
  isLocalHostname,
  legalFooterLinks,
  legalPageAt,
  legalPagesMode,
  type LegalPageMeta,
} from '../lib/legal/legalIndex';
import {
  findBlanks,
  isCompleteDocument,
  legalTexts,
  loadLegalDocument,
  type LegalDocument,
} from '../lib/legal/legalContent';
import { LegalDocumentView, LegalPage, formatEffectiveDate } from '../pages/LegalPage';
import { PublicFooter } from '../components/public/PublicChrome';
import { UNSUPPORTED_AUTHORITY_CLAIM_RE } from '../lib/vendor/safePackWording';

const ROOT = path.resolve(__dirname, '../..');
const HOSTED = 'guardentra.com';

const approved = (meta: LegalPageMeta): LegalPageMeta => ({ ...meta, status: 'approved', version: '1.0', effectiveDate: '2027-01-05' });

/** The same entries as drafts, for the rules that apply to a page that is not approved. */
const asDraft = (meta: LegalPageMeta): LegalPageMeta => ({ ...meta, status: 'draft', version: '', effectiveDate: '' });
const DRAFTS = LEGAL_PAGES.map(asDraft);
const SECURITY = LEGAL_PAGES.find((page) => page.slug === 'security')!;

const COMPLETE: LegalDocument = {
  slug: 'privacy',
  source: 'test',
  intro: ['A complete text.'],
  sections: [{ heading: '1. Who we are', blocks: [{ kind: 'p', text: 'Example Company.' }] }],
  openItems: [],
};

describe('legal pages switch', () => {
  it('is off unless the build switch says true or preview', () => {
    expect(legalPagesMode(undefined)).toBe('off');
    expect(legalPagesMode('')).toBe('off');
    expect(legalPagesMode('false')).toBe('off');
    expect(legalPagesMode('yes')).toBe('off');
    expect(legalPagesMode(' TRUE ')).toBe('on');
    expect(legalPagesMode('1')).toBe('on');
    expect(legalPagesMode('preview')).toBe('preview');
    // The test build has no switch.
    expect(LEGAL_PAGES_MODE).toBe('off');
  });

  it('shows nothing while the switch is off, even for an approved page', () => {
    const pages = LEGAL_PAGES.map(approved);
    for (const page of pages) expect(legalPageAt(page.path, 'off', HOSTED, pages)).toBeNull();
    expect(legalFooterLinks('off', HOSTED, pages)).toEqual([]);
  });

  it('shows no draft on a hosted address, with the switch on or on preview', () => {
    for (const mode of ['on', 'preview'] as const) {
      for (const page of DRAFTS) expect(legalPageAt(page.path, mode, HOSTED, DRAFTS)).toBeNull();
      expect(legalFooterLinks(mode, HOSTED, DRAFTS)).toEqual([]);
      expect(legalFooterLinks(mode, 'guardentra--guardentra-staging.us-east4.hosted.app', DRAFTS)).toEqual([]);
      // The real list: Security is still a draft and is never shown on a hosted address.
      expect(SECURITY.status).toBe('draft');
      expect(legalPageAt('/security', mode, HOSTED)).toBeNull();
      expect(legalFooterLinks(mode, HOSTED).map((p) => p.slug)).not.toContain('security');
    }
  });

  it('shows drafts in preview on a local address only', () => {
    expect(isLocalHostname('localhost')).toBe(true);
    expect(isLocalHostname('127.0.0.1')).toBe(true);
    expect(isLocalHostname('localhost.guardentra.com')).toBe(false);
    expect(legalPageAt('/privacy', 'preview', '127.0.0.1', DRAFTS)?.view).toBe('draft-preview');
    expect(legalPageAt('/Terms/', 'preview', 'localhost', DRAFTS)?.meta.slug).toBe('terms');
    expect(legalPageAt('/privacy', 'on', '127.0.0.1', DRAFTS)).toBeNull();
    expect(legalPageAt('/privacy/extra', 'preview', '127.0.0.1', DRAFTS)).toBeNull();
    expect(legalFooterLinks('preview', 'localhost', DRAFTS).map((p) => p.linkLabel)).toEqual(['Privacy', 'Terms', 'Security']);
    expect(legalPageAt('/security', 'preview', '127.0.0.1')?.view).toBe('draft-preview');
    expect(legalPageAt('/security', 'on', '127.0.0.1')).toBeNull();
  });

  it('publishes a page only when it is approved with a version and a date', () => {
    const [privacy, terms] = DRAFTS;
    const pages = [approved(privacy), terms];
    expect(legalPageAt('/privacy', 'on', HOSTED, pages)?.view).toBe('published');
    expect(legalPageAt('/terms', 'on', HOSTED, pages)).toBeNull();
    expect(legalFooterLinks('on', HOSTED, pages).map((p) => p.slug)).toEqual(['privacy']);
    expect(isApprovedMeta({ ...approved(privacy), version: ' ' })).toBe(false);
    expect(isApprovedMeta({ ...approved(privacy), effectiveDate: 'January 2027' })).toBe(false);
    expect(isApprovedMeta({ ...approved(privacy), effectiveDate: '2027-13-45' })).toBe(false);
    expect(isApprovedMeta({ ...approved(privacy), effectiveDate: '2027-02-30' })).toBe(false);
    expect(isApprovedMeta({ ...privacy, version: '1.0', effectiveDate: '2027-01-05' })).toBe(false);
  });
});

describe('legal texts', () => {
  it('finds blanks in every kind of block', () => {
    const doc: LegalDocument = {
      ...COMPLETE,
      sections: [
        {
          heading: 'A [heading]',
          blocks: [
            { kind: 'p', text: 'By [legal entity name], a [entity type and state] company.' },
            { kind: 'list', items: ['fine', 'within [30] days'] },
            { kind: 'table', head: ['Data', 'Kept for'], rows: [['Backups', '[period]']] },
          ],
        },
      ],
    };
    expect(findBlanks(doc)).toEqual(['[heading]', '[legal entity name]', '[entity type and state]', '[30]', '[period]']);
    expect(isCompleteDocument(doc)).toBe(false);
    expect(isCompleteDocument(COMPLETE)).toBe(true);
    expect(isCompleteDocument({ ...COMPLETE, openItems: ['Counsel to decide.'] })).toBe(false);
    // Other signs of an unfinished text.
    const withBlock = (text: string): LegalDocument => ({ ...COMPLETE, sections: [{ heading: '1. A', blocks: [{ kind: 'p', text }] }] });
    for (const text of ['', '   ', 'TBD', 'Kept for ____ days', 'By {{entity}}', 'Contact <email>']) {
      expect(isCompleteDocument(withBlock(text)), text).toBe(false);
    }
    expect(isCompleteDocument({ ...COMPLETE, sections: [{ heading: '1. A', blocks: [] }] })).toBe(false);
    expect(isCompleteDocument({ ...COMPLETE, sections: [{ heading: '1. A', blocks: [{ kind: 'list', items: [] }] }] })).toBe(false);
  });

  it('keeps every page a draft until its text is complete', async () => {
    for (const meta of LEGAL_PAGES) {
      const doc = await loadLegalDocument(meta.slug);
      expect(doc.slug).toBe(meta.slug);
      // The rule that stops a half-finished text going out: approved means complete.
      if (isApprovedMeta(meta) || meta.status === 'approved') expect(isCompleteDocument(doc)).toBe(true);
    }
  });

  it('holds no wording at all until a text is approved (the repository is public)', async () => {
    const drafts = LEGAL_PAGES.filter((meta) => meta.status !== 'approved');
    // Privacy and Terms are approved (version 1.0); Security is still a draft.
    expect(drafts.map((meta) => meta.slug)).toEqual(['security']);
    for (const meta of drafts) {
      const doc = await loadLegalDocument(meta.slug);
      expect(doc.sections).toEqual([]);
      expect(doc.intro).toEqual([]);
      expect(legalTexts(doc)).toEqual([]);
      expect(isCompleteDocument(doc)).toBe(false);
    }
    // An empty text is never complete, even with nothing left open.
    expect(isCompleteDocument({ ...COMPLETE, sections: [] })).toBe(false);
  });

  it('publishes Privacy and Terms as version 1.0 with complete texts', async () => {
    for (const slug of ['privacy', 'terms'] as const) {
      const meta = LEGAL_PAGES.find((page) => page.slug === slug)!;
      expect(isApprovedMeta(meta)).toBe(true);
      expect(meta.version).toBe('1.0');
      const doc = await loadLegalDocument(slug);
      expect(isCompleteDocument(doc)).toBe(true);
      expect(findBlanks(doc)).toEqual([]);
      expect(legalPageAt(meta.path, 'on', HOSTED)).toEqual({ meta, view: 'published' });
    }
    expect(legalFooterLinks('on', HOSTED).map((page) => page.slug)).toEqual(['privacy', 'terms']);
  });

  it('makes no certification or authority claim in a published text', async () => {
    // Allowed and nothing else: the company's legal name, which is spelled "GuardEntra, Inc.",
    // and the two places in the Terms that say the service gives NO certification.
    const DISCLAIMERS = [
      'compliance assessments do not constitute formal certification;',
      'Guardentra does not provide legal advice, regulatory certification, or guarantees against cybersecurity incidents.',
    ];
    let disclaimers = 0;
    for (const meta of LEGAL_PAGES) {
      let text = legalTexts(await loadLegalDocument(meta.slug)).join('\n');
      for (const sentence of DISCLAIMERS) {
        disclaimers += text.split(sentence).length - 1;
        text = text.split(sentence).join('');
      }
      text = text.split('GuardEntra, Inc.').join('');
      expect(text).not.toMatch(UNSUPPORTED_AUTHORITY_CLAIM_RE);
      expect(text).not.toMatch(/FedRAMP|HIPAA compliant|tamper-(proof|evident)|malware-scanned/i);
      // The product is written "Guardentra"; the other spelling is the legal name only.
      expect(text).not.toMatch(/GuardEntra/);
    }
    expect(disclaimers).toBe(2);
  });
});

describe('legal page', () => {
  it('formats the effective date without shifting the day', () => {
    expect(formatEffectiveDate('2027-01-05')).toBe('5 January 2027');
    expect(formatEffectiveDate('soon')).toBe('soon');
  });

  it('shows a published page with its date and version and no draft banner', () => {
    const meta = approved(LEGAL_PAGES[0]);
    render(
      <MemoryRouter>
        <LegalDocumentView meta={meta} view="published" doc={COMPLETE} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Privacy Policy');
    expect(screen.getByTestId('legal-version')).toHaveTextContent('Effective 5 January 2027 · Version 1.0');
    expect(screen.queryByTestId('legal-draft-banner')).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: '1. Who we are' })).toBeInTheDocument();
  });

  it('marks a draft preview as a draft and lists what is open', () => {
    const doc: LegalDocument = {
      ...COMPLETE,
      sections: [{ heading: '13. Limitation of liability', blocks: [{ kind: 'p', text: '[Liability wording and cap]' }] }],
      openItems: ['Counsel to draft.', 'Owner to decide.'],
    };
    render(
      <MemoryRouter>
        <LegalDocumentView meta={LEGAL_PAGES[1]} view="draft-preview" doc={doc} />
      </MemoryRouter>,
    );
    const banner = screen.getByTestId('legal-draft-banner');
    expect(banner).toHaveTextContent('Draft for legal review. Not published and not in effect.');
    expect(banner).toHaveTextContent('1 blank in [square brackets] and 2 open questions');
    expect(screen.queryByTestId('legal-version')).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: '13. Limitation of liability' })).toBeInTheDocument();
  });

  it('answers "Page not found" when an approved page has no finished text', async () => {
    // The entry says approved, but no approved text was added for it.
    render(
      <MemoryRouter>
        <LegalPage meta={approved(SECURITY)} view="published" />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Page not found'));
  });

  it('adds no legal link to the footer while the pages are off', () => {
    render(
      <MemoryRouter>
        <PublicFooter />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('navigation', { name: 'Legal' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Privacy' })).toBeNull();
    expect(screen.getByRole('link', { name: /Status/ })).toBeInTheDocument();
  });
});

describe('legal pages in the hosted configurations', () => {
  it('sets the switch to "true" for the build, and never to preview', () => {
    const files = readdirSync(ROOT).filter((name) => /^apphosting.*\.ya?ml$/.test(name));
    for (const name of ['apphosting.staging.yaml', 'apphosting.prod.yaml', 'apphosting.production.yaml']) {
      expect(files).toContain(name);
    }
    for (const name of files) {
      const source = readFileSync(path.join(ROOT, name), 'utf8');
      const hits = source.match(/^\s*- variable: VITE_FEATURE_LEGAL_PAGES\n\s*value: "([^"]*)"\n\s*availability:\n\s*- BUILD\n/gm) ?? [];
      // A build made with "preview" contains unapproved drafts, so only "true" may be deployed.
      expect(source).not.toMatch(/VITE_FEATURE_LEGAL_PAGES[\s\S]{0,40}preview/);
      if (/VITE_FEATURE_LEGAL_PAGES/.test(source.replace(/^\s*#.*$/gm, ''))) {
        expect(hits).toHaveLength(1);
        expect(hits[0]).toContain('value: "true"');
      }
    }
  });

  it('keeps Firebase and sign-in state out of the pages', () => {
    for (const file of ['../pages/LegalPage.tsx', '../lib/legal/legalIndex.ts', '../lib/legal/legalContent.ts']) {
      const source = readFileSync(path.resolve(__dirname, file), 'utf8');
      expect(source).not.toMatch(/from ['"][^'"]*(AuthContext|firebase)[^'"]*['"]/);
    }
  });
});
