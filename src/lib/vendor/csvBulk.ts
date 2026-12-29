import type { RiskLevel } from './types';
import { sanitizeForSpreadsheet, validateBulkVendorRow, type BulkVendorRow } from './validators';

export const BULK_VENDOR_HEADERS = [
  'name',
  'category',
  'criticality',
  'primaryContactName',
  'primaryContactEmail',
] as const;

export interface ParsedBulkVendor extends BulkVendorRow {
  primaryContactName?: string;
  criticality?: RiskLevel | string;
}

export interface BulkParseResult {
  rows: ParsedBulkVendor[];
  errors: string[];
  duplicatesInFile: string[];
}

export type CsvDelimiter = ',' | ';' | '\t';

/** Minimal CSV line splitter supporting quoted fields. */
export function splitCsvLine(line: string, delimiter: CsvDelimiter = ','): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/** Excel in some locales exports `;` — pick the denser delimiter on the header row. */
export function detectCsvDelimiter(headerLine: string): CsvDelimiter {
  let commas = 0;
  let semis = 0;
  let tabs = 0;
  let inQuotes = false;
  for (let i = 0; i < headerLine.length; i++) {
    const ch = headerLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) continue;
    if (ch === ',') commas += 1;
    if (ch === ';') semis += 1;
    if (ch === '\t') tabs += 1;
  }
  // Excel's "Unicode Text" export separates with tabs.
  if (tabs > commas && tabs > semis) return '\t';
  return semis > commas ? ';' : ',';
}

/**
 * The text of an uploaded vendor file. Excel does not always save UTF-8: its
 * plain "CSV" in German, French or Spanish Windows is Windows-1252, and
 * "Unicode Text" is UTF-16. Read as UTF-8 those turned "Müller" into "M\uFFFDller"
 * without a word. Order: a UTF-16 mark, then strict UTF-8, then Windows-1252.
 */
export function decodeVendorFile(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

export function normalizeCriticality(value?: string): string {
  const raw = (value || '').trim();
  if (!raw) return 'Medium';
  const hit = (['Critical', 'High', 'Medium', 'Low'] as const).find(
    (level) => level.toLowerCase() === raw.toLowerCase()
  );
  return hit || raw;
}

function normalizeHeader(h: string): string {
  return h.trim().toLowerCase().replace(/\s+/g, '');
}

const HEADER_ALIASES: Record<string, keyof ParsedBulkVendor> = {
  name: 'name',
  vendor: 'name',
  vendorname: 'name',
  category: 'category',
  criticality: 'criticality',
  risk: 'criticality',
  risklevel: 'criticality',
  primarycontactname: 'primaryContactName',
  contact: 'primaryContactName',
  contactname: 'primaryContactName',
  primarycontactemail: 'primaryContactEmail',
  email: 'primaryContactEmail',
  contactemail: 'primaryContactEmail',
};

export function parseVendorCsv(text: string): BulkParseResult {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    return { rows: [], errors: ['CSV must include a header row and at least one data row.'], duplicatesInFile: [] };
  }

  const delimiter = detectCsvDelimiter(lines[0]);
  const headers = splitCsvLine(lines[0], delimiter).map(normalizeHeader);
  const indexMap: Partial<Record<keyof ParsedBulkVendor, number>> = {};
  headers.forEach((h, i) => {
    const key = HEADER_ALIASES[h];
    if (key) indexMap[key] = i;
  });

  if (indexMap.name == null || indexMap.category == null) {
    return {
      rows: [],
      errors: [
        'CSV header must include at least name and category columns (comma or semicolon separated).',
      ],
      duplicatesInFile: [],
    };
  }

  const rows: ParsedBulkVendor[] = [];
  const errors: string[] = [];
  const seen = new Map<string, number>();
  const duplicatesInFile: string[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i], delimiter);
    const row: ParsedBulkVendor = {
      name: sanitizeForSpreadsheet(cols[indexMap.name!] || ''),
      category: sanitizeForSpreadsheet(cols[indexMap.category!] || ''),
      criticality: normalizeCriticality(
        indexMap.criticality != null ? cols[indexMap.criticality] || 'Medium' : 'Medium'
      ),
      primaryContactName: sanitizeForSpreadsheet(
        indexMap.primaryContactName != null ? cols[indexMap.primaryContactName] || '' : ''
      ),
      primaryContactEmail: indexMap.primaryContactEmail != null ? cols[indexMap.primaryContactEmail] || '' : '',
    };

    const err = validateBulkVendorRow(row, i - 1);
    if (err) {
      errors.push(err);
      continue;
    }

    const key = row.name!.trim().toLowerCase();
    if (seen.has(key)) {
      duplicatesInFile.push(row.name!.trim());
    } else {
      seen.set(key, i);
    }

    rows.push(row);
  }

  return { rows, errors, duplicatesInFile };
}

export function buildVendorCsvTemplate(): string {
  const header = BULK_VENDOR_HEADERS.join(',');
  const sample = [
    'TechCloud Services,Cloud Services,High,Sarah Chen,sarah@techcloud.example',
    'DataForce LLC,Data Processing,Medium,Mark Reed,mark@dataforce.example',
  ].join('\n');
  return `${header}\n${sample}\n`;
}

