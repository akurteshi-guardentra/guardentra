import { displayRiskScore, effectiveRiskLevel, hasRealRiskScore } from './risk';
import { sanitizeForSpreadsheet } from './validators';
import type { RiskLevel, Vendor, VendorAssessment } from './types';

/** Client-ready third-party risk summary (markdown). Gap vs Cynomi: PDF later. */
export function buildVendorRegisterMarkdown(
  vendors: Vendor[],
  assessments: VendorAssessment[] = []
): string {
  const byVendor = new Map<string, VendorAssessment[]>();
  for (const a of assessments) {
    const list = byVendor.get(a.vendorId) || [];
    list.push(a);
    byVendor.set(a.vendorId, list);
  }

  const lines: string[] = [
    '# Third-party risk register',
    '',
    `Generated: ${new Date().toISOString()}`,
    `Vendors: ${vendors.length}`,
    '',
    '| Vendor | Category | Risk level | Risk score | Assessment | Contact |',
    '| --- | --- | --- | --- | --- | --- |',
  ];

  for (const v of vendors) {
    const level = effectiveRiskLevel(v);
    const assessmentsForVendor = byVendor.get(v.id) || [];
    const latest = assessmentsForVendor[0];
    const assessmentLabel =
      latest?.status || v.assessmentStatus || 'Not Started';
    const contact = v.primaryContactEmail || v.primaryContactName || '—';
    lines.push(
      `| ${escapeCell(v.name)} | ${escapeCell(v.category)} | ${level} | ${v.riskScore || '—'} | ${escapeCell(assessmentLabel)} | ${escapeCell(contact)} |`
    );
  }

  lines.push('', '## Notes', '');
  lines.push(
    '- Risk bands: Critical ≥85, High ≥70, Medium ≥50, Low below 50 (when a score is set).',
    '- The risk level is the one recorded with the latest review decision. Without a decision it comes from the rating, score, impact or criticality saved for the vendor.',
    '- A dash under risk score means that no score is saved. Recording a review decision does not set one.',
    '- For one vendor, use the report on its impact assessment page.',
    ''
  );

  return lines.join('\n');
}

