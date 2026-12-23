import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  MAX_FILE_CHARS,
  MAX_FILE_PAGE_CHARS,
  MAX_REVIEW_FILE_BYTES,
  MAX_REVIEW_FILE_PAGES,
  MAX_REVIEW_FILES,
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
 * - A clean malware verdict does not make a file safe to parse: a small PDF can
 *   expand to gigabytes. The PDF is parsed in a separate operating-system
 *   process, never in the process that serves requests. That process gets no
 *   environment variables, a V8 heap limit, an address-space limit where the
 *   shell supports it, and is killed when its resident memory, its output or its
 *   run time passes a limit. If it dies, only that file is lost.
 * - Nothing here writes anywhere. Bytes and text live only in memory for the
 *   length of the request.
 */

export const PARSE_TIMEOUT_MS = 20_000;
/** All files of one review together. */
export const PARSE_BUDGET_MS = 40_000;
export const DOWNLOAD_TIMEOUT_MS = 15_000;
/**
 * The parser process is killed above this resident size. The app instance has
 * 512 MiB in total; an idle parser is around 100 MB.
 */
export const PARSE_MAX_RSS_BYTES = 256 * 1024 * 1024;
/** Backstop below the watchdog: Node does not start under much less than this. */
export const PARSE_ADDRESS_SPACE_KB = 1024 * 1024;
export const PARSE_MAX_HEAP_MB = 128;
/** Parses waiting for their turn. One more is refused as busy. */
export const PARSE_MAX_WAITING = 3;
const WATCHDOG_INTERVAL_MS = 50;

export type PdfTextFailure =
  /** The parser refused the file or broke a limit: the same file would fail again. */
  | 'parse_error'
  | 'limit'
  /** Not about the file: the parser could not start, was too slow under load, or was busy. */
  | 'timeout'
  | 'start_failed'
  | 'busy';

export type PdfTextResult =
  | { ok: true; pages: string[]; pagesTotal: number }
  | { ok: false; reason: PdfTextFailure };

export type ReviewFileReaderDeps = {
  /** The bytes of exactly this generation, or null when it no longer exists. */
  download: (storagePath: string, generation: string) => Promise<Buffer | null>;
  extractPdfText: (bytes: Buffer, options?: { timeoutMs?: number }) => Promise<PdfTextResult>;
  now?: () => number;
  /** Reason codes only: never a file name, path or text. */
  log?: (reason: string) => void;
};

/**
 * Runs in the parser process. Reads the PDF from stdin, writes one JSON line.
 * Text is capped per page and in total while it is collected, so one huge page
 * cannot be built up in memory or sent back.
 */
const CHILD_SOURCE = `
const fs = require('node:fs');
try { fs.writeFileSync('/proc/self/oom_score_adj', '1000'); } catch {}
const [moduleUrl, maxPages, maxPageChars, maxChars] = process.argv.slice(1);
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', async () => {
  try {
    const { getDocumentProxy } = await import(moduleUrl);
    const pdf = await getDocumentProxy(new Uint8Array(Buffer.concat(chunks)), {
      isEvalSupported: false,
      disableFontFace: true,
      useSystemFonts: false,
    });
    const pagesTotal = pdf.numPages;
    const pages = [];
    let chars = 0;
    for (let n = 1; n <= Math.min(pagesTotal, Number(maxPages)); n += 1) {
      const page = await pdf.getPage(n);
      const reader = page.streamTextContent().getReader();
      let text = '';
      while (text.length < Number(maxPageChars)) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const item of value.items) {
          if (typeof item.str !== 'string') continue;
          text += item.str;
          if (item.hasEOL) text += '\\n';
          if (text.length >= Number(maxPageChars)) break;
        }
      }
      await reader.cancel().catch(() => {});
      page.cleanup();
      text = text.slice(0, Number(maxPageChars));
      pages.push(text);
      chars += text.length;
      if (chars > Number(maxChars)) break;
    }
    process.stdout.write(JSON.stringify({ pages, pagesTotal }), () => process.exit(0));
  } catch {
    process.stdout.write(JSON.stringify({ failed: true }), () => process.exit(0));
  }
});
`;

