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
  fileBudgetChars,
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
 *   environment variables, a V8 heap limit and a kernel limit on its data
 *   segment, and is killed when its resident memory, its output or its run time
 *   passes a limit. If a limit cannot be set or checked, no file is parsed. If
 *   the parser dies, only that file is lost.
 * - This bounds resources; it is not a sandbox. The parser runs as the same
 *   user with the same network as the server. A flaw in the PDF library that
 *   let a file run code would not be contained by it.
 * - Nothing here writes anywhere. Bytes and text live only in memory for the
 *   length of the request.
 */

export const PARSE_TIMEOUT_MS = 20_000;
/** All files of one review together. */
export const PARSE_BUDGET_MS = 40_000;
export const DOWNLOAD_TIMEOUT_MS = 15_000;
/**
 * The parser process is killed above this resident size. The app instance has
 * 512 MiB in total. An ordinary report peaks at 75 to 140 MB in the parser;
 * the kernel limit below stops it at about 165 MB. The watchdog polls, so the
 * parser can overshoot this number before it is killed.
 */
export const PARSE_MAX_RSS_BYTES = 200 * 1024 * 1024;
/** Reviews reading files at the same time in one server process. More are told to try again. */
export const MAX_CONCURRENT_FILE_REVIEWS = 2;
/**
 * Kernel limit on the parser's data segment (`ulimit -d`), the first line of
 * defence; the watchdog is the second. An address-space limit (`ulimit -v`)
 * does not work here: Node reserves about 1 GB of address space before it runs
 * anything, so a limit low enough to protect the instance leaves no room for
 * ordinary reports. Measured 23 Dec 2026: a 400-page text PDF is read under
 * this limit, and a 1 MB file that inflates to 1,000 MB is stopped.
 */
export const PARSE_DATA_LIMIT_KB = 200 * 1024;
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
  /** `detail` is an exit code or signal name for the log, never file content. */
  | { ok: false; reason: PdfTextFailure; detail?: string };

/**
 * Proves that the kernel really enforces the data limit here. Some sandboxes
 * accept `ulimit -d` and then do not apply it. A small program reserves memory
 * in steps past the limit without ever writing to it, so it stays small whether
 * or not the limit is real. Only its own report that a reservation was refused
 * counts as proof: a signal, a crash or a timeout proves nothing.
 */
/** Exit code of the wrapper shell when the kernel limit could not be set. */
const LIMIT_NOT_SET_EXIT = 97;
const CANARY_STOPPED_EXIT = 42;
const CANARY_STEP_BYTES = 32 * 1024 * 1024;
const CANARY_SOURCE = `
try { require('node:fs').writeFileSync('/proc/self/oom_score_adj', '1000'); } catch {}
const held = [];
let stopped = false;
try {
  for (let n = 0; n < Number(process.argv[1]); n += 1) held.push(new ArrayBuffer(${CANARY_STEP_BYTES}));
} catch {
  stopped = true;
}
process.stdout.write(stopped ? 'STOPPED' : 'SURVIVED', () => process.exit(stopped ? ${CANARY_STOPPED_EXIT} : 0));
`;
/** A proof that failed is tried again after this long; one that passed is kept. */
const LIMIT_PROOF_RETRY_MS = 60_000;

let limitProof: { at: number; result: Promise<boolean> } | null = null;

export function kernelLimitEnforced(
  dataLimitKb: number = PARSE_DATA_LIMIT_KB,
  now: () => number = Date.now,
): Promise<boolean> {
  if (dataLimitKb !== PARSE_DATA_LIMIT_KB) return proveKernelLimit(dataLimitKb);
  if (limitProof) {
    const cached = limitProof;
    return cached.result.then((enforced) => {
      if (enforced || now() - cached.at < LIMIT_PROOF_RETRY_MS) return enforced;
      if (limitProof === cached) limitProof = { at: now(), result: proveKernelLimit(dataLimitKb) };
      return limitProof!.result;
    });
  }
  limitProof = { at: now(), result: proveKernelLimit(dataLimitKb) };
  return limitProof.result;
}

/** Tests only: forget the proof, or plant one made at a given time. */
export function resetKernelLimitProofForTests(planted?: { at: number; enforced: boolean }): void {
  limitProof = planted ? { at: planted.at, result: Promise.resolve(planted.enforced) } : null;
}

const LIMIT_WRAPPER = `ulimit -d "$0" || exit ${LIMIT_NOT_SET_EXIT}; exec "$@"`;

/** `wrapper` is for tests only: a shell line that stands in for a platform that ignores the limit. */
export async function proveKernelLimit(dataLimitKb: number, wrapper: string = LIMIT_WRAPPER): Promise<boolean> {
  // The same reservations must be refused under the limit and allowed under a much higher
  // one. Otherwise something else refused them (an address-space or memory limit of the
  // platform), which says nothing about this limit.
  const steps = Math.ceil((dataLimitKb * 1024) / CANARY_STEP_BYTES) + 2;
  if ((await runCanary(dataLimitKb, steps, wrapper)) !== 'stopped') return false;
  return (await runCanary(dataLimitKb * CANARY_CONTROL_FACTOR, steps, wrapper)) === 'survived';
}