export function downloadVendorCsvTemplate() {
  const blob = new Blob([buildVendorCsvTemplate()], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'guardentra-vendors-template.csv';
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/** Exact-name duplicates against existing register (case-insensitive). */
export function findExistingDuplicates(
  rows: ParsedBulkVendor[],
  existingNames: string[]
): string[] {
  const existing = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  const hits: string[] = [];
  for (const row of rows) {
    const name = row.name?.trim() || '';
    if (name && existing.has(name.toLowerCase())) hits.push(name);
  }
  return [...new Set(hits)];
}

/** Company-form words that do not tell two vendors apart ("Acme Inc." and "ACME" are one company). */
const LEGAL_SUFFIXES = new Set([
  'inc', 'incorporated', 'llc', 'llp', 'lp', 'ltd', 'limited', 'corp', 'corporation', 'co', 'company',
  'plc', 'gmbh', 'ag', 'kg', 'ug', 'sa', 'sas', 'sarl', 'srl', 'spa', 'bv', 'nv', 'ab', 'as', 'oy', 'pty', 'pte',
  'doo', 'dooel', 'shpk', 'kft', 'sro', 'доо', 'дооел',
]);

/**
 * A vendor name reduced to what identifies the company: lower case, accents
 * and punctuation removed, "&" read as "and", a leading "the" and trailing
 * company-form words dropped. Two names with the same key are very likely the
 * same vendor. Empty when nothing is left to compare.
 */
export function vendorNameKey(name: string): string {
  const words = (name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    // Dotted abbreviations read as one word: "d.o.o." is "doo", "S.A." is "sa".
    .replace(/(?<![\p{L}\p{N}])(?:\p{L}\.){2,}/gu, (abbr) => abbr.replace(/\./g, '') + ' ')
    // Letters and digits of every script are kept: dropping non-Latin letters
    // would leave two different names with the same leftover ("24", a city).
    // Marks that belong to a letter (kana voicing, Indic and Thai vowel signs) stay with it.
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  if (words.length > 1 && words[0] === 'the') words.shift();
  while (words.length > 1 && LEGAL_SUFFIXES.has(words[words.length - 1])) words.pop();
  return words.join(' ');
}

export type DuplicateReason = 'same_name' | 'similar_name' | 'same_email';

export interface LikelyDuplicate {
  /** Position of the row in the parsed rows. */
  rowIndex: number;
  rowName: string;
  /** The vendor on the list, or the earlier row of the file, it resembles. */
  matchName: string;
  matchIn: 'register' | 'file';
  reason: DuplicateReason;
}

export const DUPLICATE_REASON_TEXT: Record<DuplicateReason, string> = {
  same_name: 'same name',
  similar_name: 'almost the same name',
  same_email: 'same contact email',
};

const emailKey = (value: unknown): string => (typeof value === 'string' ? value.trim().toLowerCase() : '');

/**
 * Rows that look like a vendor already on the list, or like an earlier row of
 * the same file: the same name, the same name apart from spelling details
 * (case, punctuation, "Inc"/"Ltd"/"GmbH"), or the same contact email.
 * One finding per row, the strongest first. A warning, not a verdict: two
 * different companies can share a contact address, so the person decides.
 */
export function findLikelyDuplicates(
  rows: readonly ParsedBulkVendor[],
  existing: readonly { name: string; primaryContactEmail?: string }[],
): LikelyDuplicate[] {
  const exact = new Map<string, { name: string; in: 'register' | 'file' }>();
  const similar = new Map<string, { name: string; in: 'register' | 'file' }>();
  const emails = new Map<string, { name: string; in: 'register' | 'file' }>();
  const remember = (name: string, email: unknown, where: 'register' | 'file') => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const entry = { name: trimmed, in: where };
    if (!exact.has(trimmed.toLowerCase())) exact.set(trimmed.toLowerCase(), entry);
    const key = vendorNameKey(trimmed);
    if (key && !similar.has(key)) similar.set(key, entry);
    const mail = emailKey(email);
    if (mail && !emails.has(mail)) emails.set(mail, entry);
  };
  for (const vendor of existing) remember(vendor.name || '', vendor.primaryContactEmail, 'register');

  const found: LikelyDuplicate[] = [];
  rows.forEach((row, rowIndex) => {
    const rowName = (row.name || '').trim();
    if (!rowName) return;
    const key = vendorNameKey(rowName);
    const mail = emailKey(row.primaryContactEmail);
    const hit =
      (exact.get(rowName.toLowerCase()) && { m: exact.get(rowName.toLowerCase())!, reason: 'same_name' as const }) ||
      (key && similar.get(key) && { m: similar.get(key)!, reason: 'similar_name' as const }) ||
      (mail && emails.get(mail) && { m: emails.get(mail)!, reason: 'same_email' as const }) ||
      null;
    if (hit) {
      found.push({ rowIndex, rowName, matchName: hit.m.name, matchIn: hit.m.in, reason: hit.reason });
    }
    // Later rows are compared with this one too, also when it is itself a duplicate.
    remember(rowName, row.primaryContactEmail, 'file');
  });
  return found;
}
