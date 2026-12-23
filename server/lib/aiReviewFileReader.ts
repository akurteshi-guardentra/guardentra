import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  MAX_FILE_CHARS,
  MAX_REVIEW_FILE_BYTES,
  MAX_REVIEW_FILE_PAGES,
  preReadStatus,
  type EligibleReviewFile,
  type ExtractedReviewFile,
} from '../../src/lib/aiReview/reviewFiles.ts';
import { authoritativeGeneration, fileAtGeneration, isPinnedGenerationMiss } from './storageGeneration.ts';

/**
 * Reads the text of uploaded evidence files for the AI evidence review (#437).
 *
 * - Only files the caller already found eligible (scanner verdict clean) are
 *   fetched, and only at the generation the scanner marked clean. If that
 *   generation is gone, the file is not read.
 * - A clean malware verdict does not make a file safe to parse. The PDF is
 *   parsed in a worker thread with a memory limit and a time limit, with script
 *   evaluation off. A file the parser cannot handle is reported as unreadable
 *   and the review goes on without it.
 * - Nothing here writes anywhere. Bytes and text live only in memory for the
 *   length of the request.
 */

export const PARSE_TIMEOUT_MS = 20_000;
/** The app instance has 512 MiB; the parser gets a bounded share of it. */
export const PARSE_MAX_HEAP_MB = 192;

export type PdfTextResult = { pages: string[]; pagesTotal: number };

export type ReviewFileReaderDeps = {
  /** The bytes of exactly this generation, or null when it no longer exists. */
  download: (storagePath: string, generation: string) => Promise<Buffer | null>;
  /** Page texts, or null when the file cannot be parsed. */
  extractPdfText: (bytes: Buffer) => Promise<PdfTextResult | null>;
};

