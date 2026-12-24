import type { LegalSlug } from './legalIndex';

/** One block of a legal text. Plain text only: no links, no markup. */
export type LegalBlock =
  | { kind: 'p'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'table'; head: string[]; rows: string[][] };

export interface LegalSection {
  heading: string;
  blocks: LegalBlock[];
}

export interface LegalDocument {
  slug: LegalSlug;
  /** Where the wording came from, for whoever updates it. Not shown on the page. */
  source: string;
  intro: string[];
  sections: LegalSection[];
  /**
   * Questions for counsel or the owner that are not a blank in the text.
   * Shown only in the local draft preview; an approved document has none.
   */
  openItems: string[];
}

/** Every piece of text in a document, in reading order. */
export function legalTexts(doc: LegalDocument): string[] {
  const out: string[] = [...doc.intro];
  for (const section of doc.sections) {
    out.push(section.heading);
    for (const block of section.blocks) {
      if (block.kind === 'p') out.push(block.text);
      else if (block.kind === 'list') out.push(...block.items);
      else {
        out.push(...block.head);
        for (const row of block.rows) out.push(...row);
      }
    }
  }
  return out;
}

const BLANK_RE = /\[[^\]]*\]/g;
/** Other ways an unfinished text marks a gap. */
const PLACEHOLDER_RE = /\b(TBD|TODO|TBC|lorem ipsum)\b|_{3,}|\{\{|<[^>]*>/i;

/** Blanks still left in [square brackets]: a missing company fact or an open decision. */
export function findBlanks(doc: LegalDocument): string[] {
  const found: string[] = [];
  for (const text of legalTexts(doc)) {
    const hits = text.match(BLANK_RE);
    if (hits) found.push(...hits);
  }
  return found;
}

/** A text may go out only when it exists and has no blank and no open question left. */
export function isCompleteDocument(doc: LegalDocument): boolean {
  if (doc.sections.length === 0 || doc.openItems.length > 0 || findBlanks(doc).length > 0) return false;
  // No empty section, paragraph, list item or table cell either.
  if (doc.sections.some((section) => section.blocks.length === 0)) return false;
  if (doc.sections.some((section) => section.blocks.some((b) => (b.kind === 'list' ? b.items.length === 0 : b.kind === 'table' ? b.rows.length === 0 : false)))) return false;
  return legalTexts(doc).every((text) => text.trim() !== '' && !PLACEHOLDER_RE.test(text));
}

export async function loadLegalDocument(slug: LegalSlug): Promise<LegalDocument> {
  switch (slug) {
    case 'privacy':
      return (await import('./content/privacy')).PRIVACY_NOTICE;
    case 'terms':
      return (await import('./content/terms')).TERMS_OF_SERVICE;
    case 'security':
      return (await import('./content/security')).SECURITY_OVERVIEW;
  }
}
