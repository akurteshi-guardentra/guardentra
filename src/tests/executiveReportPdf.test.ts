// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { deriveReportAnalytics } from '../lib/reports/analytics';
import {
  ANALYTICS_CSV_HEADERS,
  EXECUTIVE_REPORT_INCOMPLETE_NOTE,
  EXECUTIVE_REPORT_LIST_LIMIT,
  EXECUTIVE_REPORT_SCOPE_NOTE,
  buildAnalyticsCsv,
  buildExecutiveReportModel,
  buildExecutiveReportPdf,
  csvCell,
  executiveReportFileName,
} from '../lib/reports/executiveReportPdf';

const NOW = Date.parse('2026-12-30T12:00:00.000Z');
const GENERATED = '2026-12-30T12:00:00.000Z';

const vendors = [
  { id: 'v1', name: 'Alpha', category: 'SaaS', criticality: 'Critical', status: 'Active', residualRiskLevel: 'High', createdAt: '2026-12-01T10:00:00.000Z', nextReviewAt: '2027-06-01T00:00:00.000Z' },
  { id: 'v2', name: '=HYPERLINK("http://x")', category: 'Payroll, HR', criticality: 'Low', status: 'Active', createdAt: '2026-01-05T10:00:00.000Z' },
];
const assessments = [
  { id: 'a1', vendorId: 'v1', vendorName: 'Alpha', status: 'Completed', frameworks: ['soc2'], sentAt: '2026-12-01T10:00:00.000Z', dueAt: '2026-12-15T00:00:00.000Z', completedAt: '2026-12-05T10:00:00.000Z', decisionOutcome: 'conditional', decidedAt: '2026-12-07T10:00:00.000Z', portalOpen: false },
  { id: 'a3', vendorId: 'v2', vendorName: 'Late Co', status: 'Completed', sentAt: '2026-11-01T10:00:00.000Z', completedAt: '2026-11-20T10:00:00.000Z', archivedAt: '2026-11-20T10:00:00.000Z', decisionOutcome: 'rejected', decidedAt: '2026-11-20T10:00:00.000Z', portalOpen: false },
  { id: 'a2', vendorId: 'v2', vendorName: 'Late Co', status: 'Sent', sentAt: '2026-12-01T10:00:00.000Z', dueAt: '2026-12-10T00:00:00.000Z', portalOpen: true },
];
const analytics = deriveReportAnalytics(assessments, vendors, '90d', NOW);

function textOf(blocks: ReturnType<typeof buildExecutiveReportModel>): string {
  return JSON.stringify(blocks);
}

describe('executive report', () => {
  it('holds the period, the counts and the scope note', () => {
    const blocks = buildExecutiveReportModel({ analytics, organizationName: 'Acme Ltd', preparedBy: 'Ada', generatedAt: GENERATED });
    expect(blocks[0]).toEqual({ kind: 'title', text: 'Vendor risk report', subtitle: 'Acme Ltd  |  Oct 1, 2026 to Dec 30, 2026' });
    const text = textOf(blocks);
    expect(text).toContain('Prepared for');
    expect(text).toContain('Created by');
    expect(text).toContain('1 of 2 active vendors have a recorded review result (50%).');
    expect(text).toContain('Approved with conditions');
    expect(text).toContain('Late Co');
    expect(text).toContain('SOC 2');
    // The archived empty assessment is not reported as a rejection.
    expect(text).toContain('["Rejected","0"]');
    expect(blocks[blocks.length - 1]).toEqual({ kind: 'notice', tone: 'info', text: EXECUTIVE_REPORT_SCOPE_NOTE });
    expect(text).not.toContain(EXECUTIVE_REPORT_INCOMPLETE_NOTE);
  });

  it('says so when the rows read were not all the rows', () => {
    const blocks = buildExecutiveReportModel({ analytics: deriveReportAnalytics(assessments, vendors, '90d', NOW, false), incomplete: true, generatedAt: GENERATED });
    expect(textOf(blocks)).toContain('Not counted (see the note above)');
    expect(textOf(blocks)).toContain(EXECUTIVE_REPORT_INCOMPLETE_NOTE);
    expect(textOf(blocks)).not.toContain('Prepared for');
  });

  it('keeps long lists short and says how many are left out', () => {
    const many = Array.from({ length: EXECUTIVE_REPORT_LIST_LIMIT + 5 }, (_, i) => ({
      id: `v${i}`, name: `Vendor ${String(i).padStart(2, '0')}`, category: 'SaaS', criticality: 'High', status: 'Active', residualRiskLevel: 'Critical',
    }));
    const blocks = buildExecutiveReportModel({ analytics: deriveReportAnalytics([], many, '30d', NOW), generatedAt: GENERATED });
    const table = blocks.find((b) => b.kind === 'table' && b.columns[0].label === 'Vendor');
    expect(table && table.kind === 'table' && table.rows.length).toBe(EXECUTIVE_REPORT_LIST_LIMIT);
    expect(textOf(blocks)).toContain('5 more vendors are not listed here.');
  });

  it('renders a PDF', async () => {
    const bytes = await buildExecutiveReportPdf({ analytics, organizationName: 'Acme Ltd', generatedAt: GENERATED });
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe('%PDF-');
    expect(bytes.length).toBeGreaterThan(2000);
    expect(executiveReportFileName('90d', GENERATED)).toBe('guardentra-vendor-risk-report-90d-2026-12-30.pdf');
  });
});

