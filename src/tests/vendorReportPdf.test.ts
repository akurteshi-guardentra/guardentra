// @vitest-environment node
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  REPORT_DRAFT_NOTICE,
  REPORT_REPLACED_NOTICE,
  REPORT_SCOPE_NOTE,
  REPORT_TEXT_LIMIT,
  REPORT_TRUNCATED_MARK,
  limitReportText,
  UNANSWERED_LABEL,
  buildVendorReportModel,
  buildVendorReportPdf,
  brandedText,
  reportBrandLine,
  toPdfSafeText,
  vendorReportFileName,
  wrapText,
  type ReportBlock,
  type VendorReportPdfInput,
} from '../lib/vendor/vendorReportPdf';
import { ANSWERS_ONLY_PACKET_LABEL, NO_DECISION_RECORDED_LABEL } from '../lib/vendor/reportExport';
import { UNSUPPORTED_AUTHORITY_CLAIM_RE } from '../lib/vendor/safePackWording';

const base: VendorReportPdfInput = {
  vendorName: 'Acme Cloud',
  assessmentId: 'assess_1',
  frameworksLabel: 'SOC 2, NIST CSF 2.0',
  outcome: null,
  exceptions: [{ question: 'Do you enforce MFA?', reason: 'Answered No', answer: 'No' }],
  answers: [
    { category: 'Access Control', question: 'Do you enforce MFA?', answer: 'No', evidenceCount: 0 },
    {
      category: 'Access Control',
      question: 'Do you review access quarterly?',
      answer: 'Yes',
      comment: 'Reviewed each quarter by IT.',
      evidenceCount: 2,
    },
    { category: 'Data Protection', question: 'Is data encrypted at rest?', answer: ['AES-256', 'KMS'] },
    { category: 'Data Protection', question: 'Do you run DLP?', answer: '' },
  ],
  generatedAt: '2026-12-21T10:30:00.000Z',
};

const decided: VendorReportPdfInput = {
  ...base,
  outcome: 'conditional',
  decidedBy: 'Dana Reviewer',
  decidedAt: '2026-12-21T09:00:00.000Z',
  decisionNotes: 'MFA must be enforced within 30 days.',
  residualRiskLevel: 'Medium',
  remediationOwner: 'Vendor CISO',
  remediationDueAt: '2027-01-20T00:00:00.000Z',
  nextReviewAt: '2027-12-21T00:00:00.000Z',
  reviewCadence: 'semi_annual',
};

function allText(blocks: ReportBlock[]): string {
  return blocks
    .map((b) => {
      if (b.kind === 'title') return `${b.text} ${b.subtitle}`;
      if (b.kind === 'facts') return b.rows.map((r) => r.join(': ')).join('\n');
      if (b.kind === 'table') return [...b.columns.map((c) => c.label), ...b.rows.flat(), b.empty].join('\n');
      return b.text;
    })
    .join('\n');
}

function facts(blocks: ReportBlock[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const b of blocks) if (b.kind === 'facts') for (const [k, v] of b.rows) out[k] = v;
  return out;
}

/** Text drawn in the PDF: pdf-lib writes hex strings inside deflated streams. */
function pdfText(bytes: Uint8Array): string {
  const buf = Buffer.from(bytes);
  let out = '';
  let from = 0;
  for (;;) {
    const start = buf.indexOf('stream\n', from);
    if (start < 0) break;
    const end = buf.indexOf('endstream', start);
    if (end < 0) break;
    try {
      const inflated = inflateSync(buf.subarray(start + 7, end)).toString('latin1');
      for (const m of inflated.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) {
        out += `${Buffer.from(m[1], 'hex').toString('latin1')}\n`;
      }
    } catch {
      // not a deflated content stream
    }
    from = end + 9;
  }
  return out;
}

