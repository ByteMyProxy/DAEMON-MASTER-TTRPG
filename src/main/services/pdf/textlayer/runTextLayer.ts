// #273 P2: the parent side of the text-layer child (plan Phase 2; appendix §A, §E). One fresh child per 50-page
// chunk, run under the shared `childSemaphore` through the caller's `ImportScheduler` (budget, per-job queue cap).
// Never throws: a timeout, RSS breach, crash, protocol error, queue timeout or exhausted budget resolves to a
// `partial` result whose requested regions all carry that error and placement `page_end`.
//
// This module must not import mupdf or `extract.ts` (the backend never loads the Wasm module).
import {
  ImportScheduler,
  TEXTLAYER_STATUSES,
  isRunnerFailure,
  resolveChildEntry,
  type ChildEntry,
  type RunIsolatedOptions,
} from '../../../utils/isolatedChild.js';
import {
  MAX_CHARS_PER_CHUNK,
  MAX_LINE_CHARS,
  MAX_LINES_PER_PAGE,
  MAX_REGIONS_PER_PAGE,
  MAX_RESPONSE_BYTES_PER_CHUNK,
  TEXTLAYER_CHUNK_TIMEOUT_MS,
  TEXTLAYER_HEAP_MB,
} from '../../recovery/caps.js';
import {
  CHILD_PARTIAL_REASONS,
  HIDDEN_REASONS,
  isChildPartialReason,
  isPartialReason,
  type PartialReason,
  type RegionErrorCode,
  type TextlayerRequest,
} from '../../recovery/types.js';
import type { TextlayerRegionOut, TextlayerResult } from './extract.js';

export type { TextlayerRegionOut, TextlayerResult } from './extract.js';

/** The production caps of a text-layer request (appendix §A). */
export const TEXTLAYER_REQUEST_CAPS: TextlayerRequest['caps'] = Object.freeze({
  maxLinesPerPage: MAX_LINES_PER_PAGE,
  maxLineChars: MAX_LINE_CHARS,
  maxCharsPerChunk: MAX_CHARS_PER_CHUNK,
  maxResponseBytes: MAX_RESPONSE_BYTES_PER_CHUNK,
  maxRegionsPerPage: MAX_REGIONS_PER_PAGE,
});

/** `<dir>/textlayer.child.{ts,js}` with `--max-old-space-size=TEXTLAYER_HEAP_MB` (tsx under dev and vitest). */
export function textlayerChildEntry(): ChildEntry {
  return resolveChildEntry(import.meta.url, 'textlayer.child', [`--max-old-space-size=${TEXTLAYER_HEAP_MB}`]);
}

export interface RunTextLayerOptions {
  /** The import's scheduler (budget and queue cap are per import); a fresh one when omitted. */
  scheduler?: ImportScheduler;
  /** Overrides of the `runIsolated` options (tests: `timeoutMs`, `rssCapBytes`, `spawnImpl`, `log`). */
  isolated?: Partial<Omit<RunIsolatedOptions, 'stem' | 'allowedStatuses'>>;
  /** Tests only. */
  entry?: ChildEntry;
}

const FAILURE_ERRORS: ReadonlySet<string> = new Set<RegionErrorCode>(['timeout', 'rss', 'crash', 'protocol', 'queue_timeout', 'budget']);

