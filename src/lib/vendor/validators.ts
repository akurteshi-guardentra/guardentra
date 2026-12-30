import { EVIDENCE_ALLOWED_TYPES, EVIDENCE_MAX_BYTES } from './constants';
import { SAFE_CUSTOM_UNAVAILABLE } from './safePackWording';
import type { FrameworkId, RiskLevel, VendorStatus } from './types';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Excel/Sheets treats a leading =, +, -, @ (or tab/CR) as a formula — a vendor name or
// contact field with such a prefix could execute arbitrary commands for whoever opens
// an export in a spreadsheet app. Prefixing with a single quote is the standard OWASP
// CSV-injection mitigation: it forces the cell to render as plain text instead of
// rejecting values that legitimately start with those characters.
const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;

export function sanitizeForSpreadsheet(value: string): string {
  return FORMULA_TRIGGER_RE.test(value) ? `'${value}` : value;
}

export interface VendorFormInput {
  name: string;
  category: string;
  criticality: RiskLevel;
  status?: VendorStatus;
  primaryContactName?: string;
  primaryContactEmail?: string;
}

export function validateVendorForm(input: VendorFormInput): string | null {
  if (!input.name?.trim()) return 'Vendor name is required.';
  if (input.name.trim().length < 2) return 'Vendor name must be at least 2 characters.';
  if (!input.category?.trim()) return 'Category is required.';
  if (!input.criticality) return 'Criticality is required.';
  if (input.primaryContactEmail?.trim() && !EMAIL_RE.test(input.primaryContactEmail.trim())) {
    return 'Primary contact email is invalid.';
  }
  return null;
}

export function validateAssessmentWizard(input: {
  vendorId?: string;
  frameworks?: FrameworkId[];
  /** How many of the workspace's own questionnaires the sender added (#528). */
  customQuestionnaires?: number;
}): string | null {
  if (!input.vendorId) return 'Select a vendor to continue.';
  // The workspace's own questionnaire is enough on its own.
  if ((input.customQuestionnaires || 0) > 0) return null;
  if (!input.frameworks?.length) return 'Select at least one framework.';
  // Custom is a stub with no pack — solo-custom would create a zero-question assessment.
  if (input.frameworks.every((id) => id === 'custom')) {
    return SAFE_CUSTOM_UNAVAILABLE;
  }
  return null;
}

export function validateEvidenceFile(file: File): string | null {
  if (file.size === 0) {
    return 'This file is empty. Choose a file with content.';
  }
  // The server refuses a file of exactly the limit, so refuse it here too.
  if (file.size >= EVIDENCE_MAX_BYTES) {
    return 'File must be smaller than 25MB.';
  }
  const allowed = EVIDENCE_ALLOWED_TYPES as readonly string[];
  const byExt = /\.(pdf|docx?|xlsx?|png|jpe?g)$/i.test(file.name);
  if (!allowed.includes(file.type) && !byExt) {
    return 'Allowed types: PDF, DOCX, XLSX, PNG, JPG.';
  }
  return null;
}

export interface BulkVendorRow {
  name?: string;
  category?: string;
  criticality?: string;
  primaryContactEmail?: string;
}

export function validateBulkVendorRow(row: BulkVendorRow, index: number): string | null {
  const label = `Row ${index + 1}`;
  if (!row.name?.trim()) return `${label}: name is required.`;
  if (!row.category?.trim()) return `${label}: category is required.`;
  const crit = row.criticality?.trim();
  if (
    crit &&
    !['Critical', 'High', 'Medium', 'Low'].some((level) => level.toLowerCase() === crit.toLowerCase())
  ) {
    return `${label}: criticality must be Critical, High, Medium, or Low.`;
  }
  if (row.primaryContactEmail?.trim() && !EMAIL_RE.test(row.primaryContactEmail.trim())) {
    return `${label}: invalid email.`;
  }
  return null;
}