describe('vendor report content rules', () => {
  it('without a recorded decision the report is a DRAFT and shows no decision fields', () => {
    const blocks = buildVendorReportModel({
      ...base,
      // An unsaved form selection must never leak in through these fields.
      decidedBy: 'Dana Reviewer',
      decidedAt: '2026-12-21T09:00:00.000Z',
      residualRiskLevel: 'Low',
      decisionNotes: 'Looks fine',
      approvalBasis: 'answers_only',
    });
    const text = allText(blocks);
    expect(blocks[0]).toMatchObject({ kind: 'title', text: 'Vendor assessment report (DRAFT)' });
    expect(blocks[1]).toEqual({ kind: 'notice', tone: 'draft', text: REPORT_DRAFT_NOTICE });
    expect(facts(blocks).Outcome).toBe(NO_DECISION_RECORDED_LABEL);
    for (const leaked of ['Dana Reviewer', 'Decided by', 'Residual risk', 'Looks fine', 'Approval basis']) {
      expect(text).not.toContain(leaked);
    }
  });

  it('treats a blank outcome as no decision', () => {
    expect(buildVendorReportModel({ ...decided, outcome: '   ' })[0]).toMatchObject({
      text: 'Vendor assessment report (DRAFT)',
    });
  });

  it('a recorded decision prints the decision, rationale and dates', () => {
    const blocks = buildVendorReportModel(decided);
    const f = facts(blocks);
    expect(blocks[0]).toMatchObject({ text: 'Vendor assessment report' });
    expect(blocks.some((b) => b.kind === 'notice' && b.tone === 'draft')).toBe(false);
    expect(f.Outcome).toBe('Approved with conditions');
    expect(f['Decided by']).toBe('Dana Reviewer');
    expect(f['Decided at']).toBe('Dec 21, 2026, 09:00 UTC');
    expect(f['Residual risk']).toBe('Medium');
    expect(f['Remediation due']).toBe('Jan 20, 2027');
    expect(f['Next review']).toBe('Dec 21, 2027 (cadence: semi annual)');
    expect(allText(blocks)).toContain('MFA must be enforced within 30 days.');
  });

  it('labels an answers-only approval, and only an approval', () => {
    const approved = buildVendorReportModel({ ...decided, outcome: 'approved', approvalBasis: 'answers_only' });
    expect(facts(approved)['Approval basis']).toBe(ANSWERS_ONLY_PACKET_LABEL);
    const rejected = buildVendorReportModel({ ...decided, outcome: 'rejected', approvalBasis: 'answers_only' });
    expect(facts(rejected)['Approval basis']).toBeUndefined();
  });

  it('counts answered questions and marks unanswered ones', () => {
    const blocks = buildVendorReportModel(base);
    expect(facts(blocks)['Questions answered']).toBe('3 of 4');
    expect(facts(blocks)['Exceptions flagged']).toBe('1');
    const text = allText(blocks);
    expect(text).toContain(UNANSWERED_LABEL);
    expect(text).toContain('AES-256, KMS');
    expect(text).toContain('Comment: Reviewed each quarter by IT.');
    expect(text).toContain('2 files');
  });

  it('groups answers by category in first-seen order', () => {
    const headings = buildVendorReportModel(base)
      .filter((b) => b.kind === 'heading')
      .map((b) => (b as { text: string }).text);
    expect(headings).toEqual([
      'Summary',
      'Exceptions (1)',
      'Vendor answers (4)',
      'Access Control',
      'Data Protection',
    ]);
  });

  it('always ends with the scope note and makes no authority claim', () => {
    for (const input of [base, decided]) {
      const blocks = buildVendorReportModel(input);
      expect(blocks[blocks.length - 1]).toEqual({ kind: 'notice', tone: 'info', text: REPORT_SCOPE_NOTE });
      const own = allText(buildVendorReportModel({ ...input, answers: [], exceptions: [] }));
      expect(own).not.toMatch(UNSUPPORTED_AUTHORITY_CLAIM_RE);
    }
  });

  it('prints an unknown outcome as text, including object property names', () => {
    expect(facts(buildVendorReportModel({ ...decided, outcome: 'constructor' })).Outcome).toBe('constructor');
  });

  it('handles an assessment with no questions and no exceptions', () => {
    const text = allText(buildVendorReportModel({ ...base, answers: [], exceptions: [] }));
    expect(text).toContain('No exceptions flagged.');
    expect(text).toContain('This assessment has no questions on record.');
  });
});