/** Every requested region `error: reason`, placement `page_end`; no pages, no lines. A non-member reason is `protocol`. */
export function failedResult(request: TextlayerRequest, reasonIn: PartialReason): TextlayerResult {
  const reason: PartialReason = isPartialReason(reasonIn) ? reasonIn : 'protocol';
  const error = (FAILURE_ERRORS.has(reason) ? reason : 'crash') as RegionErrorCode;
  const regions: TextlayerRegionOut[] = [];
  for (const p of request.pages) for (const r of p.regions) regions.push({ id: r.id, lines: [], hidden_counts: {}, error, placement: 'page_end' });
  return { status: 'partial', reasons: [reason], pages: [], regions };
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const HIDDEN_WORDS: ReadonlySet<string> = new Set(HIDDEN_REASONS);

/**
 * The receiver's re-check (appendix §A): the reply has the protocol shape, only requested region ids (once each),
 * integer coordinates, hidden codes in range, and the request's per-page line and per-line char caps.
 */
export function isValidReply(reply: unknown, request: TextlayerRequest): reply is TextlayerResult {
  if (!reply || typeof reply !== 'object') return false;
  const r = reply as Partial<TextlayerResult>;
  if (r.status !== 'ok' && r.status !== 'partial') return false;
  // #437: a child may report only its own cap reasons, each at most once in practice (bounded count)
  if (!Array.isArray(r.reasons) || r.reasons.length > CHILD_PARTIAL_REASONS.length || !r.reasons.every(isChildPartialReason)) return false;
  if (!Array.isArray(r.pages) || !r.pages.every((p) => Array.isArray(p) && p.length === 3 && p.every(isInt))) return false;
  if (!Array.isArray(r.regions)) return false;
  const pageOf = new Map<string, number>();
  for (const p of request.pages) for (const reg of p.regions) pageOf.set(reg.id, p.page);
  const seen = new Set<string>();
  const linesPerPage = new Map<number, Set<number>>();
  const { maxLineChars, maxLinesPerPage } = request.caps;
  for (const reg of r.regions) {
    if (!reg || typeof reg !== 'object' || typeof reg.id !== 'string' || !pageOf.has(reg.id) || seen.has(reg.id)) return false;
    seen.add(reg.id);
    if (!Array.isArray(reg.lines) || !reg.hidden_counts || typeof reg.hidden_counts !== 'object') return false;
    for (const [k, n] of Object.entries(reg.hidden_counts)) if (!HIDDEN_WORDS.has(k) || !isInt(n) || n < 0) return false;
    const page = pageOf.get(reg.id)!;
    let seqs = linesPerPage.get(page);
    if (!seqs) linesPerPage.set(page, (seqs = new Set()));
    for (const l of reg.lines) {
      if (!l || !isInt(l.seq) || !isInt(l.dir) || !isInt(l.hidden) || l.hidden < 0 || l.hidden > HIDDEN_REASONS.length) return false;
      if (!Array.isArray(l.bbox) || l.bbox.length !== 4 || !l.bbox.every(isInt)) return false;
      if (typeof l.text !== 'string' || l.text.length > maxLineChars) return false;
      if (l.chars !== null) {
        if (!Array.isArray(l.chars) || l.chars.length > maxLineChars) return false;
        for (const c of l.chars) {
          if (!c || typeof c.c !== 'string' || !isInt(c.x0) || !isInt(c.x1) || !isInt(c.baseline) || !isInt(c.size) || !isInt(c.flags)) return false;
        }
      }
      seqs.add(l.seq);
    }
    if (seqs.size > maxLinesPerPage) return false;
  }
  return true;
}

/**
 * Runs one text-layer chunk in a fresh child under the shared semaphore. Resolves the child's reply (`ok` or
 * `partial`) or a `failedResult`; the scheduler records every partial reason.
 */
export async function runTextLayer(request: TextlayerRequest, opts: RunTextLayerOptions = {}): Promise<TextlayerResult> {
  const scheduler = opts.scheduler ?? new ImportScheduler();
  // WASM child (mupdf): never wrapped in `prlimit --as` (#437, see `COMPOSE_AS_CAP_BYTES` in caps.ts)
  let valid: boolean | null = null;
  const scheduled = await scheduler.runChild<TextlayerResult>(opts.entry ?? textlayerChildEntry(), request, {
    timeoutMs: TEXTLAYER_CHUNK_TIMEOUT_MS,
    ...opts.isolated,
    stem: 'textlayer',
    allowedStatuses: TEXTLAYER_STATUSES,
  }, (v) => (valid = isValidReply(v, request)));
  if (scheduled.status === 'skipped') return failedResult(request, scheduled.reason);
  const reply = scheduled.value;
  // #437: only a failure the runner settled itself is a runner failure; any `{ reason }` a child sends is validated
  if (isRunnerFailure(reply)) return failedResult(request, reply.reason);
  if (!(valid ?? isValidReply(reply, request))) {
    scheduler.reasons.add('protocol');
    return failedResult(request, 'protocol');
  }
  return reply;
}
