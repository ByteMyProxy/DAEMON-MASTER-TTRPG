// #273 Phase 6: retrieval self-test of one global sourcebook row (plan .omc/02_plans/resolved/issue-273.md Phase 6;
// appendix §B.2 A7, §D.3 step 4, §H.4, §J.4 part 3).
//
// Hard checks: the row's vectors counted by document_id equal its text_chunks count (R3), every emitted recovered
// block has a chunk_regions row (R8), `## Page N` sections align with the chunks' pdf_page range, the book is among
// the global sources search() queries, and zero boilerplate-suppressed content words. Soft check: up to 12 probes,
// BM25 must find all of them and hybrid top-8 at least 90%. One `document_retrieval_checks` row per run, at most
// `MAX_SELF_TEST_ATTEMPTS` per (document, RECOVERY_VERSION).
//
// Never called inside `indexingSlot` (H2): its transient retry calls `rebuildDocument`, which acquires the slot itself.
// Security run-3: the local, memory-heavy part (whole-book md, chunk rows, page alignment, probe choice) runs inside
// indexingSlot (the slot holder budgeted in caps assertion 9b); the network part (vector count, reachability, probe
// searches) runs after the slot is released, so a slow Chroma/TEI never holds the process-wide slot.
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { RECOVERY_VERSION } from '../recovery/version.js';
import { BLOCK_OPEN_RE, NONCE_RE, PAGE_MARKER_RE } from '../recovery/types.js';
import { MAX_INDEX_MD_BYTES, SIDECAR_MAX_READ } from '../recovery/caps.js';
import { indexingSlot, type FifoSlot } from '../../utils/isolatedChild.js';
import type { CollectionTarget, VectorizationService } from './VectorizationService.js';
import type { RAGSearchService } from './RAGSearchService.js';

export type SelfTestResult = 'passed' | 'degraded' | 'failed';

/** Fixed reason words stored in `document_retrieval_checks.reason`. */
export type SelfTestReason =
  | 'chroma_count_mismatch'
  | 'not_reachable'
  | 'block_missing'
  | 'page_misaligned'
  | 'suppressed_words'
  | 'probes_low'
  | 'page_box_mismatch'
  | 'not_found';

export type SelfTestOutcome =
  | { result: SelfTestResult; reason: SelfTestReason | null; attempt: number; rebuilt: boolean }
  /** `MAX_SELF_TEST_ATTEMPTS` checks already recorded for this version: nothing run, nothing recorded. */
  | { result: 'capped'; reason: null; attempt: null; rebuilt: false }
  /** `indexingSlot` not granted within its wait: nothing run, nothing recorded (a later run tests the row). */
  | { result: 'busy'; reason: null; attempt: null; rebuilt: boolean };

export const MAX_SELF_TEST_ATTEMPTS = 3;
export const SELF_TEST_MAX_PROBES = 12;
export const SELF_TEST_TOP_K = 8;
/** Hybrid top-8 must find at least this share of the probes (BM25 must find all). */
export const SELF_TEST_HYBRID_MIN_RATIO = 0.9;
/** `## Page` sections with fewer words are not scored. */
export const PAGE_SECTION_MIN_WORDS = 40;
export const PAGE_COVERAGE_MIN = 0.5;
const SHINGLE_WORDS = 3;
const PROBE_WORDS = 8;

/** Only these failures can heal by a rebuild; every other failure is deterministic and only recorded. */
const TRANSIENT_REASONS: ReadonlySet<SelfTestReason> = new Set(['chroma_count_mismatch', 'not_reachable']);

export interface SelfTestDeps {
  db: { getDatabase(): Database.Database };
  /** `<data>/sourcebook-md`: `md_cache_path` is relative to it and the sidecar is `<name>.regions.json` in it. */
  cacheDir: string;
  /** `countByDocumentId`: vectors of `docId` in its collection, counted by `document_id` metadata (R3). */
  vectors: Pick<VectorizationService, 'countByDocumentId'>;
  /**
   * `globalSourceNames()`: the global sources `search()` queries (ready rows, ORDER BY source_name, cap 32);
   * `selfTestRetrieve(docId, query, k)`: doc-scoped hybrid (vector + BM25, RRF), no HyDE, no decomposition.
   */
  search: Pick<RAGSearchService, 'globalSourceNames' | 'selfTestRetrieve'>;
  /**
   * Doc-scoped BM25 only, chunk ids best first. Optional: without it the BM25 100% probe rule is not checked and
   * only the hybrid rule applies.
   */
  bm25?(docId: string, query: string, k: number): Promise<string[]>;
  /** `rebuildDocument` from `md_cache_path` (H.3; resets this row's checks). Any value but `'ok'` means no rebuild. */
  rebuild(docId: string): Promise<string>;
  /** Defaults to the process-wide `indexingSlot`; injectable for tests. */
  slot?: Pick<FifoSlot, 'heldByCurrentContext' | 'run'>;
}

