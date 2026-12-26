/**
 * AI evidence review: which uploaded files may be read, and how much of them (#437).
 *
 * Pure (no network, no Firestore, no Storage) so the server, the unit tests and
 * the golden-set gate run the same rules.
 *
 * A file is eligible only when the backend malware scanner recorded it as clean
 * for one exact Storage generation. The server then reads exactly that
 * generation. Anything else (pending, failed, quarantined, a record without a
 * generation, a path outside this assessment) is never opened.
 */

import {
  isPortalEvidencePath,
  isTrustedState,
  lookupTrustRecord,
  type EvidenceTrustMap,
} from '../vendor/evidenceTrust';
import type { ReviewFilePage } from './evidenceReview';

/** Files opened in one review. Further clean files are listed as not read. */
export const MAX_REVIEW_FILES = 8;
/** Larger files are not parsed: the app instance has 512 MiB of memory in total. */
export const MAX_REVIEW_FILE_BYTES = 10 * 1024 * 1024;
/** Pages parsed per file. */
export const MAX_REVIEW_FILE_PAGES = 400;
/** Longest page text sent to the model. */
export const MAX_FILE_PAGE_CHARS = 8000;
/**
 * Total file text sent in one review, about a 100-page report. This is the cost
 * cap: pages past it are not sent and the card says so.
 */
export const MAX_FILE_CHARS = 300_000;
/** Less text than this in a whole file means a scan without a text layer. */
export const MIN_FILE_TEXT_CHARS = 200;
export const MAX_FILE_NAME_CHARS = 120;

export const READABLE_CONTENT_TYPES: readonly string[] = ['application/pdf'];

export type EligibleReviewFile = {
  /** F<n>, in questionnaire order. */
  fileId: string;
  storagePath: string;
  /** The generation the scanner marked clean. Only these bytes are read. */
  generation: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  questionId: string;
  questionNumber: number;
};

export type ReviewFileStatus =
  /** Text was taken from the file and sent (all of it or the first part). */
  | 'read'
  /** No text layer: a scanned document or an image-only PDF. */
  | 'no_text'
  /** Not a PDF. */
  | 'unsupported_type'
  | 'too_large'
  /** The parser refused the file, it broke a limit, or the clean version is gone. */
  | 'unreadable'
  /**
   * Not the file's fault: it could not be fetched, or the reader was busy, too
   * slow or could not start. Running the review again may read it.
   */
  | 'try_again'
  /** The review's text budget or file count was used up before this file. */
  | 'over_budget';

/** What the server's reader returns for one file, before the budget is applied. */
export type ExtractedReviewFile = {
  file: EligibleReviewFile;
  status: ReviewFileStatus;
  /** Text per page, index 0 is page 1. Empty unless status is 'read'. */
  pages: string[];
  /** Pages in the document, when the parser got that far. */
  pagesTotal: number;
  /** With 'try_again': the reader was too busy to take the file at all. */
  busy?: boolean;
};

/** Stored on the review and shown on the card. */
export type ReviewFileSummary = {
  fileId: string;
  fileName: string;
  questionNumber: number;
  status: ReviewFileStatus;
  /** Pages covered from the start of the file, counting pages without text. */
  pagesRead: number;
  pagesTotal: number;
};

