/**
 * Vendor assessment report as a real PDF file (issue: first assessment in ten minutes).
 *
 * Two steps, so the content rules can be tested without rendering:
 *  1. buildVendorReportModel(): pure. Decides what the report may say.
 *  2. renderVendorReportPdf(): draws the model with pdf-lib, which is loaded only
 *     when someone downloads a report (it is not part of the first page load).
 *
 * The content rules are the decision packet's (reportExport.ts): a decision is
 * printed only once it is recorded; before that the report is a DRAFT and no
 * decision field appears.
 */
import {
  ANSWERS_ONLY_PACKET_LABEL,
  NO_DECISION_RECORDED_LABEL,
  formatPacketDay,
  formatPacketTimestamp,
  type DecisionPacketInput,
} from './reportExport';

export type VendorReportAnswer = {
  category: string;
  question: string;
  /** Empty or missing means the vendor did not answer. */
  answer?: string | string[];
  comment?: string;
  /** Number of files the vendor attached to this question. */
  evidenceCount?: number;
};

/**
 * A partner's (managed service provider's) brand on the report. `cobranded`
 * prints the partner beside Guardentra; `whitelabel` prints the partner only
 * and Guardentra is not named anywhere in the file.
 */
export type ReportBrand = {
  mode: 'cobranded' | 'whitelabel';
  partnerName: string;
  /** The partner's logo as PNG bytes; the name alone is printed without it. */
  partnerLogoPng?: Uint8Array;
};

export const PRODUCT_NAME = 'Guardentra';
/** What a white-label report says where the product would be named. */
export const WHITE_LABEL_PLACE = 'the assessment workspace';

/** The name printed at the head and foot of the report. */
export function reportBrandLine(brand?: ReportBrand | null): string {
  const partner = brand ? clean(brand.partnerName) : '';
  if (!brand || !partner) return PRODUCT_NAME;
  return brand.mode === 'whitelabel' ? partner : `${partner} with ${PRODUCT_NAME}`;
}

/** A white-label report with no partner name would be an unnamed report: it falls back to Guardentra's. */
export function isWhiteLabel(brand?: ReportBrand | null): boolean {
  return Boolean(brand && brand.mode === 'whitelabel' && clean(brand.partnerName));
}

/** Product wording for the reader: in a white-label report the product is not named. */
export function brandedText(text: string, brand?: ReportBrand | null): string {
  if (!isWhiteLabel(brand)) return text;
  return text
    .split(`in ${PRODUCT_NAME}`)
    .join(`in ${WHITE_LABEL_PLACE}`)
    .split(`See ${PRODUCT_NAME}`)
    .join(`See ${WHITE_LABEL_PLACE}`);
}

export type VendorReportPdfInput = DecisionPacketInput & {
  /** The partner brand this report carries, if any. */
  brand?: ReportBrand | null;
  /** The customer organization that requested the assessment. */
  requesterOrgName?: string;
  /**
   * The requesting company's logo as PNG bytes, printed beside the title. Left
   * out when the company has none; a logo that cannot be read is skipped, never
   * a reason for the report to fail.
   */
  requesterLogoPng?: Uint8Array;
  vendorCategory?: string;
  vendorCriticality?: string;
  assessmentStatus?: string;
  sentAt?: string;
  submittedAt?: string;
  dueAt?: string;
  answers: VendorReportAnswer[];
  /** ISO time; defaults to now. Passed in by tests for a stable result. */
  generatedAt?: string;
};

export type ReportBlock =
  | { kind: 'title'; text: string; subtitle: string }
  | { kind: 'heading'; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'notice'; tone: 'draft' | 'info'; text: string }
  | { kind: 'facts'; rows: [string, string][] }
  | { kind: 'table'; columns: { label: string; width: number }[]; rows: string[][]; empty: string };

export const REPORT_DRAFT_NOTICE =
  'DRAFT. No decision has been recorded for this assessment. This report is not an approval, rejection or remediation decision. A decision exists only once a reviewer records it in Guardentra.';

export const REPORT_SCOPE_NOTE =
  "This report records the vendor's own answers and, once one is recorded, the reviewer's decision. It is not an audit opinion and does not establish compliance with any standard.";

export const UNANSWERED_LABEL = 'Not answered';