function escapeCell(value: string): string {
  return sanitizeForSpreadsheet(value).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

export function downloadMarkdown(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadVendorRegisterReport(vendors: Vendor[], assessments?: VendorAssessment[]): void {
  const md = buildVendorRegisterMarkdown(vendors, assessments);
  const stamp = new Date().toISOString().slice(0, 10);
  downloadMarkdown(`guardentra-tprm-register-${stamp}.md`, md);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface VendorReportAttachment {
  fileName: string;
  sizeBytes: number;
  uploadedAt: string;
}

export interface VendorReportInput {
  vendor: Vendor;
  impactLevel?: RiskLevel;
  notes?: string;
  attachments?: VendorReportAttachment[];
}

/**
 * Single-vendor PDF report (Cynomi calls this "Report" on the vendor detail page).
 * No PDF library is bundled in this project, so this renders a clean, print-only HTML
 * document and drives the browser's native print dialog — "Save as PDF" there produces
 * an equivalent artifact without adding a new client dependency.
 */
export function buildVendorReportHtml(input: VendorReportInput): string {
  const { vendor, impactLevel, notes, attachments = [] } = input;
  const level = effectiveRiskLevel(vendor);
  const scoreLine = hasRealRiskScore(vendor) ? `${displayRiskScore(vendor)} · ${level}` : `${level} (not yet scored)`;
  const generated = new Date().toLocaleString();

  const attachmentRows = attachments.length
    ? attachments
        .map(
          (a) =>
            `<tr><td>${escapeHtml(a.fileName)}</td><td>${(a.sizeBytes / 1024).toFixed(0)} KB</td><td>${escapeHtml(new Date(a.uploadedAt).toLocaleDateString())}</td></tr>`
        )
        .join('')
    : '<tr><td colspan="3" class="muted">No attachments on file.</td></tr>';

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>${escapeHtml(vendor.name)} — Vendor Report</title>
<style>
  body { font-family: -apple-system, Segoe UI, Roboto, Arial, sans-serif; color: #111; margin: 40px; }
  h1 { font-size: 20px; margin-bottom: 0; }
  .subtitle { color: #555; margin-top: 4px; font-size: 13px; }
  .section { margin-top: 24px; }
  .section h2 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.04em; color: #555; border-bottom: 1px solid #ddd; padding-bottom: 4px; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 13px; }
  td, th { text-align: left; padding: 6px 8px; border-bottom: 1px solid #eee; }
  .muted { color: #888; }
  .badge { display: inline-block; padding: 2px 10px; border-radius: 999px; border: 1px solid #ccc; font-size: 12px; font-weight: 600; }
  @media print { body { margin: 0.5in; } }
</style>
</head>
<body>
  <h1>${escapeHtml(vendor.name)}</h1>
  <p class="subtitle">Vendor Risk Report · Generated ${escapeHtml(generated)}</p>

  <div class="section">
    <h2>Profile</h2>
    <table>
      <tr><th>Category</th><td>${escapeHtml(vendor.category || '—')}</td></tr>
      <tr><th>Criticality</th><td>${escapeHtml(vendor.criticality || '—')}</td></tr>
      <tr><th>Primary contact</th><td>${escapeHtml(vendor.primaryContactName || vendor.primaryContactEmail || '—')}</td></tr>
      <tr><th>Risk</th><td><span class="badge">${escapeHtml(scoreLine)}</span></td></tr>
      ${impactLevel ? `<tr><th>Impact level</th><td>${escapeHtml(impactLevel)}</td></tr>` : ''}
    </table>
  </div>

  ${
    notes
      ? `<div class="section"><h2>Impact Notes</h2><p>${escapeHtml(notes)}</p></div>`
      : ''
  }

  <div class="section">
    <h2>Attachments</h2>
    <table>
      <tr><th>File</th><th>Size</th><th>Uploaded</th></tr>
      ${attachmentRows}
    </table>
  </div>

  <p class="subtitle" style="margin-top: 32px;">Generated by Guardentra — Vendor TPRM.</p>
</body>
</html>`;
}

export function openVendorReportForPrint(input: VendorReportInput): void {
  const html = buildVendorReportHtml(input);
  const reportWindow = window.open('', '_blank');
  if (!reportWindow) {
    throw new Error('Report window was blocked. Allow pop-ups for this site to download the PDF.');
  }
  reportWindow.document.open();
  reportWindow.document.write(html);
  reportWindow.document.close();
  reportWindow.focus();
  // document.write doesn't reliably fire `load` across browsers; a short delay lets
  // layout/fonts settle before the print dialog opens (which the user can Save as PDF from).
  setTimeout(() => {
    reportWindow.print();
  }, 300);
}

export type DecisionPacketInput = {
  vendorName: string;
  assessmentId: string;
  frameworksLabel: string;
  /**
   * The outcome recorded on the assessment, or null when no decision exists yet.
   * Never pass the reviewer's unsaved form selection here.
   */
  outcome: string | null;
  decisionNotes?: string;
  decidedBy?: string;
  decidedAt?: string;
  remediationOwner?: string;
  remediationDueAt?: string;
  residualRiskLevel?: string;
  /** 'answers_only' when the approval relied on a written answer for a question without files. */
  approvalBasis?: string;
  nextReviewAt?: string;
  exceptions: { question: string; reason: string; answer?: string }[];
  /** Printed above the exception list when no-file rows were left out (uploads off). */
  exceptionsNote?: string;
  triageTier?: string;
  reviewCadence?: string;
};

export const NO_DECISION_RECORDED_LABEL = 'No decision recorded';
/**
 * Dot's #304 review (Dec 14): an answers-only approval can still rest on
 * trusted files for other questions, so the label must not claim that no files
 * were collected. It describes only the questions that had none.
 */
export const ANSWERS_ONLY_PACKET_LABEL =
  'Written answers accepted for questions without evidence files.';

/**
 * Packet date formatting (#124 acceptance finding 2: raw ISO timestamps were
 * printed). Due and next-review dates are calendar days, shown as their UTC day
 * (the day the reviewer picked, the same in every timezone). Timestamps keep the
 * time, explicitly in UTC.
 */
export function formatPacketDay(value: string | undefined): string {
  if (!value) return '—';
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return value;
  return new Date(ms).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function formatPacketTimestamp(value: string | undefined): string {
  if (!value) return '—';
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return value;
  const iso = new Date(ms).toISOString();
  return `${formatPacketDay(iso)}, ${iso.slice(11, 16)} UTC`;
}

/** Decision record (print → Save as PDF) — distinct from Impact report. */
export function buildDecisionPacketHtml(input: DecisionPacketInput): string {
  const outcome = typeof input.outcome === 'string' ? input.outcome.trim() : '';
  const recorded = outcome.length > 0;
  const rows = input.exceptions
    .map(
      (e) =>
        `<tr><td>${escapeHtml(e.question)}</td><td>${escapeHtml(e.reason)}</td><td>${escapeHtml(
          e.answer || '—'
        )}</td></tr>`
    )
    .join('');
  const heading = recorded
    ? 'Vendor decision record'
    : 'Summary before a decision (DRAFT)';
  const title = recorded ? 'Vendor decision record' : 'Summary before a decision (DRAFT)';
  // Without a recorded decision, every decision field is withheld: printing who
  // "decided", when, or the reviewer's unsaved selection would read as a decision.
  const decisionSection = recorded
    ? `<p>Decided by: ${escapeHtml(input.decidedBy || '—')} at ${escapeHtml(formatPacketTimestamp(input.decidedAt))}</p>
<p>Residual risk: <strong>${escapeHtml(input.residualRiskLevel || '—')}</strong></p>
${input.remediationOwner || input.remediationDueAt
  ? `<p>Remediation owner: ${escapeHtml(input.remediationOwner || '—')} · Due: ${escapeHtml(formatPacketDay(input.remediationDueAt))}</p>`
  : ''}
<p>Next review: ${escapeHtml(formatPacketDay(input.nextReviewAt))}${
    input.reviewCadence ? ` (cadence: ${escapeHtml(input.reviewCadence)})` : ''
  }</p>
<h2>Conditions / rationale</h2>
<p>${escapeHtml(input.decisionNotes || 'None recorded.')}</p>`
    : `<div class="draft"><strong>DRAFT. No decision has been recorded for this assessment.</strong><br/>
This summary is not an approval, rejection or remediation decision. A decision exists only once a reviewer records it in Guardentra.</div>`;
  return `<!doctype html>
<html><head><meta charset="utf-8"/><title>${title} — ${escapeHtml(input.vendorName)}</title>
<style>
  body{font-family:Georgia,serif;margin:40px;color:#111;line-height:1.45}
  h1{font-size:22px;margin:0 0 8px} h2{font-size:16px;margin:24px 0 8px}
  .meta{color:#444;font-size:13px} table{width:100%;border-collapse:collapse;margin-top:8px;font-size:13px}
  th,td{border:1px solid #ccc;padding:8px;text-align:left;vertical-align:top} th{background:#f4f4f4}
  .banner{border-left:4px solid #0f766e;padding:8px 12px;background:#f0fdfa;margin:16px 0}
  .draft{border:2px dashed #b45309;padding:10px 12px;background:#fffbeb;color:#78350f;margin:16px 0}
</style></head><body>
<h1>${heading}</h1>
<p class="meta">Generated ${escapeHtml(formatPacketTimestamp(new Date().toISOString()))}</p>
<div class="banner">
  <strong>${escapeHtml(input.vendorName)}</strong> · ${escapeHtml(input.frameworksLabel)}<br/>
  Outcome: <strong>${escapeHtml(recorded ? outcome : NO_DECISION_RECORDED_LABEL)}</strong>${
    recorded && outcome === 'approved' && input.approvalBasis === 'answers_only'
      ? `<br/>Approval basis: <strong>${escapeHtml(ANSWERS_ONLY_PACKET_LABEL)}</strong>`
      : ''
  }
  ${input.triageTier ? ` · Triage: ${escapeHtml(input.triageTier)}` : ''}
</div>
<p class="meta">Assessment ${escapeHtml(input.assessmentId)}</p>
${decisionSection}
<h2>Exceptions summary (${input.exceptions.length})</h2>
<table><thead><tr><th>Question</th><th>Reason</th><th>Answer</th></tr></thead>
<tbody>${rows || '<tr><td colspan="3">No exceptions flagged.</td></tr>'}</tbody></table>${
    input.exceptionsNote ? `\n<p class="meta">${escapeHtml(input.exceptionsNote)}</p>` : ''
  }
<p class="meta" style="margin-top:28px">If the audit trail is on for your workspace, you can check in Settings that its entries were not altered.</p>
</body></html>`;
}

export function openDecisionPacketForPrint(input: DecisionPacketInput): void {
  const html = buildDecisionPacketHtml(input);
  // noopener/noreferrer cannot be used here: we need a reference to the opened
  // window so we can call document.write() and print() on it.  The blank URL
  // means the browser opens a same-origin tab with no navigation, so omitting
  // the opener restriction is safe (we control all content written to it).
  const reportWindow = window.open('', '_blank');
  if (!reportWindow) {
    throw new Error('The print window was blocked. Allow pop-ups for this site and try again.');
  }
  reportWindow.document.open();
  reportWindow.document.write(html);
  reportWindow.document.close();
  reportWindow.focus();
  setTimeout(() => reportWindow.print(), 300);
}
