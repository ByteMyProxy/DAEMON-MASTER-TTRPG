// #335 (plan .omc/02_plans/resolved/issue-335.md Phases 3 and 5, C2, C6, D1, D2, D6, D7, E2, E6): the OCR pass for
// one PDF and its scheduler. The pass selects the regions OCR may read (`selectOcrTargets`), maps the ones past
// `OCR_MAX_RENDERS_PER_BOOK` `capped`, cuts the rest into batches (count and pixels), and sends each batch through the
// injected `runChild` with a grant from the per-pass `OcrRunBudget` (`maxEngineRuns`; a grant of 0 is never sent).
// Every reply is validated before any write. A crashing, timing-out or protocol-failing batch is bisected (each half
// reserves again) until single regions, which are charged one attempt; `OCR_MAX_ATTEMPTS` makes a region `failed`.
// The pass stops at the child budget `ceil(N / OCR_BATCH) + OCR_PASS_EXTRA_CHILDREN`, at `deadlineAt`, when `live()`
// turns false or (Phase O) when an import pass waits: unsent regions stay unmapped and uncharged.
//
// The pass never touches `childSemaphore` itself and never writes `acc.reasons`, a sidecar or `partial_reasons`: OCR
// failures live only in `region_ocr_regions`. Import and Phase D pass a separate `ImportScheduler` (budget
// `OCR_IMPORT_BUDGET_MS`) on the same semaphore; Phase O passes `childSemaphore.run`. Never runs on an HTTP request.
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import {
  OCR_BATCH,
  OCR_PASS_DEADLINE_MS,
  OCR_PASS_EXTRA_CHILDREN,
  TEXTLAYER_QUEUE_WAIT_PER_JOB_MS,
} from '../caps.js';
import { SHA256_RE, type Bbox } from '../types.js';
import { childSemaphore, type IsolatedResult } from '../../../utils/isolatedChild.js';
import { deleteBlocker } from '../../../utils/extractionGuard.js';
import type { PdfStore } from '../../sourcebooks/pdfStore.js';
import { cropPixels, cutOcrBatches } from './batch.js';
import { dispatchable, OcrRunBudget, splitZeroGrant } from './budget.js';
import { ocrCap } from './env.js';
import { runOcrChild, type OcrRequest } from './ocr.child.js';
import {
  hasOcrResult, ocrMappings, skipHashesFor, sweepOrphanOcr, upsertOcrRegion, upsertOcrResult, type OcrMapping,
} from './ocrStore.js';
import { decideOcrResult, nextUnprocessedRow, validateOcrReply, type OcrReply } from './reply.js';
import { applyRenderCap, selectOcrTargets } from './targets.js';
import { OCR_ENGINE_KEY } from './version.js';

export interface OcrPassRegion {
  id: string;
  page: number;
  ordinal: number;
  bbox: Bbox;
  cls: string;
  outcome: string;
}

/** A child run as the pass sees it: the reply, the runner's failure, or `skipped` (scheduler budget or queue wait). */
export type OcrChildRun = (request: OcrRequest) => Promise<IsolatedResult<OcrReply> | { status: 'skipped' }>;

export interface OcrPassDeps {
  db: { getDatabase(): Database.Database };
  /** Fixed log lines only; default `console.log`. */
  log?: (line: string) => void;
}

export interface OcrPassInput {
  pdfSha: string;
  pdfPath: string;
  regions: readonly OcrPassRegion[];
  runChild: OcrChildRun;
  /** Wall clock (ms since the epoch) after which no batch is sent. */
  deadlineAt: number;
  /** Re-checked synchronously before every write and before each batch; false stops the pass without writing. */
  live?: () => boolean;
  /** Re-checked before each batch: true ends the pass there (Phase O yields to an import pass). */
  shouldYield?: () => boolean;
  /** Tests: the engine-run cap (default `ocrCap()`, env `OCR_MAX_REGIONS_PER_BOOK`). */
  cap?: number;
  /** Tests: regions per batch (default `OCR_BATCH`). */
  batchCount?: number;
}

export interface OcrPassSummary {
  /** Results accepted by this pass (a second compose runs only when > 0). */
  accepted: number;
  rejected: number;
  candidate: number;
  art: number;
  mapLike: number;
  capped: number;
  failed: number;
  engineRuns: number;
  children: number;
  /** The pass ended early (yield, liveness, deadline, child budget, scheduler skip). */
  stopped: boolean;
}