describe('vendor report text helpers', () => {
  it('replaces characters the built-in fonts cannot draw', () => {
    const ascii = (cp: number) => cp >= 32 && cp < 127;
    expect(toPdfSafeText('“Acme” — 北京\tok…', ascii)).toBe('"Acme" - ?? ok...');
    expect(toPdfSafeText('a\r\nb', ascii)).toBe('a\nb');
  });

  it('wraps by width and splits words that are too long', () => {
    const measure = (s: string) => s.length;
    expect(wrapText('one two three four', 9, measure)).toEqual(['one two', 'three', 'four']);
    expect(wrapText('abcdefghij kl', 4, measure)).toEqual(['abcd', 'efgh', 'ij', 'kl']);
    expect(wrapText('a\n\nb', 10, measure)).toEqual(['a', '', 'b']);
    for (const line of wrapText('x'.repeat(95) + ' yy ' + 'z'.repeat(41), 10, measure)) {
      expect(line.length).toBeLessThanOrEqual(10);
    }
  });

  it('splits a very long unbroken word in linear time', () => {
    const measure = (s: string) => s.length * 5;
    const started = Date.now();
    const lines = wrapText('A'.repeat(200_000), 100, measure);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(lines).toHaveLength(10_000);
    expect(lines.every((l) => l.length === 20)).toBe(true);
    // Variable widths: every line still fits.
    const wide = (s: string) => [...s].reduce((n, c) => n + (c === 'W' ? 9 : 3), 0);
    for (const line of wrapText('WiWiiWWWiiii'.repeat(300), 50, wide)) {
      expect(wide(line)).toBeLessThanOrEqual(50);
      expect(line.length).toBeGreaterThan(0);
    }
  });

  it('shortens text past the print limit and says so', () => {
    expect(limitReportText('short')).toBe('short');
    const long = limitReportText('x'.repeat(REPORT_TEXT_LIMIT + 1));
    expect(long).toBe(`${'x'.repeat(REPORT_TEXT_LIMIT)}${REPORT_TRUNCATED_MARK}`);
  });

  it('builds a safe file name', () => {
    expect(vendorReportFileName('Acme Cloud, Inc.', '2026-12-21T10:30:00.000Z')).toBe(
      'guardentra-vendor-report-acme-cloud-inc-2026-12-21.pdf',
    );
    expect(vendorReportFileName('../../etc/passwd', '2026-12-21T00:00:00.000Z')).toBe(
      'guardentra-vendor-report-etc-passwd-2026-12-21.pdf',
    );
    expect(vendorReportFileName('北京', '2026-12-21T00:00:00.000Z')).toBe(
      'guardentra-vendor-report-vendor-2026-12-21.pdf',
    );
  });
});

describe('vendor report PDF file', () => {
  it('produces a valid PDF with the report text', async () => {
    const bytes = await buildVendorReportPdf(decided);
    expect(Buffer.from(bytes.subarray(0, 5)).toString('latin1')).toBe('%PDF-');
    const doc = await PDFDocument.load(bytes);
    const pages = doc.getPageCount();
    expect(pages).toBeGreaterThanOrEqual(1);
    expect(pages).toBeLessThanOrEqual(2);
    expect(doc.getTitle()).toBe('Vendor assessment report - Acme Cloud');
    const text = pdfText(bytes);
    expect(text).toContain('Vendor assessment report');
    expect(text).toContain('Approved with conditions');
    expect(text).toContain('Dana Reviewer');
    expect(text).toContain(`Page 1 of ${pages}`);
    expect(text).toContain('Do you run DLP?');
    expect(text).not.toContain('DRAFT');
  });

  it('marks every page of an undecided report as DRAFT', async () => {
    const answers = Array.from({ length: 140 }, (_, i) => ({
      category: i % 2 ? 'Access Control' : 'Data Protection',
      question: `Question ${i + 1}: describe how the control operates in production, including owners and review frequency.`,
      answer: i % 7 === 0 ? '' : 'Yes',
      comment: i % 5 === 0 ? 'See the attached policy for details and the latest review notes.' : undefined,
      evidenceCount: i % 3,
    }));
    const bytes = await buildVendorReportPdf({ ...base, answers });
    const doc = await PDFDocument.load(bytes);
    const pages = doc.getPageCount();
    expect(pages).toBeGreaterThan(3);
    const text = pdfText(bytes);
    expect(text).toContain('Question 140:');
    expect(text.match(/Guardentra vendor assessment report \(DRAFT\)/g)?.length).toBe(pages);
    expect(text).toContain(`Page ${pages} of ${pages}`);
    for (const page of doc.getPages()) {
      expect(page.getSize()).toEqual({ width: 612, height: 792 });
    }
  });

  it('renders a 50,000-character unbroken answer quickly and marks it shortened', async () => {
    const started = Date.now();
    const bytes = await buildVendorReportPdf({
      ...base,
      answers: [{ category: 'Access Control', question: 'Paste', answer: 'k'.repeat(50_000) }],
    });
    expect(Date.now() - started).toBeLessThan(3000);
    // Wrapped lines lose their joining space, so compare without whitespace.
    const text = pdfText(bytes).replace(/\s/g, '');
    expect(text).toContain(REPORT_TRUNCATED_MARK.replace(/\s/g, ''));
    expect((text.match(/k/g) || []).length).toBeLessThan(REPORT_TEXT_LIMIT + 200);
  });

  it('says in the report when characters could not be printed', async () => {
    const clean = pdfText(await buildVendorReportPdf(decided)).replace(/\s/g, '');
    expect(clean).not.toContain('couldnotbeprinted');
    const bytes = await buildVendorReportPdf({
      ...decided,
      answers: [{ category: 'Access Control', question: 'Name?', answer: '東京 セキュリティ' }],
    });
    const text = pdfText(bytes).replace(/\s/g, '');
    expect(text).toContain(REPORT_REPLACED_NOTICE.replace(/\s/g, ''));
    // A long question beside the unprintable answer must not hide it.
    const beside = await buildVendorReportPdf({
      ...decided,
      answers: [{ category: 'Access Control', question: 'q '.repeat(2600), answer: '東京' }],
    });
    expect(pdfText(beside).replace(/\s/g, '')).toContain(REPORT_REPLACED_NOTICE.replace(/\s/g, ''));
    // The scope note stays last.
    expect(text.indexOf('couldnotbeprinted')).toBeLessThan(text.indexOf('notanauditopinion'));
    expect(text.indexOf('notanauditopinion')).toBeGreaterThan(0);
  });

  it('survives hostile and non-Latin input', async () => {
    const bytes = await buildVendorReportPdf({
      ...base,
      vendorName: '北京 <script>alert(1)</script> 🚀 ' + 'W'.repeat(400),
      decisionNotes: 'x',
      answers: [
        {
          category: 'Ünïcödé',
          question: 'A'.repeat(3000),
          answer: 'Zażółć gęślą jaźń\n\n\nline',
          comment: 'word '.repeat(4000),
        },
      ],
      exceptions: [{ question: '', reason: '', answer: undefined }],
    });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThan(1);
  });
});