export interface SelfTestOptions {
  /** `false` on the swap path (D.3 step 4): a transient failure is recorded, never rebuilt. Default true. */
  retry?: boolean;
  /** The derived md to check; default `<cacheDir>/<md_cache_path>`. The swap passes `<name>.md.tmp`. */
  mdPath?: string;
  /** The sidecar; default `<cacheDir>/<name>.regions.json`. The swap passes `<name>.regions.json.tmp`. */
  sidecarPath?: string;
}

interface DocRow {
  id: string;
  source_name: string | null;
  scope: string;
  md_cache_path: string | null;
}

interface SidecarView {
  nonce: string | null;
  pageBoxMismatchPages: number;
  suppressedContentWords: number;
}

interface Failure {
  reason: SelfTestReason;
}

/** Lowercase words (letters and digits); the shingle and probe unit. */
function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function shingles(ws: string[]): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + SHINGLE_WORDS <= ws.length; i++) out.add(ws.slice(i, i + SHINGLE_WORDS).join(' '));
  return out;
}

function confined(dir: string, p: string): string | null {
  const root = path.resolve(dir); // nosemgrep: path-join-resolve-traversal -- this IS the confinement check: resolved, then startsWith(root + sep)
  const abs = path.resolve(root, p); // nosemgrep: path-join-resolve-traversal -- this IS the confinement check: resolved, then startsWith(root + sep)
  return abs.startsWith(root + path.sep) ? abs : null;
}

function readCapped(p: string, maxBytes: number): string | null {
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > maxBytes) return null;
    return fs.readFileSync(p, 'utf-8');
  } catch {
    return null;
  }
}

function nonNegInt(v: unknown): number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : 0;
}

/** No sidecar (a `.md` upload, a legacy book) -> no nonce, no blocks, no page markers trusted (C.2, N15). */
function readSidecar(p: string): SidecarView {
  const raw = readCapped(p, SIDECAR_MAX_READ);
  if (raw === null) return { nonce: null, pageBoxMismatchPages: 0, suppressedContentWords: 0 };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { nonce: null, pageBoxMismatchPages: 0, suppressedContentWords: 0 };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { nonce: null, pageBoxMismatchPages: 0, suppressedContentWords: 0 };
  }
  const s = parsed as Record<string, unknown>;
  return {
    nonce: typeof s.nonce === 'string' && NONCE_RE.test(s.nonce) ? s.nonce : null,
    pageBoxMismatchPages: nonNegInt(s.page_box_mismatch_pages),
    suppressedContentWords: nonNegInt(s.suppressed_content_words),
  };
}

/** `## Page N` sections of the derived md: page -> section text (markers excluded). */
function pageSections(md: string): Map<number, string> {
  const out = new Map<number, string>();
  let page: number | null = null;
  let buf: string[] = [];
  const flush = () => {
    if (page !== null) out.set(page, (out.get(page) ?? '') + buf.join('\n'));
  };
  for (const line of md.split('\n')) {
    const m = PAGE_MARKER_RE.exec(line.replace(/\r$/, ''));
    if (m) {
      flush();
      page = Number(m[1]);
      buf = [];
    } else if (page !== null) {
      buf.push(line);
    }
  }
  flush();
  return out;
}

/**
 * Page alignment: for every section of at least `PAGE_SECTION_MIN_WORDS` words, the share of its word shingles found
 * in the chunks labelled page N must be >= `PAGE_COVERAGE_MIN`, and no neighbour page (N-1, N+1) may cover it more.
 * Chunks spanning several pages count for each page they span.
 */