const CANARY_CONTROL_FACTOR = 4;

function runCanary(dataLimitKb: number, steps: number, wrapper: string): Promise<'stopped' | 'survived' | 'unknown'> {
  return new Promise((resolve) => {
    if (!existsSync('/bin/sh')) {
      resolve('unknown');
      return;
    }
    let settled = false;
    let output = '';
    let child: ReturnType<typeof spawn>;
    const finish = (seen: 'stopped' | 'survived' | 'unknown') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watchdog);
      try {
        child?.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      resolve(seen);
    };
    const timer = setTimeout(() => finish('unknown'), 10_000);
    // The canary only reserves memory, so it should stay small. This is a second guard.
    const watchdog = setInterval(() => {
      if (child?.pid && residentBytes(child.pid) > PARSE_MAX_RSS_BYTES) finish('unknown');
    }, 20);
    try {
      child = spawn(
        '/bin/sh',
        [
          '-c',
          wrapper,
          String(dataLimitKb),
          process.execPath,
          `--max-old-space-size=${PARSE_MAX_HEAP_MB}`,
          '-e',
          CANARY_SOURCE,
          String(steps),
        ],
        { env: {}, stdio: ['ignore', 'pipe', 'ignore'], cwd: process.cwd() },
      );
    } catch {
      finish('unknown');
      return;
    }
    child.once('error', () => finish('unknown'));
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
    child.once('close', (code, signal) => {
      if (!signal && code === CANARY_STOPPED_EXIT && output === 'STOPPED') finish('stopped');
      else if (!signal && code === 0 && output === 'SURVIVED') finish('survived');
      else finish('unknown');
    });
  });
}

export type ReviewFileReaderDeps = {
  /** The bytes of exactly this generation, or null when it no longer exists. */
  download: (storagePath: string, generation: string) => Promise<Buffer | null>;
  extractPdfText: (bytes: Buffer, options?: { timeoutMs?: number }) => Promise<PdfTextResult>;
  now?: () => number;
  /** Reason codes only: never a file name, path or text. */
  log?: (reason: string) => void;
};

/** First line the parser prints, once the PDF library is loaded. */
const READY_LINE = 'READY';

/**
 * Runs in the parser process. Reads the PDF from stdin, prints READY once the
 * library is loaded, then one JSON line.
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
    process.stdout.write('READY\\n');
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
  /** Tests only: 0 runs without the kernel limit, to try the watchdog on its own. */
  dataLimitKb?: number;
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
  // The time limit covers the wait for a turn as well as the parse itself.
  const deadline = Date.now() + (options.timeoutMs ?? PARSE_TIMEOUT_MS);
  const run = parseQueue.then((): Promise<PdfTextResult> => {
    waiting -= 1;
    const left = deadline - Date.now();
    if (left <= 0) return Promise.resolve({ ok: false, reason: 'busy' });
    return parseInChild(bytes, { ...options, timeoutMs: left });
  });
  parseQueue = run.catch(() => null);
  return run.catch((): PdfTextResult => ({ ok: false, reason: 'start_failed' }));
}

async function parseInChild(bytes: Buffer, options: ParseOptions): Promise<PdfTextResult> {
  const dataLimitKb = options.dataLimitKb ?? PARSE_DATA_LIMIT_KB;
  const startedAt = Date.now();
  if (dataLimitKb !== 0 && Number.isFinite(dataLimitKb) && !(await kernelLimitEnforced(dataLimitKb))) {
    return { ok: false, reason: 'start_failed', detail: 'limit_not_enforced' };
  }
  // The first parse of a process also waits for the limit proof: that time is part of its limit.
  const left = (options.timeoutMs ?? PARSE_TIMEOUT_MS) - (Date.now() - startedAt);
  if (left <= 0) return { ok: false, reason: 'timeout' };
  return spawnParser(bytes, { ...options, timeoutMs: left });
}