interface Item extends OcrPassRegion {
  pixels: number;
  mapping: OcrMapping | undefined;
}

function emptySummary(): OcrPassSummary {
  return { accepted: 0, rejected: 0, candidate: 0, art: 0, mapLike: 0, capped: 0, failed: 0, engineRuns: 0, children: 0, stopped: false };
}

/** One OCR pass for the PDF `pdfSha` (see the module comment). Never called concurrently: use `scheduleOcrPass`. */
export async function runOcrPass(deps: OcrPassDeps, input: OcrPassInput): Promise<OcrPassSummary> {
  const log = deps.log ?? ((l: string) => console.log(l)); // nosemgrep: console-log-express
  const summary = emptySummary();
  const startedAt = Date.now();
  const cap = input.cap ?? ocrCap();
  if (cap <= 0 || !SHA256_RE.test(input.pdfSha)) return summary; // off switch: no render, no child
  const live = input.live ?? (() => true);
  const db = deps.db.getDatabase();
  const K = OCR_ENGINE_KEY;
  const sha = input.pdfSha;

  const mappings = ocrMappings(db, sha, K);
  const targets = selectOcrTargets(input.regions.filter((r) => SHA256_RE.test(r.id)), mappings);
  if (targets.length === 0) return summary;
  const { read, capped: overflow } = applyRenderCap(targets);

  const write = (fn: () => void): boolean => {
    if (!live()) return false;
    db.transaction(fn)();
    return true;
  };
  const mapRow = (id: string, verdict: OcrMapping['verdict'], rule: string | null, cropHash: string | null, attempts: number): void => {
    upsertOcrRegion(db, { pdfSha: sha, regionId: id, engineKey: K, verdict, rule, cropHash, attempts });
    if (verdict === 'capped') summary.capped++;
    else if (verdict === 'failed') summary.failed++;
    else if (verdict === 'art') summary.art++;
    else if (verdict === 'map_like') summary.mapLike++;
    else summary.candidate++;
  };
  const charge = (item: Item): void => {
    const attempts = (item.mapping?.attempts ?? 0) + 1;
    mapRow(item.id, 'failed', 'engine_failed', item.mapping?.cropHash ?? null, attempts);
  };

  if (overflow.length > 0 && !write(() => {
    for (const r of overflow) {
      const m = mappings.get(r.id);
      mapRow(r.id, 'capped', 'capped', m?.cropHash ?? null, m?.attempts ?? 0);
    }
  })) {
    summary.stopped = true;
    return summary;
  }

  const items: Item[] = read.map((r) => ({ ...r, pixels: cropPixels(r.bbox), mapping: mappings.get(r.id) }));
  const batchCount = input.batchCount ?? OCR_BATCH;
  const queue = cutOcrBatches(items, batchCount);
  const childBudget = Math.ceil(items.length / batchCount) + OCR_PASS_EXTRA_CHILDREN;
  const budget = new OcrRunBudget(cap);
  const skipHashes = skipHashesFor(db, K, sha);

  while (queue.length > 0) {
    if (summary.children >= childBudget || Date.now() >= input.deadlineAt || input.shouldYield?.() === true || !live()) {
      summary.stopped = true;
      break;
    }
    const batch = queue.shift()!;
    const grant = budget.reserve(batch.length);
    if (!dispatchable(grant)) {
      // D1 b: known candidates are mapped capped; regions never rendered stay unsent and unmapped.
      const { capped } = splitZeroGrant(batch.map((i) => ({ id: i.id, knownCandidate: i.mapping?.verdict === 'candidate' })));
      if (capped.length > 0 && !write(() => {
        for (const id of capped) {
          const item = batch.find((i) => i.id === id)!;
          mapRow(id, 'capped', 'capped', item.mapping?.cropHash ?? null, item.mapping?.attempts ?? 0);
        }
      })) {
        summary.stopped = true;
        break;
      }
      continue;
    }
    summary.children++;
    const request: OcrRequest = {
      pdfPath: input.pdfPath,
      regions: batch.map((i) => ({ id: i.id, page: i.page, bbox: i.bbox })),
      skipHashes,
      maxEngineRuns: grant,
    };
    let run: Awaited<ReturnType<OcrChildRun>>;
    try {
      run = await input.runChild(request);
    } catch {
      run = { status: 'partial', reason: 'crash' };
    }
    if (run.status === 'skipped') {
      budget.settle(grant, { engineRuns: 0, results: [] }); // never sent: refund the whole grant
      summary.children--;
      summary.stopped = true;
      break;
    }
    const check = validateOcrReply(batch.map((i) => i.id), run, { maxEngineRuns: grant, skipHashes });
    if (check.protocolFailure) {
      // timeout, rss, crash, protocol (the runner's `partial`) or an invalid reply: nothing refunded, bisect.
      budget.settle(grant, null);
      if (batch.length > 1) {
        const half = Math.ceil(batch.length / 2);
        queue.unshift(batch.slice(0, half), batch.slice(half));
      } else if (!write(() => charge(batch[0]))) {
        summary.stopped = true;
        break;
      }
      continue;
    }
    budget.settle(grant, { engineRuns: check.engineRuns, results: check.kept });
    summary.engineRuns += check.engineRuns;
    const byId = new Map(batch.map((i) => [i.id, i]));
    const ok = write(() => {
      for (const r of check.kept) {
        const item = byId.get(r.id)!;
        const attempts = item.mapping?.attempts ?? 0;
        if (r.verdict !== 'candidate') {
          mapRow(r.id, r.verdict, r.rule, r.cropHash, attempts);
          continue;
        }
        if (r.text !== undefined || r.confidence !== undefined) {
          const d = decideOcrResult(r);
          upsertOcrResult(db, {
            cropHash: r.cropHash, engineKey: K, status: d.status,
            text: d.status === 'accepted' ? d.lines.join('\n') : null,
            confidence: typeof r.confidence === 'number' ? r.confidence : null,
            reason: d.status === 'rejected' ? d.reason : null,
          });
          if (d.status === 'accepted') summary.accepted++;
          else summary.rejected++;
          mapRow(r.id, 'candidate', r.rule, r.cropHash, attempts);
          continue;
        }
        // E2: a skipped (cached) hash maps only while its results row still exists; else the region stays unmapped.
        if (hasOcrResult(db, r.cropHash, K)) mapRow(r.id, 'candidate', r.rule, r.cropHash, attempts);
      }
      for (const id of check.failed) charge(byId.get(id)!);
      for (const id of check.unprocessed) {
        const item = byId.get(id)!;
        const prev = item.mapping;
        const next = nextUnprocessedRow(prev ? { verdict: prev.verdict, rule: prev.rule ?? '', attempts: prev.attempts } : null);
        mapRow(id, next.verdict, next.rule, prev?.cropHash ?? null, next.attempts);
      }
    });
    if (!ok) {
      summary.stopped = true;
      break;
    }
    if (check.status === 'rejected') {
      summary.stopped = true; // the PDF did not open: the other batches would fail the same way
      break;
    }
  }
  log(
    `[ocr] pass: candidate ${summary.candidate}, art ${summary.art}, map_like ${summary.mapLike}, capped ${summary.capped}, ` +
    `failed ${summary.failed}, accepted ${summary.accepted}, rejected ${summary.rejected}, engine runs ${summary.engineRuns}, ` +
    `children ${summary.children}, ${Date.now() - startedAt} ms`,
  );
  return summary;
}