let cachedModuleUrl = '';
/** Throws when the PDF library cannot be found: a broken install, not a bad file. */
export function pdfModuleUrl(): string {
  if (!cachedModuleUrl) {
    // Resolved from the working directory: the bundled server (dist/server.cjs)
    // and the dev server both start in the app root, next to node_modules.
    const require = createRequire(path.join(process.cwd(), 'package.json'));
    cachedModuleUrl = pathToFileURL(require.resolve('unpdf')).href;
  }
  return cachedModuleUrl;
}

function residentBytes(pid: number): number {
  try {
    const pages = Number(readFileSync(`/proc/${pid}/statm`, 'utf8').split(' ')[1]);
    return Number.isFinite(pages) ? pages * 4096 : 0;
  } catch {
    return 0;
  }
}

export type ParseOptions = {
  timeoutMs?: number;
  maxRssBytes?: number;
  /** 0 turns the address-space limit off (tests of the watchdog). */
  addressSpaceKb?: number;
  maxPages?: number;
  maxPageChars?: number;
  maxChars?: number;
};

/**
 * One parse at a time per server process: the instance has little memory and
 * one CPU. A few parses may wait; beyond that the caller is told it is busy.
 */
let parseQueue: Promise<unknown> = Promise.resolve();
let waiting = 0;

/** Parse a PDF in a separate process. Never throws and never rejects. */
export function extractPdfTextInChild(bytes: Buffer, options: ParseOptions = {}): Promise<PdfTextResult> {
  if (waiting >= PARSE_MAX_WAITING) return Promise.resolve({ ok: false, reason: 'busy' });
  waiting += 1;
  const run = parseQueue.then(() => {
    waiting -= 1;
    return parseInChild(bytes, options);
  });
  parseQueue = run.catch(() => null);
  return run.catch((): PdfTextResult => ({ ok: false, reason: 'start_failed' }));
}