const OUTCOME_LABELS: Record<string, string> = {
  approved: 'Approved',
  conditional: 'Approved with conditions',
  remediate: 'Remediation required',
  rejected: 'Rejected',
};

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function answerText(value: string | string[] | undefined): string {
  if (Array.isArray(value)) {
    const parts = value.map((v) => clean(v)).filter(Boolean);
    return parts.length ? parts.join(', ') : UNANSWERED_LABEL;
  }
  return clean(value) || UNANSWERED_LABEL;
}

export function isAnsweredForReport(value: string | string[] | undefined): boolean {
  return answerText(value) !== UNANSWERED_LABEL;
}

/** What the report says. Pure: no DOM, no PDF library. */
export function buildVendorReportModel(input: VendorReportPdfInput): ReportBlock[] {
  const outcome = clean(input.outcome);
  const recorded = outcome.length > 0;
  const generatedAt = input.generatedAt || new Date().toISOString();
  const vendorName = clean(input.vendorName) || 'Vendor';
  const answers = input.answers || [];
  const answeredCount = answers.filter((a) => isAnsweredForReport(a.answer)).length;

  const blocks: ReportBlock[] = [];
  blocks.push({
    kind: 'title',
    text: recorded ? 'Vendor assessment report' : 'Vendor assessment report (DRAFT)',
    subtitle: [
      vendorName,
      clean(input.requesterOrgName) ? `Prepared for ${clean(input.requesterOrgName)}` : '',
      `Generated ${formatPacketTimestamp(generatedAt)}`,
    ]
      .filter(Boolean)
      .join('  |  '),
  });

  if (!recorded) blocks.push({ kind: 'notice', tone: 'draft', text: brandedText(REPORT_DRAFT_NOTICE, input.brand) });

  blocks.push({ kind: 'heading', text: 'Summary' });
  const summary: [string, string][] = [
    ['Vendor', vendorName],
    ['Assessment packs', clean(input.frameworksLabel) || '-'],
    [
      'Outcome',
      recorded
        ? Object.prototype.hasOwnProperty.call(OUTCOME_LABELS, outcome)
          ? OUTCOME_LABELS[outcome]
          : outcome
        : NO_DECISION_RECORDED_LABEL,
    ],
  ];
  if (recorded && outcome === 'approved' && input.approvalBasis === 'answers_only') {
    summary.push(['Approval basis', ANSWERS_ONLY_PACKET_LABEL]);
  }
  if (clean(input.vendorCategory)) summary.push(['Category', clean(input.vendorCategory)]);
  if (clean(input.vendorCriticality)) summary.push(['Criticality', clean(input.vendorCriticality)]);
  if (clean(input.triageTier)) summary.push(['Review depth', clean(input.triageTier)]);
  if (clean(input.assessmentStatus)) summary.push(['Status', clean(input.assessmentStatus)]);
  if (clean(input.sentAt)) summary.push(['Sent', formatPacketDay(input.sentAt)]);
  if (clean(input.dueAt)) summary.push(['Due', formatPacketDay(input.dueAt)]);
  if (clean(input.submittedAt)) summary.push(['Submitted', formatPacketDay(input.submittedAt)]);
  summary.push(['Questions answered', `${answeredCount} of ${answers.length}`]);
  summary.push(['Exceptions flagged', String(input.exceptions.length)]);
  summary.push(['Assessment ID', clean(input.assessmentId) || '-']);
  blocks.push({ kind: 'facts', rows: summary });

  // Decision fields exist only for a recorded decision. Printing who "decided",
  // when, or an unsaved selection would read as a decision.
  if (recorded) {
    blocks.push({ kind: 'heading', text: 'Decision' });
    const decision: [string, string][] = [
      ['Decided by', clean(input.decidedBy) || '-'],
      ['Decided at', formatPacketTimestamp(input.decidedAt)],
      ['Residual risk', clean(input.residualRiskLevel) || '-'],
    ];
    if (clean(input.remediationOwner) || clean(input.remediationDueAt)) {
      decision.push(['Remediation owner', clean(input.remediationOwner) || '-']);
      decision.push(['Remediation due', formatPacketDay(input.remediationDueAt)]);
    }
    decision.push([
      'Next review',
      `${formatPacketDay(input.nextReviewAt)}${
        clean(input.reviewCadence) ? ` (cadence: ${clean(input.reviewCadence).replace(/_/g, ' ')})` : ''
      }`,
    ]);
    blocks.push({ kind: 'facts', rows: decision });
    blocks.push({ kind: 'heading', text: 'Conditions and rationale' });
    blocks.push({ kind: 'paragraph', text: clean(input.decisionNotes) || 'None recorded.' });
  }

  blocks.push({ kind: 'heading', text: `Exceptions (${input.exceptions.length})` });
  if (clean(input.exceptionsNote)) {
    blocks.push({ kind: 'notice', tone: 'info', text: clean(input.exceptionsNote) });
  }
  blocks.push({
    kind: 'table',
    columns: [
      { label: 'Question', width: 0.5 },
      { label: 'Why it is flagged', width: 0.28 },
      { label: 'Answer', width: 0.22 },
    ],
    rows: input.exceptions.map((e) => [clean(e.question), clean(e.reason), clean(e.answer) || '-']),
    empty: 'No exceptions flagged.',
  });

  const categories: string[] = [];
  for (const a of answers) {
    const c = clean(a.category) || 'Other';
    if (!categories.includes(c)) categories.push(c);
  }
  blocks.push({ kind: 'heading', text: `Vendor answers (${answers.length})` });
  if (!answers.length) {
    blocks.push({ kind: 'paragraph', text: 'This assessment has no questions on record.' });
  }
  for (const category of categories) {
    const rows = answers
      .filter((a) => (clean(a.category) || 'Other') === category)
      .map((a) => {
        const files = Number(a.evidenceCount) > 0 ? Number(a.evidenceCount) : 0;
        const comment = clean(a.comment);
        return [
          clean(a.question),
          [answerText(a.answer), comment ? `Comment: ${comment}` : ''].filter(Boolean).join('\n'),
          files === 0 ? '-' : files === 1 ? '1 file' : `${files} files`,
        ];
      });
    blocks.push({ kind: 'heading', text: category });
    blocks.push({
      kind: 'table',
      columns: [
        { label: 'Question', width: 0.52 },
        { label: 'Answer', width: 0.36 },
        { label: 'Files attached', width: 0.12 },
      ],
      rows,
      empty: 'No questions in this section.',
    });
  }

  blocks.push({ kind: 'notice', tone: 'info', text: REPORT_SCOPE_NOTE });
  return blocks;
}