// ---------------------------------------------------------------------------------------------------------------
// Scheduling (D7): one pass at a time process-wide; import and Phase D (high) ahead of Phase O (low)
// ---------------------------------------------------------------------------------------------------------------

export type OcrPassPriority = 'high' | 'low';

interface QueuedOcrPass {
  deps: OcrPassDeps;
  input: OcrPassInput;
  priority: OcrPassPriority;
  resolve: (s: OcrPassSummary) => void;
}

const highQueue: QueuedOcrPass[] = [];
const lowQueue: QueuedOcrPass[] = [];
let draining = false;

async function drain(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    for (;;) {
      const next = highQueue.shift() ?? lowQueue.shift();
      if (!next) break;
      const own = next.input.shouldYield;
      const shouldYield = next.priority === 'low' ? () => highQueue.length > 0 || own?.() === true : own;
      let summary = emptySummary();
      try {
        summary = await runOcrPass(next.deps, { ...next.input, shouldYield });
      } catch {
        console.warn('[ocr] pass failed');
      }
      next.resolve(summary);
    }
  } finally {
    draining = false;
  }
}

/**
 * Queues an OCR pass: `high` (import, Phase D; default) always runs before `low` (Phase O), and a running `low` pass
 * yields at its next batch when a `high` pass waits (it is not re-queued: its unsent regions wait for the next boot's
 * Phase O). Resolves with the pass summary; never rejects.
 */
