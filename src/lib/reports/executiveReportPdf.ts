/**
 * Executive report: the Reports page as a PDF for a board or management meeting.
 *
 * Built in the browser from the same analytics the page shows, with the PDF
 * renderer of the vendor assessment report. Fixed wording filled with stored
 * counts; no model writes any of it.
 */
import { MATRIX_COLUMNS } from '../dashboardOverview';
import { getCurrentPack } from '../vendor/frameworkPacks';
import type { FrameworkId } from '../vendor/types';
import { formatPacketDay, formatPacketTimestamp } from '../vendor/reportExport';
import {
  brandedText,
  isWhiteLabel,
  renderVendorReportPdf,
  reportBrandLine,
  type ReportBlock,
  type ReportBrand,
} from '../vendor/vendorReportPdf';
import { OUTCOME_LABELS, OUTCOME_ORDER, formatDays, isArchivedAssessment, reportHighlights, reportPeriod, type ReportAnalytics } from './analytics';

export const EXECUTIVE_REPORT_TITLE = 'Vendor risk report';
export const EXECUTIVE_REPORT_SCOPE_NOTE =
  'This report counts what is recorded in Guardentra: vendors, questionnaires and the decisions reviewers recorded. Risk levels are the ones a reviewer chose. It is not an audit opinion or a certification.';
export const EXECUTIVE_REPORT_INCOMPLETE_NOTE =
  'This workspace holds more rows than one report reads, so some counts are lower than the true numbers. Vendors due for a new review are not counted.';
/** Longest lists printed; the rest is summed in one line so the report stays short. */
export const EXECUTIVE_REPORT_LIST_LIMIT = 25;

export type ExecutiveReportInput = {
  /** Derived with complete = !incomplete. */
  analytics: ReportAnalytics;
  organizationName?: string;
  preparedBy?: string;
  /** ISO time; defaults to now. Passed in by tests for a stable result. */
  generatedAt?: string;
  /** True when a read hit its row limit. */
  incomplete?: boolean;
  logoPng?: Uint8Array;
  /** A partner's brand on the report (co-branded or white-label), if any. */
  brand?: ReportBrand | null;
};

export function frameworkDisplayName(id: string): string {
  return getCurrentPack(id as FrameworkId)?.displayName || id;
}

function pct(value: number | null): string {
  return value === null ? 'No data yet' : `${value}%`;
}

function more(total: number, shown: number, what: string, brand?: ReportBrand | null): ReportBlock[] {
  return total > shown
    ? [{ kind: 'paragraph', text: brandedText(`${total - shown} more ${what} not listed here. See Guardentra for the full list.`, brand) }]
    : [];
}