const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  const { getDocumentProxy } = await import(workerData.moduleUrl);
  const pdf = await getDocumentProxy(new Uint8Array(workerData.bytes), {
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
  });
  const pagesTotal = pdf.numPages;
  const pages = [];
  let chars = 0;
  for (let n = 1; n <= Math.min(pagesTotal, workerData.maxPages); n += 1) {
    const page = await pdf.getPage(n);
    const content = await page.getTextContent();
    let text = '';
    for (const item of content.items) {
      if (typeof item.str !== 'string') continue;
      text += item.str;
      if (item.hasEOL) text += '\\n';
    }
    page.cleanup();
    pages.push(text);
    chars += text.length;
    if (chars > workerData.maxChars) break;
  }
  parentPort.postMessage({ pages, pagesTotal });
})().catch(() => parentPort.postMessage({ failed: true }));
`;

let cachedModuleUrl = '';
function pdfModuleUrl(): string {
  if (!cachedModuleUrl) {
    // Resolved from the working directory: the bundled server (dist/server.cjs)
    // and the dev server both start in the app root, next to node_modules.
    const require = createRequire(path.join(process.cwd(), 'package.json'));
    cachedModuleUrl = pathToFileURL(require.resolve('unpdf')).href;
  }
  return cachedModuleUrl;
}

/**
 * One parse at a time per server process. The instance has little memory and
 * serves many requests at once; two large reports parsed side by side could
 * exhaust it. Later parses wait their turn.
 */
let parseQueue: Promise<unknown> = Promise.resolve();

/** Parse a PDF in a worker thread. Resolves null on any failure, limit or timeout. */
export function extractPdfTextInWorker(
  bytes: Buffer,
  options: { timeoutMs?: number; maxHeapMb?: number; maxPages?: number; maxChars?: number } = {},
): Promise<PdfTextResult | null> {
  const run = parseQueue.then(() => parseInWorker(bytes, options));
  parseQueue = run.catch(() => null);
  return run;
}

function parseInWorker(
  bytes: Buffer,
  options: { timeoutMs?: number; maxHeapMb?: number; maxPages?: number; maxChars?: number } = {},
): Promise<PdfTextResult | null> {
  return new Promise((resolve) => {
    let settled = false;
    let worker: Worker | null = null;
    const finish = (value: PdfTextResult | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker?.terminate();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), options.timeoutMs ?? PARSE_TIMEOUT_MS);
    try {
      // A private copy, so the worker never shares memory with the request.
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      worker = new Worker(WORKER_SOURCE, {
        eval: true,
        workerData: {
          bytes: copy.buffer,
          moduleUrl: pdfModuleUrl(),
          maxPages: options.maxPages ?? MAX_REVIEW_FILE_PAGES,
          // Some slack over the budget; buildFilePages applies the exact cap.
          maxChars: options.maxChars ?? MAX_FILE_CHARS * 2,
        },
        transferList: [copy.buffer],
        resourceLimits: { maxOldGenerationSizeMb: options.maxHeapMb ?? PARSE_MAX_HEAP_MB },
        stdout: true,
        stderr: true,
      });
      worker.once('message', (message: { pages?: unknown; pagesTotal?: unknown; failed?: boolean }) => {
        if (!message || message.failed || !Array.isArray(message.pages)) {
          finish(null);
          return;
        }
        const pages = message.pages.map((p) => (typeof p === 'string' ? p : ''));
        const pagesTotal = Number(message.pagesTotal) || pages.length;
        finish({ pages, pagesTotal });
      });
      worker.once('error', () => finish(null));
      worker.once('exit', () => finish(null));
    } catch {
      finish(null);
    }
  });
}

/**
 * Read the eligible files one after another. Never throws: every file ends
 * with a status, and the review continues with whatever could be read.
 */
export async function readReviewFiles(
  files: EligibleReviewFile[],
  deps: ReviewFileReaderDeps,
  maxChars: number = MAX_FILE_CHARS,
): Promise<ExtractedReviewFile[]> {
  const out: ExtractedReviewFile[] = [];
  let chars = 0;
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    const skip = preReadStatus(file, i);
    if (skip) {
      out.push({ file, status: skip, pages: [], pagesTotal: 0 });
      continue;
    }
    if (chars >= maxChars) {
      // The text budget is already used up: do not fetch or parse more files.
      out.push({ file, status: 'over_budget', pages: [], pagesTotal: 0 });
      continue;
    }
    let bytes: Buffer | null;
    try {
      bytes = await deps.download(file.storagePath, file.generation);
    } catch {
      out.push({ file, status: 'fetch_failed', pages: [], pagesTotal: 0 });
      continue;
    }
    if (!bytes) {
      // The clean generation is gone (replaced or deleted): nothing trusted to read.
      out.push({ file, status: 'unreadable', pages: [], pagesTotal: 0 });
      continue;
    }
    if (bytes.byteLength > MAX_REVIEW_FILE_BYTES) {
      out.push({ file, status: 'too_large', pages: [], pagesTotal: 0 });
      continue;
    }
    // Not a PDF, whatever the stored type says: do not hand it to the parser.
    if (bytes.subarray(0, 1024).indexOf('%PDF-') < 0) {
      out.push({ file, status: 'unreadable', pages: [], pagesTotal: 0 });
      continue;
    }
    const parsed = await deps.extractPdfText(bytes).catch(() => null);
    if (!parsed) {
      out.push({ file, status: 'unreadable', pages: [], pagesTotal: 0 });
      continue;
    }
    chars += parsed.pages.reduce((sum, p) => sum + p.length, 0);
    out.push({ file, status: 'read', pages: parsed.pages, pagesTotal: parsed.pagesTotal });
  }
  return out;
}

/** Storage-backed download of one pinned generation, for the live route. */
export function liveReviewFileDownload(
  getBucket: () => {
    file: (name: string, options?: { generation?: string | number }) => {
      generation?: unknown;
      download: () => Promise<[Buffer]>;
    };
  },
): ReviewFileReaderDeps['download'] {
  return async (storagePath, generation) => {
    const bound = authoritativeGeneration(generation);
    if (!bound) return null;
    try {
      const [buffer] = await fileAtGeneration(getBucket(), storagePath, bound).download();
      return buffer;
    } catch (err) {
      if (isPinnedGenerationMiss(err)) return null;
      throw err;
    }
  };
}