export function scheduleOcrPass(deps: OcrPassDeps, input: OcrPassInput, opts: { priority?: OcrPassPriority } = {}): Promise<OcrPassSummary> {
  return new Promise<OcrPassSummary>((resolve) => {
    const entry: QueuedOcrPass = { deps, input, priority: opts.priority ?? 'high', resolve };
    (entry.priority === 'high' ? highQueue : lowQueue).push(entry);
    void drain();
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Startup Phase O (C6, A9): cache OCR text for existing books; applied at each book's next natural compose
// ---------------------------------------------------------------------------------------------------------------

export interface PhaseODeps extends OcrPassDeps {
  pdfStore: Pick<PdfStore, 'pdfPath' | 'refcount'>;
  /** Tests: the child runner (default: one `runOcrChild` under a `childSemaphore` permit). */
  runChild?: OcrChildRun;
  /** Tests: the clock for `deadlineAt`. */
  now?: () => number;
}

function parseBbox(json: string): Bbox | null {
  try {
    const b = JSON.parse(json) as unknown;
    if (Array.isArray(b) && b.length === 4 && b.every((n) => typeof n === 'number' && Number.isFinite(n))) return b as Bbox;
  } catch {
    /* malformed */
  }
  return null;
}

const phaseOChild: OcrChildRun = async (request) => {
  const r = await childSemaphore.run(() => runOcrChild(request), { waitMs: TEXTLAYER_QUEUE_WAIT_PER_JOB_MS });
  return r.status === 'timeout' ? { status: 'skipped' } : r.value;
};

/**
 * Startup Phase O (runs last, nothing waits on it): a low-priority pass for every `ready` global docling book with a
 * kept PDF and selectable regions. Claim-free like the map pass: a name `deleteBlocker` reports busy is skipped, and
 * before each batch and every write the pass re-checks synchronously that the row still exists with the same
 * `pdf_source_hash`, that the name is not busy, and that `<sha>.pdf` exists; otherwise that book stops without
 * writing. Results are keyed by sha and cleaned by `sweepOrphanOcr`, which runs at the end.
 */
export async function runPhaseO(deps: PhaseODeps): Promise<void> {
  const database = deps.db.getDatabase();
  const now = deps.now ?? (() => Date.now());
  if (ocrCap() > 0) {
    const docs = database.prepare(
      `SELECT id, source_name, pdf_source_hash FROM documents
        WHERE scope = 'global' AND status = 'ready' AND pdf_source_hash IS NOT NULL ORDER BY uploaded_at, id`,
    ).all() as Array<{ id: string; source_name: string | null; pdf_source_hash: string }>;
    const done = new Set<string>();
    for (const doc of docs) {
      const sha = doc.pdf_source_hash;
      if (!SHA256_RE.test(sha) || done.has(sha)) continue;
      const pdfPath = path.resolve(deps.pdfStore.pdfPath(sha)); // nosemgrep: path-join-resolve-traversal -- pdfStore confines `<PDF_DIR>/<sha>.pdf`; resolve only normalises
      const live = (): boolean => {
        const row = database.prepare('SELECT pdf_source_hash FROM documents WHERE id = ?').get(doc.id) as { pdf_source_hash: string | null } | undefined;
        if (!row || row.pdf_source_hash !== sha) return false;
        if (doc.source_name && deleteBlocker(deps.db, doc.source_name, doc.id) !== null) return false;
        return fs.existsSync(pdfPath);
      };
      if (!live()) continue;
      const regions = (database.prepare(
        `SELECT id, page, ordinal, bbox_json, class, outcome FROM document_picture_regions
          WHERE document_id = ? AND class = 'unknown' AND outcome IN ('no_text', 'text_ocr') ORDER BY page, ordinal`,
      ).all(doc.id) as Array<{ id: string; page: number; ordinal: number; bbox_json: string; class: string; outcome: string }>)
        .flatMap((r) => {
          const bbox = parseBbox(r.bbox_json);
          return bbox ? [{ id: r.id, page: r.page, ordinal: r.ordinal, bbox, cls: r.class, outcome: r.outcome }] : [];
        });
      if (regions.length === 0) continue;
      done.add(sha);
      await scheduleOcrPass(deps, {
        pdfSha: sha, pdfPath, regions, runChild: deps.runChild ?? phaseOChild, deadlineAt: now() + OCR_PASS_DEADLINE_MS, live,
      }, { priority: 'low' });
    }
  }
  try {
    sweepOrphanOcr(database, deps.pdfStore);
  } catch {
    console.warn('[ocr] orphan sweep failed');
  }
}