export function pagesAligned(md: string, chunks: Array<{ content: string; start: number; end: number }>): boolean {
  const byPage = new Map<number, string[]>();
  for (const c of chunks) {
    for (let p = c.start; p <= c.end; p++) {
      const list = byPage.get(p);
      if (list) list.push(c.content);
      else byPage.set(p, [c.content]);
    }
  }
  const refCache = new Map<number, Set<string>>();
  const ref = (p: number): Set<string> => {
    let s = refCache.get(p);
    if (!s) {
      s = shingles(words((byPage.get(p) ?? []).join('\n')));
      refCache.set(p, s);
    }
    return s;
  };
  const coverage = (sec: Set<string>, p: number): number => {
    const r = ref(p);
    let hit = 0;
    for (const sh of sec) if (r.has(sh)) hit++;
    return hit / sec.size;
  };
  for (const [page, text] of pageSections(md)) {
    // Security run-2: a section is compared with pages N-1..N+1 only, so the cache keeps those three (a whole-book
    // cache of shingle sets measured about 600 MiB for a cap-sized book). Out-of-order sections just recompute.
    for (const p of refCache.keys()) if (p < page - 1 || p > page + 1) refCache.delete(p);
    const ws = words(text);
    if (ws.length < PAGE_SECTION_MIN_WORDS) continue;
    const sec = shingles(ws);
    const own = coverage(sec, page);
    if (own < PAGE_COVERAGE_MIN) return false;
    if (coverage(sec, page - 1) > own || coverage(sec, page + 1) > own) return false;
  }
  return true;
}

/** A probe window needs this many words of 3+ characters with a letter (not a bare number or cell marker). */
const PROBE_MIN_CONTENT_WORDS = 6;
const isContentWord = (w: string): boolean => w.length >= 3 && /\p{L}/u.test(w);

/**
 * Candidate chunks examined for probes (8 per probe). Bounds the self-test's memory by this count, not by the book
 * (security run-2: a whole-book window map peaked at 384-512 MiB for a cap-sized book of short tokens).
 */
export const SELF_TEST_PROBE_CANDIDATES = 8 * SELF_TEST_MAX_PROBES;

/**
 * The text of every `PROBE_WORDS`-word window of `ws` with at least `PROBE_MIN_CONTENT_WORDS` content words, nearest
 * the middle first (starts tried as middle, -1, +1, -2, ...). A mostly numeric table row is not distinctive enough
 * for BM25 to rank its own chunk first.
 */
function probeWindows(ws: string[]): string[] {
  if (ws.length < PROBE_WORDS) return [];
  const last = ws.length - PROBE_WORDS;
  const mid = Math.floor(last / 2);
  const out: string[] = [];
  for (let d = 0; d <= last; d++) {
    for (const from of d === 0 ? [mid] : [mid - d, mid + d]) {
      if (from < 0 || from > last) continue;
      const win = ws.slice(from, from + PROBE_WORDS);
      if (win.filter(isContentWord).length >= PROBE_MIN_CONTENT_WORDS) out.push(win.join(' '));
    }
  }
  return out;
}

/**
 * Up to `SELF_TEST_MAX_PROBES` probes: `SELF_TEST_PROBE_CANDIDATES` probe-able chunks spread evenly over the book, each
 * probed with its window nearest the middle that occurs in no other chunk (a line repeated across the book, such as a
 * stat-block skill line, is not distinctive), then spread evenly over the candidates that have one. Memory is bounded
 * by the candidates' windows; the book is scanned one chunk at a time.
 */
export function pickProbes(
  chunks: Array<{ id: string; content: string; content_type?: string | null }>,
): Array<{ chunkId: string; query: string }> {
  // `index` chunks (TOC, glossary, separators) are excluded from BM25 by design (RAGSearchService bm25Search), so a
  // probe on one could never be found by the BM25 rule: they are never probed.
  const searchable = chunks.filter((c) => c.content_type !== 'index');
  const probeable: number[] = [];
  searchable.forEach((c, i) => { if (probeWindows(words(c.content)).length > 0) probeable.push(i); });
  const m = Math.min(SELF_TEST_PROBE_CANDIDATES, probeable.length);
  const picked: Array<{ index: number; windows: string[] }> = [];
  for (let k = 0; k < m; k++) {
    const index = probeable[Math.floor((k * probeable.length) / m)];
    picked.push({ index, windows: probeWindows(words(searchable[index].content)) });
  }
  // Candidate window text -> index of the only chunk holding it, or -1 once a second chunk holds it.
  const owner = new Map<string, number>();
  for (const p of picked) for (const w of p.windows) owner.set(w, p.index);
  searchable.forEach((c, i) => {
    const ws = words(c.content);
    for (let s = 0; s + PROBE_WORDS <= ws.length; s++) {
      const text = ws.slice(s, s + PROBE_WORDS).join(' ');
      const o = owner.get(text);
      if (o !== undefined && o !== i) owner.set(text, -1);
    }
  });
  const eligible: Array<{ chunkId: string; query: string }> = [];
  for (const p of picked) {
    const query = p.windows.find((w) => owner.get(w) === p.index);
    if (query !== undefined) eligible.push({ chunkId: searchable[p.index].id, query });
  }
  const n = Math.min(SELF_TEST_MAX_PROBES, eligible.length);
  const out: Array<{ chunkId: string; query: string }> = [];
  for (let i = 0; i < n; i++) out.push(eligible[Math.floor((i * eligible.length) / n)]);
  return out;
}