describe('#359 company logo on the report', () => {
  // 2x1 PNG made by the server's own encoder.
  const LOGO_PNG = Uint8Array.from(
    atob(
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4AWP4z8Dwn4Hh/38AD/kD/dtv74kAAAAASUVORK5CYII=',
    ),
    (c) => c.charCodeAt(0),
  );

  it('embeds the logo when one is given', async () => {
    const plain = await buildVendorReportPdf(decided);
    const withLogo = await buildVendorReportPdf({ ...decided, requesterLogoPng: LOGO_PNG });
    const text = new TextDecoder('latin1').decode(withLogo);
    expect(text).toContain('/Subtype /Image');
    expect(new TextDecoder('latin1').decode(plain)).not.toContain('/Subtype /Image');
  });

  it('still builds the report when the logo bytes are unreadable', async () => {
    const bytes = await buildVendorReportPdf({
      ...decided,
      requesterLogoPng: new Uint8Array([1, 2, 3, 4]),
    });
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text.startsWith('%PDF-')).toBe(true);
    expect(text).not.toContain('/Subtype /Image');
  });
});

describe('partner brand on the report (co-branded and white-label)', () => {
  const LOGO_PNG = Uint8Array.from(
    atob(
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4AWP4z8Dwn4Hh/38AD/kD/dtv74kAAAAASUVORK5CYII=',
    ),
    (c) => c.charCodeAt(0),
  );
  const co = { mode: 'cobranded', partnerName: 'Northwind MSP' } as const;
  const white = { mode: 'whitelabel', partnerName: 'Northwind MSP' } as const;
  /** Everything a reader or a file inspector could see: drawn text and the file's own properties. */
  const everything = async (bytes: Uint8Array) => {
    // Loading must not rewrite the file's properties, or Producer would not be the file's own.
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    return [pdfText(bytes), doc.getTitle(), doc.getCreator(), doc.getProducer(), doc.getAuthor(), doc.getSubject()].join('\n');
  };

  it('names the brand line for each style and falls back without a partner name', () => {
    expect(reportBrandLine()).toBe('Guardentra');
    expect(reportBrandLine(null)).toBe('Guardentra');
    expect(reportBrandLine(co)).toBe('Northwind MSP with Guardentra');
    expect(reportBrandLine(white)).toBe('Northwind MSP');
    expect(reportBrandLine({ mode: 'whitelabel', partnerName: '  ' })).toBe('Guardentra');
    expect(brandedText('recorded in Guardentra.', { mode: 'whitelabel', partnerName: '' })).toBe('recorded in Guardentra.');
    expect(brandedText('recorded in Guardentra.', co)).toBe('recorded in Guardentra.');
    expect(brandedText('recorded in Guardentra.', white)).toBe('recorded in the assessment workspace.');
  });

  it('without a brand the report is unchanged', async () => {
    const at = { ...base, generatedAt: '2026-12-30T10:00:00.000Z' };
    const plain = await everything(await buildVendorReportPdf(at));
    expect(await everything(await buildVendorReportPdf({ ...at, brand: null }))).toBe(plain);
    expect(plain).toContain('Guardentra vendor assessment report (DRAFT)');
    expect(plain).not.toContain('Northwind');
  });

  it('co-branded: the partner stands beside Guardentra, head and foot', async () => {
    const text = await everything(await buildVendorReportPdf({ ...base, brand: co }));
    expect(text).toContain('Northwind MSP with Guardentra\n');
    expect(text).toContain('Northwind MSP with Guardentra vendor assessment report (DRAFT)');
    expect(text).toContain('records it in Guardentra.');
    expect(vendorReportFileName('Acme Cloud', '2026-12-21T00:00:00.000Z', co)).toBe(
      'guardentra-vendor-report-acme-cloud-2026-12-21.pdf',
    );
  });

  it('white-label: Guardentra is named nowhere, in a draft, a decided, a shortened or a "?" report', async () => {
    const inputs: VendorReportPdfInput[] = [
      { ...base, brand: white },
      { ...decided, brand: white },
      { ...base, brand: white, answers: [{ category: 'A', question: 'Q', answer: 'x'.repeat(REPORT_TEXT_LIMIT + 10) }] },
      { ...base, brand: white, answers: [{ category: 'A', question: '北京?', answer: 'Yes' }] },
      { ...decided, brand: { ...white, partnerLogoPng: LOGO_PNG }, requesterLogoPng: LOGO_PNG },
    ];
    for (const input of inputs) {
      const text = await everything(await buildVendorReportPdf(input));
      expect(text).toContain('Northwind MSP');
      expect(text.toLowerCase()).not.toContain('guardentra');
    }
    expect(allText(buildVendorReportModel({ ...base, brand: white })).toLowerCase()).not.toContain('guardentra');
    expect(allText(buildVendorReportModel({ ...base, brand: white }))).toContain('records it in the assessment workspace.');
    expect(vendorReportFileName('Acme Cloud', '2026-12-21T00:00:00.000Z', white)).toBe(
      'vendor-report-acme-cloud-2026-12-21.pdf',
    );
  });

  it('white-label keeps the content rules: draft notice, scope note, no decision fields', () => {
    const text = allText(buildVendorReportModel({ ...base, brand: white }));
    expect(text).toContain('DRAFT. No decision has been recorded');
    expect(text).toContain(REPORT_SCOPE_NOTE);
    expect(text).not.toContain('Decided by');
  });

  it('draws the partner logo, with and without the client logo, and survives an unreadable one', async () => {
    const images = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes).split('/Subtype /Image').length - 1;
    expect(images(await buildVendorReportPdf({ ...decided, brand: { ...co, partnerLogoPng: LOGO_PNG } }))).toBe(1);
    expect(
      images(await buildVendorReportPdf({ ...decided, brand: { ...white, partnerLogoPng: LOGO_PNG }, requesterLogoPng: LOGO_PNG })),
    ).toBe(2);
    const bad = await buildVendorReportPdf({ ...decided, brand: { ...white, partnerLogoPng: new Uint8Array([9, 9, 9]) } });
    expect(images(bad)).toBe(0);
    expect(pdfText(bad)).toContain('Northwind MSP');
  });

  it('a hostile partner name is printed as text and cannot break the file', async () => {
    const brand = { mode: 'whitelabel', partnerName: `<script>alert(1)</script> \u5317\u4eac ${'W'.repeat(400)}` } as const;
    const bytes = await buildVendorReportPdf({ ...decided, brand });
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThanOrEqual(1);
    expect(pdfText(bytes)).toContain('<script>alert');
  });
});