export function buildExecutiveReportModel(input: ExecutiveReportInput): ReportBlock[] {
  const a = input.analytics;
  const generatedAt = input.generatedAt || new Date().toISOString();
  const days = reportPeriod(a.period.id).days;
  const org = (input.organizationName || '').trim();
  const blocks: ReportBlock[] = [
    {
      kind: 'title',
      text: EXECUTIVE_REPORT_TITLE,
      subtitle: `${org ? `${org}  |  ` : ''}${formatPacketDay(a.period.from)} to ${formatPacketDay(a.period.to)}`,
    },
    {
      kind: 'facts',
      rows: [
        ...(org ? ([['Prepared for', org]] as [string, string][]) : []),
        ['Period', `${a.period.label} (${formatPacketDay(a.period.from)} to ${formatPacketDay(a.period.to)})`],
        ['Created', formatPacketTimestamp(generatedAt)],
        ...((input.preparedBy || '').trim() ? ([['Created by', input.preparedBy!.trim()]] as [string, string][]) : []),
      ],
    },
  ];
  if (input.incomplete) blocks.push({ kind: 'notice', tone: 'draft', text: EXECUTIVE_REPORT_INCOMPLETE_NOTE });

  blocks.push({ kind: 'heading', text: 'Summary' });
  for (const line of reportHighlights(a)) blocks.push({ kind: 'paragraph', text: `- ${line}` });

  blocks.push(
    { kind: 'heading', text: 'Vendors today' },
    {
      kind: 'facts',
      rows: [
        ['Active vendors', String(a.vendors.active)],
        ['Reviewed', `${a.vendors.reviewed} (${pct(a.vendors.coveragePct)})`],
        ['Rated Critical or High', String(a.vendors.highResidual)],
        ['Important, not reviewed', String(a.vendors.importantNotReviewed)],
        ['Due for a new review', a.vendors.reviewOverdue === null ? 'Not counted (see the note above)' : String(a.vendors.reviewOverdue)],
        ['Added in the period', `${a.vendors.added.now} (${a.vendors.added.before} in the ${days} days before)`],
      ],
    },
    { kind: 'heading', text: 'Importance and latest review result' },
    {
      kind: 'table',
      columns: [
        { label: 'Importance', width: 0.25 },
        ...MATRIX_COLUMNS.map((c) => ({ label: c, width: 0.15 })),
      ],
      rows: a.matrix.rows.map((r) => [r.criticality, ...r.counts.map(String)]),
      empty: 'No vendors with an importance level yet.',
    },
    { kind: 'heading', text: 'Review work in the period' },
    {
      kind: 'table',
      columns: [
        { label: '', width: 0.4 },
        { label: 'This period', width: 0.3 },
        { label: `The ${days} days before`, width: 0.3 },
      ],
      rows: [
        ['Questionnaires sent', String(a.flow.sent.now), String(a.flow.sent.before)],
        ['Answered by vendors', String(a.flow.submitted.now), String(a.flow.submitted.before)],
        ['Decisions recorded', String(a.flow.decided.now), String(a.flow.decided.before)],
      ],
      empty: '',
    },
    {
      kind: 'facts',
      rows: [
        ['Typical time to answer', formatDays(a.flow.medianDaysToAnswer)],
        ['Typical time to decide', formatDays(a.flow.medianDaysToDecision)],
        [
          'Answered on time',
          a.flow.onTimePct === null ? 'No data yet' : `${a.flow.onTimePct}% of ${a.flow.onTimeBase} with a due date`,
        ],
      ],
    },
    { kind: 'heading', text: 'Decisions in the period' },
    {
      kind: 'table',
      columns: [
        { label: 'Decision', width: 0.7 },
        { label: 'Count', width: 0.3 },
      ],
      rows: a.outcomeTotal ? a.outcomes.map((o) => [o.label, String(o.count)]) : [],
      empty: 'No decisions were recorded in this period.',
    },
    { kind: 'heading', text: 'By month' },
    {
      kind: 'table',
      columns: [
        { label: 'Month', width: 0.34 },
        { label: 'Sent', width: 0.22 },
        { label: 'Answered', width: 0.22 },
        { label: 'Decided', width: 0.22 },
      ],
      rows: a.months.map((m) => [m.label, String(m.sent), String(m.submitted), String(m.decided)]),
      empty: '',
    },
    { kind: 'heading', text: 'Open now' },
    {
      kind: 'facts',
      rows: [
        ['With the vendor', String(a.open.withVendor)],
        ['Waiting for a decision', String(a.open.waitingForReview)],
        ['Past the due date', String(a.open.overdue)],
      ],
    },
  );

  if (a.open.lateList.length) {
    const shown = a.open.lateList.slice(0, EXECUTIVE_REPORT_LIST_LIMIT);
    blocks.push(
      { kind: 'heading', text: 'Questionnaires past the due date' },
      {
        kind: 'table',
        columns: [
          { label: 'Vendor', width: 0.4 },
          { label: 'Status', width: 0.2 },
          { label: 'Was due', width: 0.2 },
          { label: 'Days late', width: 0.2 },
        ],
        rows: shown.map((l) => [l.vendorName, l.status, formatPacketDay(l.dueDay), String(l.daysLate)]),
        empty: '',
      },
      ...more(a.open.lateList.length, shown.length, 'late questionnaires are', input.brand),
    );
  }

  const high = a.highRiskVendors.slice(0, EXECUTIVE_REPORT_LIST_LIMIT);
  blocks.push(
    { kind: 'heading', text: 'Vendors rated Critical or High after review' },
    {
      kind: 'table',
      columns: [
        { label: 'Vendor', width: 0.32 },
        { label: 'Category', width: 0.22 },
        { label: 'Importance', width: 0.14 },
        { label: 'Review result', width: 0.14 },
        { label: 'Next review', width: 0.18 },
      ],
      rows: high.map((v) => [v.name, v.category, v.criticality, v.residual, v.nextReview ? formatPacketDay(v.nextReview) : '-']),
      empty: 'No reviewed vendor is rated Critical or High.',
    },
    ...more(a.highRiskVendors.length, high.length, 'vendors are', input.brand),
  );

  const categories = a.categories.slice(0, EXECUTIVE_REPORT_LIST_LIMIT);
  blocks.push(
    { kind: 'heading', text: 'Review result by vendor category' },
    {
      kind: 'table',
      columns: [
        { label: 'Category', width: 0.25 },
        ...MATRIX_COLUMNS.map((c) => ({ label: c, width: 0.15 })),
      ],
      rows: categories.map((c) => [c.category, ...c.counts.map(String)]),
      empty: 'No vendors yet.',
    },
    ...more(a.categories.length, categories.length, 'categories are', input.brand),
  );

  if (a.frameworks.length) {
    blocks.push(
      { kind: 'heading', text: 'Assessment packs used in the period' },
      {
        kind: 'table',
        columns: [
          { label: 'Pack', width: 0.7 },
          { label: 'Questionnaires sent', width: 0.3 },
        ],
        rows: a.frameworks.map((f) => [frameworkDisplayName(f.id), String(f.count)]),
        empty: '',
      },
    );
  }

  blocks.push({ kind: 'notice', tone: 'info', text: brandedText(EXECUTIVE_REPORT_SCOPE_NOTE, input.brand) });
  return blocks;
}