function spawnParser(bytes: Buffer, options: ParseOptions): Promise<PdfTextResult> {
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
    const dataLimitKb = options.dataLimitKb ?? PARSE_DATA_LIMIT_KB;
    const useShell = dataLimitKb !== 0;
    if (useShell && !existsSync('/bin/sh')) {
      // Without a shell the kernel limit cannot be set: parse nothing.
      resolve({ ok: false, reason: 'start_failed', detail: 'no_shell' });
      return;
    }
    const command = useShell ? '/bin/sh' : process.execPath;
    // The only values passed are the limit, this Node binary, the fixed source, the library
    // path and three numbers. Nothing from the vendor is an argument; the PDF goes to stdin.
    const args = useShell
      ? [
          '-c',
          `ulimit -d "$0" || exit ${LIMIT_NOT_SET_EXIT}; exec "$@"`,
          String(dataLimitKb),
          process.execPath,
          ...nodeArgs,
        ]
      : nodeArgs;

    let settled = false;
    const out: Buffer[] = [];
    let outBytes = 0;
    let blindPolls = 0;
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
      if (!child?.pid) return;
      const rss = residentBytes(child.pid);
      if (rss > maxRss) {
        finish({ ok: false, reason: 'limit', detail: 'watchdog' });
        return;
      }
      // A parser whose memory cannot be seen is not left running. A few polls of grace
      // cover the moment between its exit and the close event.
      blindPolls = rss > 0 ? 0 : blindPolls + 1;
      if (blindPolls >= 5) finish({ ok: false, reason: 'start_failed', detail: 'memory_not_visible' });
    }, WATCHDOG_INTERVAL_MS);

    try {
      // No environment: the parser handles vendor bytes and needs no secret or setting.
      child = spawn(command, args, { env: {}, stdio: ['pipe', 'pipe', 'ignore'], cwd: process.cwd() });
    } catch {
      finish({ ok: false, reason: 'start_failed', detail: 'spawn' });
      return;
    }
    child.once('error', () => finish({ ok: false, reason: 'start_failed', detail: 'spawn' }));
    child.stdout?.on('data', (chunk: Buffer) => {
      outBytes += chunk.length;
      if (outBytes > maxOutputBytes) {
        finish({ ok: false, reason: 'limit', detail: 'output' });
        return;
      }
      out.push(chunk);
    });
    child.once('close', (code, signal) => {
      if (settled) return;
      const how = signal ? `signal:${signal}` : `exit:${code}`;
      const text = Buffer.concat(out).toString('utf8');
      if (!text.startsWith(`${READY_LINE}\n`)) {
        // It never loaded the PDF library: the limit could not be set, Node could not start,
        // or the library is missing. Not this file's fault.
        finish({ ok: false, reason: 'start_failed', detail: how });
        return;
      }
      if (signal || code !== 0) {
        // Died while parsing: the kernel limit, the V8 heap limit or a crash in the parser.
        finish({ ok: false, reason: 'limit', detail: how });
        return;
      }
      try {
        const message = JSON.parse(text.slice(READY_LINE.length + 1)) as {
          pages?: unknown;
          pagesTotal?: unknown;
          failed?: boolean;
        };
        if (message.failed || !Array.isArray(message.pages)) {
          finish({ ok: false, reason: 'parse_error' });
          return;
        }
        const pages = message.pages.map((p) => (typeof p === 'string' ? p : ''));
        finish({ ok: true, pages, pagesTotal: Number(message.pagesTotal) || pages.length });
      } catch {
        finish({ ok: false, reason: 'parse_error', detail: 'output_not_json' });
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
  // Admission comes before the first fetch, so reviews that are turned away hold no file bytes.
  if (activeFileReviews >= MAX_CONCURRENT_FILE_REVIEWS) {
    log('busy');
    const out: ExtractedReviewFile[] = [];
    for (const file of files) {
      const early = preReadStatus(file);
      out.push({ file, status: early || 'try_again', pages: [], pagesTotal: 0, ...(early ? {} : { busy: true }) });
    }
    return out;
  }
  activeFileReviews += 1;
  try {
    return await readAdmitted(files, deps, maxChars, now, log);
  } finally {
    activeFileReviews -= 1;
  }
}

let activeFileReviews = 0;

async function readAdmitted(
  files: EligibleReviewFile[],
  deps: ReviewFileReaderDeps,
  maxChars: number,
  now: () => number,
  log: (reason: string) => void,
): Promise<ExtractedReviewFile[]> {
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
    // The fetch used part of the review's time: measure again before parsing.
    const leftForParse = PARSE_BUDGET_MS - (now() - startedAt);
    if (leftForParse < 1000) {
      log('review_time_budget');
      skip(file, 'try_again');
      continue;
    }
    const parsed = await deps
      .extractPdfText(bytes, { timeoutMs: Math.min(PARSE_TIMEOUT_MS, leftForParse) })
      .catch((): PdfTextResult => ({ ok: false, reason: 'start_failed' }));
    if (!parsed.ok) {
      log(parsed.detail ? `${parsed.reason} (${parsed.detail})` : parsed.reason);
      // A file the parser refuses stays refused. Anything else may work on another try.
      if (parsed.reason === 'parse_error' || parsed.reason === 'limit') skip(file, 'unreadable');
      else out.push({ file, status: 'try_again', pages: [], pagesTotal: 0, ...(parsed.reason === 'busy' ? { busy: true } : {}) });
      continue;
    }
    // Counted as the review will count it, so a later file is not skipped while room is left.
    chars += fileBudgetChars(parsed.pages);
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