/** A safe download name: letters, digits and dashes only. */
export function vendorReportFileName(vendorName: string, generatedAt?: string, brand?: ReportBrand | null): string {
  const slug =
    (vendorName || 'vendor')
      .normalize('NFKD')
      .replace(/[^\x20-\x7e]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'vendor';
  const day = (generatedAt || new Date().toISOString()).slice(0, 10);
  return `${isWhiteLabel(brand) ? '' : 'guardentra-'}vendor-report-${slug}-${day}.pdf`;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

type PdfLib = typeof import('pdf-lib');
type PdfFont = import('pdf-lib').PDFFont;

const PAGE_WIDTH = 612; // US Letter
const PAGE_HEIGHT = 792;
const MARGIN = 54;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
const FOOTER_SPACE = 30;

const TYPOGRAPHIC: Record<string, string> = {
  '\u2018': "'",
  '\u2019': "'",
  '\u201c': '"',
  '\u201d': '"',
  '\u2013': '-',
  '\u2014': '-',
  '\u2026': '...',
  '\u00a0': ' ',
  '\u2022': '-',
  '\t': ' ',
};

/**
 * The built-in PDF fonts cover Western European text only. Anything else is
 * replaced with "?" rather than failing the whole download.
 */
export function toPdfSafeText(value: string, supported: (codePoint: number) => boolean): string {
  let out = '';
  for (const ch of value.normalize('NFC')) {
    const mapped = TYPOGRAPHIC[ch] ?? ch;
    for (const m of mapped) {
      if (m === '\n') out += '\n';
      else if (m === '\r') continue;
      else out += supported(m.codePointAt(0) as number) ? m : '?';
    }
  }
  return out;
}

/** No line holds more characters than this, so measuring a prefix is bounded work. */
const MEASURE_WINDOW = 400;

/** Longest text printed in one table cell or paragraph; the rest is cut with a marker. */
export const REPORT_TEXT_LIMIT = 5000;
export const REPORT_TRUNCATED_MARK = ' [shortened: see the assessment in Guardentra for the full text]';
export const REPORT_REPLACED_NOTICE =
  'Some characters could not be printed in this PDF and appear as "?". See the assessment in Guardentra for the original text.';

export function limitReportText(value: string, brand?: ReportBrand | null): string {
  return value.length > REPORT_TEXT_LIMIT
    ? `${value.slice(0, REPORT_TEXT_LIMIT)}${brandedText(REPORT_TRUNCATED_MARK, brand)}`
    : value;
}

/** Greedy word wrap; words wider than the line are split. */
export function wrapText(
  text: string,
  maxWidth: number,
  measure: (s: string) => number,
): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    const words = paragraph.split(/ +/).filter(Boolean);
    if (!words.length) {
      lines.push('');
      continue;
    }
    let line = '';
    for (let word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (measure(candidate) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      // Split a word wider than the line. The cut is estimated from the average
      // character width and then nudged, so the cost stays linear in the length.
      while (word.length > 1 && measure(word.slice(0, MEASURE_WINDOW)) > maxWidth) {
        const sample = word.slice(0, MEASURE_WINDOW);
        let cut = Math.max(1, Math.min(sample.length - 1, Math.floor((maxWidth / measure(sample)) * sample.length)));
        while (cut > 1 && measure(sample.slice(0, cut)) > maxWidth) cut -= 1;
        while (cut < sample.length - 1 && measure(sample.slice(0, cut + 1)) <= maxWidth) cut += 1;
        lines.push(word.slice(0, cut));
        word = word.slice(cut);
      }
      line = word;
    }
    lines.push(line);
  }
  return lines;
}

const LOGO_MAX_WIDTH = 120;
const LOGO_MAX_HEIGHT = 40;

export async function renderVendorReportPdf(
  blocks: ReportBlock[],
  meta: { title: string; footer: string; logoPng?: Uint8Array; brand?: ReportBrand | null },
  lib?: PdfLib,
): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = lib || (await import('pdf-lib'));
  const pdf = await PDFDocument.create();
  pdf.setTitle(meta.title);
  const brand = meta.brand;
  const brandLine = reportBrandLine(brand);
  // The file's own properties name the product too; a white-label file names the partner.
  pdf.setCreator(brandLine);
  pdf.setProducer(brandLine);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const charset = new Set(regular.getCharacterSet());
  let replaced = false;
  const safe = (s: string) => {
    const out = toPdfSafeText(limitReportText(s, brand), (cp) => {
      const ok = charset.has(cp);
      if (!ok) replaced = true;
      return ok;
    });
    return out;
  };
  // Say so in the report when text could not be printed as written.
  for (const b of blocks) {
    if (b.kind === 'title') safe(`${b.text}${b.subtitle}`);
    // Cell by cell: each cell is cut to the print limit on its own when drawn.
    else if (b.kind === 'facts' || b.kind === 'table') b.rows.forEach((r) => r.forEach((cell) => safe(cell)));
    else safe(b.text);
  }
  if (replaced) {
    const last = blocks[blocks.length - 1];
    const notice: ReportBlock = { kind: 'notice', tone: 'info', text: brandedText(REPORT_REPLACED_NOTICE, brand) };
    blocks =
      last && last.kind === 'notice'
        ? [...blocks.slice(0, -1), notice, last]
        : [...blocks, notice];
  }

  const ink = rgb(0.07, 0.09, 0.15);
  const muted = rgb(0.36, 0.4, 0.47);
  const rule = rgb(0.82, 0.84, 0.88);
  const navy = rgb(0.06, 0.13, 0.27);

  let page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  let y = PAGE_HEIGHT - MARGIN;
  const bottom = MARGIN + FOOTER_SPACE;

  const newPage = () => {
    page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    y = PAGE_HEIGHT - MARGIN;
  };
  const ensure = (height: number) => {
    if (y - height < bottom) newPage();
  };
  const drawLines = (
    lines: string[],
    x: number,
    font: PdfFont,
    size: number,
    color = ink,
    lineHeight = size * 1.35,
  ) => {
    for (const line of lines) {
      ensure(lineHeight);
      page.drawText(line, { x, y: y - size, size, font, color });
      y -= lineHeight;
    }
  };
  const wrap = (text: string, width: number, font: PdfFont, size: number) =>
    wrapText(safe(text), width, (s) => font.widthOfTextAtSize(s, size));

  for (const block of blocks) {
    if (block.kind === 'title') {
      // The requesting company's logo sits top right; the title wraps clear of it.
      let titleWidth = CONTENT_WIDTH;
      if (meta.logoPng?.length) {
        try {
          const image = await pdf.embedPng(meta.logoPng);
          const scale = Math.min(LOGO_MAX_WIDTH / image.width, LOGO_MAX_HEIGHT / image.height, 1);
          const width = image.width * scale;
          const height = image.height * scale;
          page.drawImage(image, { x: PAGE_WIDTH - MARGIN - width, y: y - height, width, height });
          titleWidth = CONTENT_WIDTH - width - 16;
        } catch {
          /* an unreadable logo is left out */
        }
      }
      // A partner's logo stands above its name, on the left; without one the name is enough.
      if (brand?.partnerLogoPng?.length && brandLine !== PRODUCT_NAME) {
        try {
          const image = await pdf.embedPng(brand.partnerLogoPng);
          const scale = Math.min(LOGO_MAX_WIDTH / image.width, LOGO_MAX_HEIGHT / image.height, 1);
          const width = image.width * scale;
          const height = image.height * scale;
          page.drawImage(image, { x: MARGIN, y: y - height, width, height });
          y -= height + 8;
        } catch {
          /* an unreadable logo is left out */
        }
      }
      drawLines(wrap(brandLine, titleWidth, bold, 10), MARGIN, bold, 10, muted);
      y -= 4;
      drawLines(wrap(block.text, titleWidth, bold, 20), MARGIN, bold, 20, navy);
      y -= 2;
      drawLines(wrap(block.subtitle, titleWidth, regular, 10), MARGIN, regular, 10, muted);
      y -= 6;
      page.drawLine({
        start: { x: MARGIN, y },
        end: { x: PAGE_WIDTH - MARGIN, y },
        thickness: 1,
        color: rule,
      });
      y -= 10;
    } else if (block.kind === 'heading') {
      // Keep a heading with at least the start of the table that follows it.
      ensure(100);
      y -= 8;
      drawLines(wrap(block.text, CONTENT_WIDTH, bold, 12), MARGIN, bold, 12, navy);
      y -= 2;
    } else if (block.kind === 'paragraph') {
      drawLines(wrap(block.text, CONTENT_WIDTH, regular, 10), MARGIN, regular, 10);
      y -= 4;
    } else if (block.kind === 'notice') {
      const size = 9.5;
      const lines = wrap(block.text, CONTENT_WIDTH - 20, block.tone === 'draft' ? bold : regular, size);
      const height = lines.length * size * 1.35 + 14;
      ensure(height + 6);
      y -= 4;
      page.drawRectangle({
        x: MARGIN,
        y: y - height,
        width: CONTENT_WIDTH,
        height,
        color: block.tone === 'draft' ? rgb(1, 0.98, 0.92) : rgb(0.95, 0.97, 0.99),
        borderColor: block.tone === 'draft' ? rgb(0.71, 0.33, 0.04) : rule,
        borderWidth: 1,
      });
      const top = y;
      y -= 7;
      drawLines(
        lines,
        MARGIN + 10,
        block.tone === 'draft' ? bold : regular,
        size,
        block.tone === 'draft' ? rgb(0.47, 0.21, 0.06) : muted,
      );
      y = Math.min(y, top - height) - 8;
    } else if (block.kind === 'facts') {
      const labelWidth = 130;
      for (const [label, value] of block.rows) {
        const valueLines = wrap(value || '-', CONTENT_WIDTH - labelWidth, regular, 10);
        ensure(13.5);
        page.drawText(safe(label), { x: MARGIN, y: y - 10, size: 10, font: bold, color: muted });
        drawLines(valueLines, MARGIN + labelWidth, regular, 10);
        y -= 1;
      }
      y -= 4;
    } else if (block.kind === 'table') {
      const size = 9;
      const lineHeight = size * 1.35;
      const pad = 5;
      const widths = block.columns.map((c) => c.width * CONTENT_WIDTH);
      const drawHeader = () => {
        // Room for the header and a first row of up to three lines, so a header
        // is never left alone at the foot of a page.
        ensure(lineHeight + pad * 2 + 3 * lineHeight + pad * 2);
        page.drawRectangle({
          x: MARGIN,
          y: y - (lineHeight + pad * 2),
          width: CONTENT_WIDTH,
          height: lineHeight + pad * 2,
          color: rgb(0.94, 0.95, 0.97),
        });
        let x = MARGIN;
        block.columns.forEach((c, i) => {
          page.drawText(safe(c.label), { x: x + pad, y: y - pad - size, size, font: bold, color: ink });
          x += widths[i];
        });
        y -= lineHeight + pad * 2;
      };
      drawHeader();
      if (!block.rows.length) {
        ensure(lineHeight + pad * 2);
        page.drawText(safe(block.empty), {
          x: MARGIN + pad,
          y: y - pad - size,
          size,
          font: regular,
          color: muted,
        });
        y -= lineHeight + pad * 2;
      }
      for (const row of block.rows) {
        const cells = row.map((cell, i) => wrap(cell || '-', widths[i] - pad * 2, regular, size));
        let offset = 0;
        const total = Math.max(...cells.map((c) => c.length));
        // A row taller than the page is drawn in page-sized slices.
        while (offset < total) {
          const room = Math.floor((y - bottom - pad * 2) / lineHeight);
          if (room < 1 || (offset === 0 && room < Math.min(total, 3))) {
            newPage();
            drawHeader();
            continue;
          }
          const count = Math.min(room, total - offset);
          let x = MARGIN;
          cells.forEach((lines, i) => {
            lines.slice(offset, offset + count).forEach((line, n) => {
              page.drawText(line, {
                x: x + pad,
                y: y - pad - size - n * lineHeight,
                size,
                font: regular,
                color: ink,
              });
            });
            x += widths[i];
          });
          y -= count * lineHeight + pad * 2;
          offset += count;
          page.drawLine({
            start: { x: MARGIN, y },
            end: { x: PAGE_WIDTH - MARGIN, y },
            thickness: 0.5,
            color: rule,
          });
        }
      }
      y -= 8;
    }
  }

  const pages = pdf.getPages();
  // The footer shares its line with the page number: shorten it to fit.
  const footerRoom = CONTENT_WIDTH - 70;
  let footer = safe(meta.footer).replace(/\n/g, ' ');
  while (footer.length > 4 && regular.widthOfTextAtSize(footer, 8) > footerRoom) {
    footer = `${footer.slice(0, -4).trimEnd()}...`;
  }
  pages.forEach((p, i) => {
    const label = `Page ${i + 1} of ${pages.length}`;
    p.drawText(footer, { x: MARGIN, y: MARGIN - 6, size: 8, font: regular, color: muted });
    p.drawText(label, {
      x: PAGE_WIDTH - MARGIN - regular.widthOfTextAtSize(label, 8),
      y: MARGIN - 6,
      size: 8,
      font: regular,
      color: muted,
    });
  });

  return pdf.save();
}