type AssessmentLike = {
  questions?: unknown;
  evidenceByQuestion?: unknown;
  evidenceTrustByStoragePath?: unknown;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function cleanFileName(value: unknown): string {
  const flat =
    typeof value === 'string'
      ? value
          // eslint-disable-next-line no-control-regex
          .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      : '';
  return (flat || 'Uploaded file').slice(0, MAX_FILE_NAME_CHARS);
}

/**
 * The files a review may read, in questionnaire order. `uploadsOn` is the
 * system/uploads switch: with it off the list is empty, whatever is stored.
 *
 * The file's type, size and generation come from the trust record the backend
 * wrote, never from the entry the vendor's browser saved.
 *
 * `noticeFromMs` (#437): where the deployment names the moment from which the vendor's
 * upload screen has carried the AI notice, only files checked by the scanner at or after
 * that moment are read. The time is the scanner's own, written by the backend right after
 * the upload; an upload time in the file's stored name that lies before the moment also
 * leaves the file out. null means no such moment is set; anything that is not a finite time reads
 * no file at all.
 */
export function eligibleReviewFiles(
  assessmentId: string,
  assessment: AssessmentLike,
  uploadsOn: boolean,
  noticeFromMs: number | null = null,
): EligibleReviewFile[] {
  if (!uploadsOn || !assessmentId) return [];
  if (noticeFromMs !== null && !Number.isFinite(noticeFromMs)) return [];
  const questions = Array.isArray(assessment.questions) ? assessment.questions : [];
  const evidence = record(assessment.evidenceByQuestion);
  const trustMap = record(assessment.evidenceTrustByStoragePath) as EvidenceTrustMap;
  const seen = new Set<string>();
  const files: EligibleReviewFile[] = [];

  questions.forEach((raw, index) => {
    const questionId = typeof record(raw).id === 'string' ? (record(raw).id as string).trim() : '';
    if (!questionId) return;
    const items = Array.isArray(evidence[questionId]) ? (evidence[questionId] as unknown[]) : [];
    for (const rawItem of items) {
      const item = record(rawItem);
      const storagePath = typeof item.storagePath === 'string' ? item.storagePath : '';
      if (!storagePath || seen.has(storagePath)) continue;
      if (!isPortalEvidencePath(assessmentId, storagePath)) continue;
      const trust = lookupTrustRecord(storagePath, trustMap);
      if (!trust || !isTrustedState(trust.state)) continue;
      if (trust.storagePath !== storagePath) continue;
      const generation = trust.generation != null ? String(trust.generation).trim() : '';
      if (!/^\d+$/.test(generation)) continue;
      if (noticeFromMs !== null) {
        const scannedAt = typeof trust.scanner?.scannedAt === 'string' ? Date.parse(trust.scanner.scannedAt) : NaN;
        if (!Number.isFinite(scannedAt) || scannedAt < noticeFromMs) continue;
        // A file scanned again later keeps its upload moment in its name (the browser's
        // clock, so it can only narrow what is read, never widen it).
        const stamp = /^(\d{13})_/.exec(storagePath.split('/').pop() || '');
        if (stamp && Number(stamp[1]) < noticeFromMs) continue;
      }
      seen.add(storagePath);
      files.push({
        fileId: `F${files.length + 1}`,
        storagePath,
        generation,
        fileName: cleanFileName(item.fileName),
        contentType: String(trust.contentType || '').trim().toLowerCase(),
        sizeBytes: Number(trust.sizeBytes) || 0,
        questionId,
        questionNumber: index + 1,
      });
    }
  });
  return files;
}

/** Stable text of the eligible files, for the hash that ties a review to what it covered. */
export function canonicalFileText(files: EligibleReviewFile[]): string {
  return JSON.stringify(files.map((f) => [f.fileId, f.storagePath, f.generation, f.questionId]));
}

/** Checks that need no bytes. Returns the status that stops the file from being fetched, if any. */
export function preReadStatus(
  file: EligibleReviewFile,
): Extract<ReviewFileStatus, 'unsupported_type' | 'too_large'> | null {
  if (!READABLE_CONTENT_TYPES.includes(file.contentType)) return 'unsupported_type';
  if (!file.sizeBytes || file.sizeBytes > MAX_REVIEW_FILE_BYTES) return 'too_large';
  return null;
}

function tidyPageText(raw: string): string {
  // Bound the work first: the result is cut to MAX_FILE_PAGE_CHARS anyway.
  const text = raw.length > MAX_FILE_PAGE_CHARS * 4 ? raw.slice(0, MAX_FILE_PAGE_CHARS * 4) : raw;
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, ' ')
      .replace(/[ \t]+/g, ' ')
      // One pass over each run of white space. `\s*\n\s*` did the same but took quadratic time
      // on long runs of white space without a line break (a page of U+2003, for example).
      .replace(/\s+/g, (run) => (run.includes('\n') ? '\n' : run))
      .trim()
  );
}

/**
 * How much of the review's text budget these pages would use, counted the way
 * `buildFilePages` counts it: tidied, and each page capped.
 */
export function fileBudgetChars(pages: string[]): number {
  return pages.reduce((sum, page) => sum + Math.min(tidyPageText(page).length, MAX_FILE_PAGE_CHARS), 0);
}

/**
 * Apply the text budget. Whole pages are sent in order until the budget is
 * used up; a page is never cut in the middle except at MAX_FILE_PAGE_CHARS.
 */
export function buildFilePages(
  extracted: ExtractedReviewFile[],
  maxChars: number = MAX_FILE_CHARS,
): { pages: ReviewFilePage[]; files: ReviewFileSummary[]; pagesOmitted: number } {
  const pages: ReviewFilePage[] = [];
  const files: ReviewFileSummary[] = [];
  let used = 0;
  let pagesOmitted = 0;

  for (const entry of extracted) {
    const { file } = entry;
    const summary: ReviewFileSummary = {
      fileId: file.fileId,
      fileName: file.fileName,
      questionNumber: file.questionNumber,
      status: entry.status,
      pagesRead: 0,
      pagesTotal: Math.max(entry.pagesTotal || 0, entry.pages.length),
    };
    if (entry.status === 'read') {
      const texts = entry.pages.map(tidyPageText);
      const total = texts.reduce((sum, t) => sum + t.length, 0);
      if (total < MIN_FILE_TEXT_CHARS) {
        summary.status = 'no_text';
      } else {
        let full = false;
        let sent = 0;
        texts.forEach((raw, i) => {
          const text = raw.length > MAX_FILE_PAGE_CHARS ? raw.slice(0, MAX_FILE_PAGE_CHARS) : raw;
          if (full || used + text.length > maxChars) {
            full = true;
            pagesOmitted += 1;
            return;
          }
          // A page without text (a picture, a blank page) was still covered.
          summary.pagesRead += 1;
          if (!text) return;
          used += text.length;
          sent += 1;
          pages.push({
            sourceId: `${file.fileId}P${i + 1}`,
            fileId: file.fileId,
            fileName: file.fileName,
            questionId: file.questionId,
            questionNumber: file.questionNumber,
            page: i + 1,
            text,
          });
        });
        // Pages the parser never reached (past MAX_REVIEW_FILE_PAGES) were not read either.
        pagesOmitted += Math.max(0, summary.pagesTotal - texts.length);
        if (sent === 0) {
          summary.status = 'over_budget';
          summary.pagesRead = 0;
        }
      }
    }
    files.push(summary);
  }
  return { pages, files, pagesOmitted };
}
