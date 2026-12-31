// #423 (plan .omc/02_plans/resolved/issue-423.md Phase 1): the page-text child. One request reads the plain text of
// every page of one PDF with mupdf; the fallback converter (`MupdfTextConverter`) and `PDFExtractor.extractText` use
// it in place of pdf-parse. The child re-checks the path (absolute, normalised, no NUL, `.pdf`, a regular file opened
// by fd, `%PDF-` header), refuses encrypted PDFs, enforces the page and byte caps and normalises control characters
// and Unicode line separators before it replies.
//
// The parent side (`runPageTextChild`) lives here too; mupdf is loaded lazily inside the handler (type-only at the
// top), so the backend process never loads mupdf. Status enum `['ok', 'rejected', 'over_cap']`, never `'partial'`:
// the runner's own failure is `{ status: 'partial', reason }` and must never pass as a result.
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import {
  PAGETEXT_HEAP_MB,
  PAGETEXT_MAX_FAILED_PAGES,
  PAGETEXT_MAX_TEXT_BYTES,
  PAGETEXT_RSS_CAP_BYTES,
  PAGETEXT_TIMEOUT_MS,
  TEXTLAYER_QUEUE_WAIT_PER_JOB_MS,
} from '../recovery/caps.js';
import {
  childMain,
  childSemaphore,
  resolveChildEntry,
  runIsolated,
  type ChildEntry,
  type RunIsolatedOptions,
} from '../../utils/isolatedChild.js';

type MupdfModule = typeof import('mupdf');

/** The statuses the parent accepts from the page-text child. */
export const PAGETEXT_STATUSES: readonly string[] = ['ok', 'rejected', 'over_cap'];

export interface PageTextRequest {
  /** Absolute, normalised path of the PDF (an upload temp file or a kept `<sha>.pdf`). */
  pdfPath: string;
  /** More pages than this is `over_cap` (reason `pages`), decided before any text is read. */
  maxPages: number;
  /** UTF-8 bytes of cleaned page text; more is `over_cap` (reason `text`). At most `PAGETEXT_MAX_TEXT_BYTES`. */
  maxTextBytes: number;
}

export interface PageText {
  page: number;
  text: string;
  /** The page could not be read (its text is ''). */
  failed?: true;
}

export type PageTextResponse =
  | { status: 'ok'; pages: PageText[] }
  | { status: 'over_cap'; reason: 'pages' | 'text' }
  | { status: 'rejected' };

export type PageTextFailure = { status: 'failed'; reason: string };

const REJECTED: PageTextResponse = { status: 'rejected' };

const isPositiveInt = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

function absoluteNormalised(p: unknown): p is string {
  return typeof p === 'string' && p.length > 0 && !p.includes('\0') && path.isAbsolute(p) && path.resolve(p) === p; // nosemgrep: path-join-resolve-traversal -- validation only: rejects any non-absolute or non-normalised path
}

function requestOk(request: unknown): request is PageTextRequest {
  if (!request || typeof request !== 'object') return false;
  const r = request as Partial<PageTextRequest>;
  return absoluteNormalised(r.pdfPath) && r.pdfPath.endsWith('.pdf')
    && isPositiveInt(r.maxPages)
    && isPositiveInt(r.maxTextBytes) && r.maxTextBytes <= PAGETEXT_MAX_TEXT_BYTES;
}

/**
 * Line-break and control normalisation (security L1): `\r\n` and lone `\r`, `\v`, `\f`, U+0085, U+2028, U+2029 become
 * `\n`, so every reader that splits on `\n` sees the same lines the neutraliser checked; every other C0/C1 control
 * (and DEL) except `\n` and `\t` becomes a space. Idempotent.
 */
export function cleanPageText(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/\r\n/g, '\n').replace(/[\r\v\f\u0085\u2028\u2029]/g, '\n').replace(/[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/g, ' ');
}

/** The failed-page allowance for a book of `count` pages: `min(PAGETEXT_MAX_FAILED_PAGES, ceil(10% of count))`. */
export function maxFailedPages(count: number): number {
  return Math.min(PAGETEXT_MAX_FAILED_PAGES, Math.ceil(count / 10));
}

/**
 * Reads pages `0..count-1` through `read` (which may throw), cleans each text and sums its UTF-8 bytes. A page that
 * throws gets `''`; more failed pages than `maxFailedPages(count)` is `rejected`; a byte total over `maxTextBytes` is
 * `over_cap` (reason `text`). Never throws.
 */
export function collectPages(count: number, read: (index: number) => string, maxTextBytes: number): PageTextResponse {
  const pages: PageText[] = [];
  const allowed = maxFailedPages(count);
  let failed = 0;
  let bytes = 0;
  for (let i = 0; i < count; i++) {
    let text = '';
    let unread = false;
    try {
      text = cleanPageText(read(i));
    } catch {
      failed++;
      unread = true;
      if (failed > allowed) return REJECTED;
    }
    bytes += Buffer.byteLength(text, 'utf8');
    if (bytes > maxTextBytes) return { status: 'over_cap', reason: 'text' };
    pages.push({ page: i + 1, text, ...(unread ? { failed: true as const } : {}) });
  }
  return { status: 'ok', pages };
}

/** One page's plain text; the page and its structured text are destroyed in `finally` (mupdf Wasm memory). */
function readPageText(doc: InstanceType<MupdfModule['Document']>, index: number): string {
  const page = doc.loadPage(index);
  try {
    const stext = page.toStructuredText('preserve-whitespace');
    try {
      return stext.asText();
    } finally {
      stext.destroy();
    }
  } finally {
    page.destroy();
  }
}