export async function buildVendorReportPdf(input: VendorReportPdfInput): Promise<Uint8Array> {
  const generatedAt = input.generatedAt || new Date().toISOString();
  const model = buildVendorReportModel({ ...input, generatedAt });
  const recorded = clean(input.outcome).length > 0;
  return renderVendorReportPdf(model, {
    title: `${recorded ? 'Vendor assessment report' : 'Vendor assessment report (DRAFT)'} - ${
      clean(input.vendorName) || 'Vendor'
    }`,
    brand: input.brand,
    footer: `${reportBrandLine(input.brand)} vendor assessment report${recorded ? '' : ' (DRAFT)'}  |  ${
      clean(input.vendorName) || 'Vendor'
    }  |  ${formatPacketTimestamp(generatedAt)}`,
    logoPng: input.requesterLogoPng,
  });
}

/** Builds the report and saves it as a .pdf file from the browser. */
export async function downloadVendorReportPdf(input: VendorReportPdfInput): Promise<string> {
  const generatedAt = input.generatedAt || new Date().toISOString();
  const bytes = await buildVendorReportPdf({ ...input, generatedAt });
  const fileName = vendorReportFileName(input.vendorName, generatedAt, input.brand);
  const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke after the click has been handled, or some browsers cancel the save.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return fileName;
}