function recordCheck(db: Database.Database, id: string, result: SelfTestResult, reason: SelfTestReason | null): number {
  return db.transaction(() => {
    const row = db.prepare(
      'SELECT COALESCE(MAX(attempt), 0) AS n FROM document_retrieval_checks WHERE document_id = ? AND recovery_version = ?',
    ).get(id, RECOVERY_VERSION) as { n: number };
    const attempt = row.n + 1;
    db.prepare(
      `INSERT INTO document_retrieval_checks (document_id, recovery_version, attempt, result, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, RECOVERY_VERSION, attempt, result, reason, new Date().toISOString());
    return attempt;
  })();
}

function attemptsSoFar(db: Database.Database, id: string): number {
  const row = db.prepare(
    'SELECT COUNT(*) AS n FROM document_retrieval_checks WHERE document_id = ? AND recovery_version = ?',
  ).get(id, RECOVERY_VERSION) as { n: number };
  return row.n;
}

interface LocalCheck {
  failures: Failure[];
  chunkCount: number;
  probes: Array<{ chunkId: string; query: string }>;
  pageBoxMismatchPages: number;
}

/** The synchronous, memory-heavy part of the self-test (run inside indexingSlot); nothing of the book survives it. */
function evaluateLocal(deps: SelfTestDeps, doc: DocRow, opts: SelfTestOptions): LocalCheck {
  const db = deps.db.getDatabase();
  const name = doc.source_name as string;
  const mdPath = opts.mdPath ?? (doc.md_cache_path ? confined(deps.cacheDir, doc.md_cache_path) : null);
  const sidecarPath = opts.sidecarPath ?? confined(deps.cacheDir, `${path.basename(name)}.regions.json`);
  const sc = sidecarPath ? readSidecar(sidecarPath) : { nonce: null, pageBoxMismatchPages: 0, suppressedContentWords: 0 };
  const md = mdPath ? readCapped(mdPath, MAX_INDEX_MD_BYTES) : null;

  const chunks = db.prepare(
    `SELECT id, content, content_type, pdf_page_start AS start, pdf_page_end AS "end"
     FROM text_chunks WHERE document_id = ? ORDER BY chunk_index`,
  ).all(doc.id) as Array<{ id: string; content: string; content_type: string | null; start: number | null; end: number | null }>;

  const failures: Failure[] = [];

  // Deterministic hard checks first, so a transient failure is only retried when nothing else failed.
  if (sc.nonce !== null && md !== null) {
    const linked = db.prepare('SELECT 1 FROM chunk_regions WHERE document_id = ? AND region_id = ? LIMIT 1');
    for (const line of md.split('\n')) {
      const m = BLOCK_OPEN_RE.exec(line.replace(/\r$/, ''));
      if (m && m[1] === sc.nonce && !linked.get(doc.id, m[2])) {
        failures.push({ reason: 'block_missing' });
        break;
      }
    }
    const paged = chunks.filter(
      (c): c is { id: string; content: string; content_type: string | null; start: number; end: number } =>
        Number.isInteger(c.start) && Number.isInteger(c.end) && (c.start as number) >= 1 && (c.end as number) >= (c.start as number),
    );
    if (paged.length > 0 && !pagesAligned(md, paged)) failures.push({ reason: 'page_misaligned' });
  }
  if (sc.suppressedContentWords > 0) failures.push({ reason: 'suppressed_words' });
  return { failures, chunkCount: chunks.length, probes: pickProbes(chunks), pageBoxMismatchPages: sc.pageBoxMismatchPages };
}

/** The network part (run after indexingSlot is released): vector count, reachability, probe searches. */
async function evaluateRemote(
  deps: SelfTestDeps, doc: DocRow, local: LocalCheck,
): Promise<{ result: SelfTestResult; reason: SelfTestReason | null; failures: Failure[] }> {
  const name = doc.source_name as string;
  const { failures, probes } = local;
  const target: CollectionTarget = { scope: 'global', sourceName: name };
  const vectors = await deps.vectors.countByDocumentId(target, doc.id);
  if (vectors !== local.chunkCount) failures.push({ reason: 'chroma_count_mismatch' });
  if (!deps.search.globalSourceNames().includes(name)) failures.push({ reason: 'not_reachable' });

  if (failures.length > 0) return { result: 'failed', reason: failures[0].reason, failures };

  let bm25Hits = 0;
  let hybridHits = 0;
  for (const p of probes) {
    if (deps.bm25) {
      if ((await deps.bm25(doc.id, p.query, SELF_TEST_TOP_K)).slice(0, SELF_TEST_TOP_K).includes(p.chunkId)) bm25Hits++;
    } else {
      bm25Hits++;
    }
    const hybrid = await deps.search.selfTestRetrieve(doc.id, p.query, SELF_TEST_TOP_K);
    if (hybrid.slice(0, SELF_TEST_TOP_K).some((r) => r.chunk_id === p.chunkId)) hybridHits++;
  }
  if (bm25Hits < probes.length || hybridHits < Math.ceil(probes.length * SELF_TEST_HYBRID_MIN_RATIO)) {
    return { result: 'degraded', reason: 'probes_low', failures };
  }
  if (local.pageBoxMismatchPages > 0) return { result: 'degraded', reason: 'page_box_mismatch', failures };
  return { result: 'passed', reason: null, failures };
}

/**
 * Runs the self-test for one global row and records one `document_retrieval_checks` row. With `retry` (default), a
 * failure whose every reason is transient triggers exactly one `rebuild` (which resets the checks), then one more run;
 * the swap passes `retry: false`.
 */
export async function runSelfTest(deps: SelfTestDeps, id: string, opts: SelfTestOptions = {}): Promise<SelfTestOutcome> {
  if ((deps.slot ?? indexingSlot).heldByCurrentContext) throw new Error('runSelfTest: inside indexingSlot');
  const db = deps.db.getDatabase();
  const run = async (rebuilt: boolean): Promise<SelfTestOutcome> => {
    if (attemptsSoFar(db, id) >= MAX_SELF_TEST_ATTEMPTS) return { result: 'capped', reason: null, attempt: null, rebuilt: false };
    const doc = db.prepare('SELECT id, source_name, scope, md_cache_path FROM documents WHERE id = ?').get(id) as DocRow | undefined;
    if (!doc || doc.scope !== 'global' || !doc.source_name) {
      return { result: 'failed', reason: 'not_found', attempt: 0, rebuilt };
    }
    // Security run-3: the local part runs inside indexingSlot (default wait INDEXING_SLOT_WAIT_MS); no slot in time
    // records nothing. The network part and the retry rebuild run after the slot is released.
    let local: LocalCheck;
    try {
      const slotted = await (deps.slot ?? indexingSlot).run(() => evaluateLocal(deps, doc, opts));
      if (slotted.status !== 'ok') return { result: 'busy', reason: null, attempt: null, rebuilt };
      local = slotted.value;
    } catch {
      local = { failures: [{ reason: 'not_reachable' }], chunkCount: -1, probes: [], pageBoxMismatchPages: 0 };
    }
    let evaluated: Awaited<ReturnType<typeof evaluateRemote>>;
    try {
      evaluated = local.chunkCount < 0
        ? { result: 'failed', reason: 'not_reachable', failures: local.failures }
        : await evaluateRemote(deps, doc, local);
    } catch {
      // A Chroma or search failure is a reachability failure (transient), never exception text in the DB.
      evaluated = { result: 'failed', reason: 'not_reachable', failures: [{ reason: 'not_reachable' }] };
    }
    const attempt = recordCheck(db, id, evaluated.result, evaluated.reason);
    const transientOnly = evaluated.result === 'failed' && evaluated.failures.every((f) => TRANSIENT_REASONS.has(f.reason));
    if (!rebuilt && transientOnly && opts.retry !== false && attempt < MAX_SELF_TEST_ATTEMPTS) {
      let rebuildResult: string;
      try {
        rebuildResult = await deps.rebuild(id);
      } catch {
        rebuildResult = 'error';
      }
      if (rebuildResult === 'ok') return run(true);
      console.log('[self-test] rebuild skipped'); // nosemgrep: console-log-express
    }
    return { result: evaluated.result, reason: evaluated.reason, attempt, rebuilt };
  };
  return run(false);
}