/** The child's request handler (exported for in-process tests). Never throws. */
export async function handlePageTextRequest(request: unknown): Promise<PageTextResponse> {
  let fd: number | null = null;
  const closeFd = (): void => {
    if (fd === null) return;
    try {
      fs.closeSync(fd);
    } catch {
      /* already closed */
    }
    fd = null;
  };
  try {
    if (!requestOk(request)) return REJECTED;
    const mupdf: MupdfModule = await import('mupdf');
    let doc: InstanceType<MupdfModule['Document']>;
    try {
      const openFd = fs.openSync(request.pdfPath, 'r');
      fd = openFd;
      const st = fs.fstatSync(openFd);
      if (!st.isFile()) return REJECTED;
      const head = Buffer.alloc(5);
      if (fs.readSync(openFd, head, 0, 5, 0) !== 5 || head.toString('latin1') !== '%PDF-') return REJECTED;
      const size = st.size;
      // Lazy open: mupdf reads the byte ranges it needs through the fd; the whole PDF is never held in memory.
      const stream = new mupdf.Stream({
        fileSize: () => size,
        read: (memory, offset, length, position) => fs.readSync(openFd, memory, offset, length, position),
        close: closeFd,
      });
      doc = mupdf.Document.openDocument(stream, 'application/pdf');
    } catch {
      return REJECTED;
    }
    try {
      if (doc.needsPassword()) return REJECTED;
      const count = doc.countPages();
      if (count < 1) return REJECTED;
      if (count > request.maxPages) return { status: 'over_cap', reason: 'pages' };
      return collectPages(count, (i) => readPageText(doc, i), request.maxTextBytes);
    } finally {
      doc.destroy();
    }
  } catch {
    return REJECTED;
  } finally {
    closeFd();
  }
}

/**
 * The parent's check of a child reply (security L1): a known status; `over_cap` with reason `pages` or `text`; `ok`
 * pages an array of `{ page, text }` with at most `maxPages` entries, contiguous from 1 (`page === index + 1`), and
 * at most `maxTextBytes` UTF-8 bytes in total.
 */
export function isValidPageTextReply(reply: unknown, request: PageTextRequest): reply is PageTextResponse {
  if (!reply || typeof reply !== 'object') return false;
  const r = reply as { status?: unknown; reason?: unknown; pages?: unknown };
  if (r.status === 'rejected') return true;
  if (r.status === 'over_cap') return r.reason === 'pages' || r.reason === 'text';
  if (r.status !== 'ok' || !Array.isArray(r.pages) || r.pages.length > request.maxPages) return false;
  let bytes = 0;
  for (let i = 0; i < r.pages.length; i++) {
    const p = r.pages[i] as Partial<PageText> | null;
    if (!p || typeof p !== 'object' || p.page !== i + 1 || typeof p.text !== 'string') return false;
    bytes += Buffer.byteLength(p.text, 'utf8');
    if (bytes > request.maxTextBytes) return false;
  }
  return true;
}

export interface RunPageTextOptions {
  /** Tests only. */
  entry?: ChildEntry;
  /** Overrides of the `runIsolated` options (tests: `log`, `spawnImpl`). */
  isolated?: Partial<Pick<RunIsolatedOptions, 'log' | 'spawnImpl'>>;
}

/** `<dir>/pagetext.child.{ts,js}` with `--max-old-space-size=PAGETEXT_HEAP_MB` (tsx under dev and vitest). */
export function pagetextChildEntry(): ChildEntry {
  return resolveChildEntry(import.meta.url, 'pagetext.child', [`--max-old-space-size=${PAGETEXT_HEAP_MB}`]);
}

/**
 * Parent side: reads one PDF's page text in a fresh child under a `childSemaphore` permit (wait capped at
 * `TEXTLAYER_QUEUE_WAIT_PER_JOB_MS`). Never throws: a queue timeout, a runner failure (`timeout`, `rss`, `crash`,
 * `protocol`) or a reply failing `isValidPageTextReply` resolves `{ status: 'failed', reason }`.
 */
export async function runPageTextChild(
  request: PageTextRequest,
  opts: RunPageTextOptions = {},
): Promise<PageTextResponse | PageTextFailure> {
  const entry = opts.entry ?? pagetextChildEntry();
  // WASM child (mupdf): never wrapped in `prlimit --as` (#437, see `COMPOSE_AS_CAP_BYTES` in recovery/caps.ts)
  const slot = await childSemaphore.run(
    () => runIsolated<PageTextResponse>(entry, request, {
      ...opts.isolated,
      stem: 'pagetext.child',
      allowedStatuses: PAGETEXT_STATUSES,
      timeoutMs: PAGETEXT_TIMEOUT_MS,
      rssCapBytes: PAGETEXT_RSS_CAP_BYTES,
    }),
    { waitMs: TEXTLAYER_QUEUE_WAIT_PER_JOB_MS },
  );
  if (slot.status === 'timeout') return { status: 'failed', reason: 'queue_timeout' };
  const reply = slot.value;
  if (reply.status === 'partial') return { status: 'failed', reason: reply.reason };
  if (!isValidPageTextReply(reply, request)) return { status: 'failed', reason: 'protocol' };
  return reply;
}

// Entry point: only when this file is the process's main module.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  childMain<unknown, PageTextResponse>((request) => handlePageTextRequest(request));
}