function parseInChild(bytes: Buffer, options: ParseOptions): Promise<PdfTextResult> {
  return new Promise((resolve) => {
    let moduleUrl: string;
    try {
      moduleUrl = pdfModuleUrl();
    } catch {
      resolve({ ok: false, reason: 'start_failed' });
      return;
    }
    const maxChars = options.maxChars ?? MAX_FILE_CHARS * 2;
    const maxPageChars = options.maxPageChars ?? MAX_FILE_PAGE_CHARS * 2;
    const maxPages = options.maxPages ?? MAX_REVIEW_FILE_PAGES;
    // Text is capped in the child; the JSON around it stays well under this.
    const maxOutputBytes = maxChars * 4 + maxPages * 16 + 1_000_000;
    const nodeArgs = [
      `--max-old-space-size=${PARSE_MAX_HEAP_MB}`,
      '-e',
      CHILD_SOURCE,
      moduleUrl,
      String(maxPages),
      String(maxPageChars),
      String(maxChars),
    ];
    const addressSpaceKb = options.addressSpaceKb ?? PARSE_ADDRESS_SPACE_KB;
    const useShell = addressSpaceKb > 0 && existsSync('/bin/sh');
    const command = useShell ? '/bin/sh' : process.execPath;
    const args = useShell
      ? ['-c', 'ulimit -v "$0" 2>/dev/null; exec "$@"', String(addressSpaceKb), process.execPath, ...nodeArgs]
      : nodeArgs;

    let settled = false;
    let started = false;
    const out: Buffer[] = [];
    let outBytes = 0;
    let child: ReturnType<typeof spawn>;
    const finish = (value: PdfTextResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watchdog);
      try {
        child?.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      resolve(value);
    };
    const timer = setTimeout(
      () => finish({ ok: false, reason: 'timeout' }),
      options.timeoutMs ?? PARSE_TIMEOUT_MS,
    );
    const maxRss = options.maxRssBytes ?? PARSE_MAX_RSS_BYTES;
    const watchdog = setInterval(() => {
      if (child?.pid && residentBytes(child.pid) > maxRss) finish({ ok: false, reason: 'limit' });
    }, WATCHDOG_INTERVAL_MS);

    try {
      // No environment: the parser handles vendor bytes and needs no secret or setting.
      child = spawn(command, args, { env: {}, stdio: ['pipe', 'pipe', 'ignore'], cwd: process.cwd() });
    } catch {
      finish({ ok: false, reason: 'start_failed' });
      return;
    }
    child.once('spawn', () => {
      started = true;
    });
    child.once('error', () => finish({ ok: false, reason: started ? 'parse_error' : 'start_failed' }));
    child.stdout?.on('data', (chunk: Buffer) => {
      outBytes += chunk.length;
      if (outBytes > maxOutputBytes) {
        finish({ ok: false, reason: 'limit' });
        return;
      }
      out.push(chunk);
    });
    child.once('close', (code) => {
      if (settled) return;
      try {
        const message = JSON.parse(Buffer.concat(out).toString('utf8')) as {
          pages?: unknown;
          pagesTotal?: unknown;
          failed?: boolean;
        };
        if (code !== 0 || message.failed || !Array.isArray(message.pages)) {
          finish({ ok: false, reason: 'parse_error' });
          return;
        }
        const pages = message.pages.map((p) => (typeof p === 'string' ? p : ''));
        finish({ ok: true, pages, pagesTotal: Number(message.pagesTotal) || pages.length });
      } catch {
        // Killed by a limit, crashed, or never got as far as loading the library.
        finish({ ok: false, reason: 'parse_error' });
      }
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(bytes);
  });
}

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('deadline')), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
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
  const now = deps.now || Date.now;
  const log = deps.log || ((reason: string) => console.warn(`[ai] evidence file not read: ${reason}`));
  const startedAt = now();
  const out: ExtractedReviewFile[] = [];
  const skip = (file: EligibleReviewFile, status: ExtractedReviewFile['status']) =>
    out.push({ file, status, pages: [], pagesTotal: 0 });
  let chars = 0;
  let opened = 0;
  for (const file of files) {
    const early = preReadStatus(file);
    if (early) {
      skip(file, early);
      continue;
    }
    // The limits count files actually opened, so files that are never fetched use none of them.
    if (opened >= MAX_REVIEW_FILES || chars >= maxChars) {
      skip(file, 'over_budget');
      continue;
    }
    const left = PARSE_BUDGET_MS - (now() - startedAt);
    if (left < 1000) {
      log('review_time_budget');
      skip(file, 'try_again');
      continue;
    }
    opened += 1;
    let bytes: Buffer | null;
    try {
      bytes = await withDeadline(deps.download(file.storagePath, file.generation), DOWNLOAD_TIMEOUT_MS);
    } catch {
      log('fetch_failed');
      skip(file, 'try_again');
      continue;
    }
    if (!bytes) {
      // The clean generation is gone (replaced or deleted): nothing trusted to read.
      skip(file, 'unreadable');
      continue;
    }
    if (bytes.byteLength > MAX_REVIEW_FILE_BYTES) {
      skip(file, 'too_large');
      continue;
    }
    // Not a PDF, whatever the stored type says: do not hand it to the parser.
    if (bytes.subarray(0, 1024).indexOf('%PDF-') < 0) {
      skip(file, 'unreadable');
      continue;
    }
    const parsed = await deps
      .extractPdfText(bytes, { timeoutMs: Math.min(PARSE_TIMEOUT_MS, left) })
      .catch((): PdfTextResult => ({ ok: false, reason: 'start_failed' }));
    if (!parsed.ok) {
      log(parsed.reason);
      // A file the parser refuses stays refused. Anything else may work on another try.
      skip(file, parsed.reason === 'parse_error' || parsed.reason === 'limit' ? 'unreadable' : 'try_again');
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