describe('executive report with a partner brand', () => {
  const whitelabel = { mode: 'whitelabel' as const, partnerName: 'Northwind MSP' };
  const cobranded = { mode: 'cobranded' as const, partnerName: 'Northwind MSP' };

  it('never names Guardentra in a white-label report, its file name or its properties', async () => {
    const many = Array.from({ length: EXECUTIVE_REPORT_LIST_LIMIT + 5 }, (_, i) => ({
      id: `v${i}`, name: `Vendor ${String(i).padStart(2, '0')}`, category: 'SaaS', criticality: 'High', status: 'Active', residualRiskLevel: 'Critical',
    }));
    const input = { analytics: deriveReportAnalytics(assessments, many, '30d', NOW), organizationName: 'Acme Ltd', generatedAt: GENERATED, brand: whitelabel };
    expect(textOf(buildExecutiveReportModel(input))).not.toMatch(/guardentra/i);
    expect(textOf(buildExecutiveReportModel({ ...input, incomplete: true }))).not.toMatch(/guardentra/i);
    expect(executiveReportFileName('30d', GENERATED, whitelabel)).toBe('vendor-risk-report-30d-2026-12-30.pdf');
    const bytes = await buildExecutiveReportPdf(input);
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    for (const value of [pdf.getTitle(), pdf.getAuthor(), pdf.getCreator(), pdf.getProducer(), pdf.getSubject()]) {
      expect(value || '').not.toMatch(/guardentra/i);
    }
    expect(pdf.getProducer()).toBe('Northwind MSP');
  });

  it('keeps both names in a co-branded report and the usual file name', async () => {
    const input = { analytics, organizationName: 'Acme Ltd', generatedAt: GENERATED, brand: cobranded };
    expect(textOf(buildExecutiveReportModel(input))).toContain(EXECUTIVE_REPORT_SCOPE_NOTE);
    expect(executiveReportFileName('90d', GENERATED, cobranded)).toBe('guardentra-vendor-risk-report-90d-2026-12-30.pdf');
    const pdf = await PDFDocument.load(await buildExecutiveReportPdf(input), { updateMetadata: false });
    expect(pdf.getProducer()).toBe('Northwind MSP with Guardentra');
  });

  it('is unchanged without a brand', () => {
    const plain = buildExecutiveReportModel({ analytics, generatedAt: GENERATED });
    expect(buildExecutiveReportModel({ analytics, generatedAt: GENERATED, brand: null })).toEqual(plain);
    expect(executiveReportFileName('90d', GENERATED, null)).toBe(executiveReportFileName('90d', GENERATED));
  });
});

describe('data file', () => {
  it('has one line per vendor and cannot run as a formula', () => {
    const csv = buildAnalyticsCsv(vendors, assessments);
    const lines = csv.replace('\ufeff', '').trim().split('\r\n');
    expect(lines[0]).toBe(ANALYTICS_CSV_HEADERS.join(','));
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe('"\'=HYPERLINK(""http://x"")","Payroll, HR",Low,Active,Not reviewed,,2026-01-05,1,1,,');
    expect(lines[2]).toBe('Alpha,SaaS,Critical,Active,High,2027-06-01,2026-12-01,1,0,Approved with conditions,2026-12-07');
  });

  it('escapes cells', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('  =1+1')).toBe("'  =1+1");
    expect(csvCell(null)).toBe('');
    expect(csvCell(3)).toBe('3');
  });
});