export function executiveReportFileName(periodId: string, generatedAt?: string, brand?: ReportBrand | null): string {
  const day = (generatedAt || new Date().toISOString()).slice(0, 10);
  return `${isWhiteLabel(brand) ? '' : 'guardentra-'}vendor-risk-report-${periodId}-${day}.pdf`;
}

export async function buildExecutiveReportPdf(input: ExecutiveReportInput): Promise<Uint8Array> {
  const generatedAt = input.generatedAt || new Date().toISOString();
  const org = (input.organizationName || '').trim();
  return renderVendorReportPdf(buildExecutiveReportModel({ ...input, generatedAt }), {
    title: `${EXECUTIVE_REPORT_TITLE}${org ? ` - ${org}` : ''}`,
    footer: `${reportBrandLine(input.brand)} vendor risk report${org ? `  |  ${org}` : ''}  |  ${formatPacketTimestamp(generatedAt)}`,
    logoPng: input.logoPng,
    brand: input.brand,
  });
}

function saveFile(bytes: BlobPart, type: string, fileName: string): void {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke after the click has been handled, or some browsers cancel the save.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Builds the report and saves it as a .pdf file from the browser. */
export async function downloadExecutiveReportPdf(input: ExecutiveReportInput): Promise<string> {
  const generatedAt = input.generatedAt || new Date().toISOString();
  const bytes = await buildExecutiveReportPdf({ ...input, generatedAt });
  const fileName = executiveReportFileName(input.analytics.period.id, generatedAt, input.brand);
  saveFile(bytes as BlobPart, 'application/pdf', fileName);
  return fileName;
}

/**
 * A cell that starts with = + - @ (or a tab or return) can run as a formula when
 * the file is opened in a spreadsheet. Vendor names are typed by people and by
 * imports, so such a cell gets a leading apostrophe.
 */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^\s*[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const ANALYTICS_CSV_HEADERS = [
  'Vendor',
  'Category',
  'Importance',
  'Status',
  'Review result',
  'Next review',
  'Added',
  'Questionnaires',
  'Open questionnaires',
  'Latest decision',
  'Latest decision date',
] as const;

type Row = Record<string, unknown> & { id: string; status?: unknown; archivedAt?: unknown };

/** One line per vendor with the review facts the page counts. For a spreadsheet. */
export function buildAnalyticsCsv(vendors: Row[], assessments: Row[]): string {
  const byVendor = new Map<string, Row[]>();
  for (const a of assessments) {
    // An archived empty assessment was never answered or decided.
    if (typeof a.vendorId !== 'string' || isArchivedAssessment(a)) continue;
    byVendor.set(a.vendorId, [...(byVendor.get(a.vendorId) || []), a]);
  }
  const day = (v: unknown) => (typeof v === 'string' ? v.slice(0, 10) : '');
  const lines = [ANALYTICS_CSV_HEADERS.map(csvCell).join(',')];
  const sorted = [...vendors].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  for (const v of sorted) {
    const rows = byVendor.get(v.id) || [];
    const decided = rows
      .filter((r) => OUTCOME_ORDER.includes(r.decisionOutcome as never) && typeof r.decidedAt === 'string' && r.decidedAt)
      .sort((a, b) => String(b.decidedAt).localeCompare(String(a.decidedAt)))[0];
    lines.push(
      [
        v.name,
        v.category,
        v.criticality,
        v.status,
        v.residualRiskLevel || 'Not reviewed',
        day(v.nextReviewAt),
        day(v.createdAt),
        rows.length,
        rows.filter((r) => r.status !== 'Completed').length,
        decided ? OUTCOME_LABELS[decided.decisionOutcome as keyof typeof OUTCOME_LABELS] : '',
        decided ? day(decided.decidedAt) : '',
      ]
        .map(csvCell)
        .join(','),
    );
  }
  // The byte order mark makes Excel read the file as UTF-8.
  return `\ufeff${lines.join('\r\n')}\r\n`;
}

export function downloadAnalyticsCsv(vendors: Row[], assessments: Row[], generatedAt?: string): string {
  const fileName = `guardentra-vendor-data-${(generatedAt || new Date().toISOString()).slice(0, 10)}.csv`;
  saveFile(buildAnalyticsCsv(vendors, assessments), 'text/csv;charset=utf-8', fileName);
  return fileName;
}
