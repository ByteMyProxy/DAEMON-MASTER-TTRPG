// #332 (plan .omc/02_plans/resolved/issue-332.md Phase 3; milestone S2, L2, L3, L7): applies cached accepted answers
// to a book block by block (md, sidecar, staging, parent section, chunks, FTS, Chroma) without a full rebuild. The
// target selection is the overlay pipeline (`overlayRows` + per-entry `overlayLinesOk` + `selectWithinBudget`) and the
// block body is the one compose renders (`labelLineLlm` + the stored table lines), so a later file-mode rebuild of
// the same DB state gives the same md byte for byte.
import { createHash } from 'crypto';
import fs from 'fs';
import { StringDecoder } from 'string_decoder';
import type Database from 'better-sqlite3';
import type { TextChunk } from '../../../../shared/types/rag.js';
import { findBlocks, normalizeNonceSection, type BlockSpan } from '../../../utils/chunking.js';
import { cutText } from '../../../../shared/utils/wellFormed.js';
import {
  beginIngest,
  deleteBlocker,
  endIngest,
  isDeleting,
  isDeletingName,
  isIngestingName,
  rejectIfExtracting,
} from '../../../utils/extractionGuard.js';
import { indexingSlot } from '../../../utils/isolatedChild.js';
import { gmIdle } from '../../llm/gmActivity.js';
import type { LLMClient } from '../../llm/LLMClient.js';
import { markdownFileHash, type MarkdownExtractor } from '../../markdown/MarkdownExtractor.js';
import type { CollectionTarget, VectorizationService } from '../../rag/VectorizationService.js';
import { swapInFlight, swapPaths, type SwapDirs } from '../../sourcebooks/editionSwap.js';
import { carryPhaseRFields, readSidecar } from '../../sourcebooks/sidecar.js';
import { INDEXING_SLOT_ROUTE_WAIT_MS, LLM_ASSIST_CLIENT_MAX_PROMPT_BYTES, LLM_ASSIST_GM_QUIET_MS, MAX_INDEX_MD_BYTES } from '../caps.js';
import { labelLineLlm, sameInk } from '../format.js';
import { NONCE_RE } from '../types.js';
import { takeDayAsk } from './budget.js';
import { isAskOutcome, isLlmClass, OVERLAY_OUTCOMES } from './eligibility.js';
import { replayPatchRow, type PatchJournalRow } from './journal.js';
import { overlayRows, selectOverlayRows } from './overlay.js';

export type ApplyResult = 'ok' | 'nothing' | 'busy' | 'skipped' | 'error';

export interface ReplaceDeps {
  db: { getDatabase(): Database.Database };
  dirs: SwapDirs;
  vectorService: Pick<VectorizationService, 'healthCheck' | 'addChunkVectors' | 'removeChunkVectors' | 'removeVectorsByDocumentId' | 'classifyChunkSubset'>;
  markdownExtractor: Pick<MarkdownExtractor, 'chunkRecoveredBlock'>;
  /**
   * Client for the detached classification of new chunks (step 7). `server.ts` passes the queue's own client, which has
   * no internal retries, so each counted `takeDayAsk` pays for exactly one CLI run (spend caps bound every CLI call).
   */
  classifyLlm?: Pick<LLMClient, 'complete' | 'parseJSON'>;
  /** Fixed log lines only; default `console.warn`. */
  log?: (line: string) => void;
  now?: () => number;
  /** `LLM_ASSIST_OVERLAY_MAX_BYTES` (tests lower it). */
  overlayMaxBytes?: number;
  /** `MAX_INDEX_MD_BYTES` (tests lower it). */
  maxMdBytes?: number;
}

export interface ApplyOptions {
  /** Aborts the detached classification of the new chunks (step 7). */
  signal?: AbortSignal;
  /** Receives the detached classification promise (never rejects); it is not awaited by `applyAcceptedAnswers`. */
  onClassify?: (done: Promise<void>) => void;
  /**
   * #436 note (a): the queue's `cli_unavailable` state, read per classification batch before the day ask: while true,
   * step 7 takes no day ask and makes no CLI call (those chunks keep `content_type` NULL until a re-index or import).
   * An option, not an import (`queue.ts` imports this module). Absent means false.
   */
  cliUnavailable?: () => boolean;
}

/** First chunk index of the new chunks during the renumber (old ones sit at `-1 - index`). */
const NEW_INDEX_BASE = -1_000_000;
const PARENT_MAX_CONTENT = 65_536;
const HASH_READ_BYTES = 1024 * 1024;

/**
 * S2: the document may be written for: a global `ready` row of `name`, no DELETE claim on the id or the name, no
 * edition swap in flight for the name. Synchronous.
 */
export function docLive(db: Database.Database, id: string, name: string): boolean {
  const row = db.prepare("SELECT 1 FROM documents WHERE id = ? AND scope = 'global' AND source_name = ? AND status = 'ready'").get(id, name);
  return !!row && !isDeleting(id) && !isDeletingName(name) && !swapInFlight(db, name);
}

interface DocRow {
  id: string;
  source_name: string;
  filename: string;
  pdf_source_hash: string | null;
  file_hash: string;
}

interface Target {
  regionId: string;
  page: number;
  outcome: string;
  keptHash: string | null;
  contentHash: string;
  markdown: string;
}

interface Patch {
  target: Target;
  block: BlockSpan;
  oldText: string;
  newText: string;
  oldChunks: OldChunk[];
  newChunks: TextChunk[];
}

interface OldChunk {
  id: string;
  chunk_index: number;
  page_start: number;
  page_end: number;
  section_title: string | null;
  section_path: string | null;
  parent_chunk_id: string | null;
  pdf_page_start: number | null;
  pdf_page_end: number | null;
}

function markNote(db: Database.Database, docId: string, regionId: string, note: 'inapplicable' | 'kept_mismatch'): number {
  return db.prepare('UPDATE document_picture_regions SET llm_note = ? WHERE document_id = ? AND id = ? AND llm_note IS NULL')
    .run(note, docId, regionId).changes;
}

/**
 * Step 0 (F4): the doc's regions among the `overlayRows` rows of its PDF. A class outside `LLM_CLASSES` or an outcome
 * outside `OVERLAY_OUTCOMES` is marked `inapplicable`; the targets are the rest with an outcome in `ASK_OUTCOMES`.
 */
function selectTargets(db: Database.Database, docId: string, pdfSha: string, log: (l: string) => void): Target[] {
  const own = db.prepare(
    `SELECT class AS cls, outcome, kept_hash AS keptHash, content_hash AS contentHash, llm_note AS note, page
       FROM document_picture_regions WHERE document_id = ? AND id = ? AND lines_json IS NOT NULL`,
  );
  const out: Target[] = [];
  for (const r of overlayRows(db, { pdfSha })) {
    const o = own.get(docId, r.regionId) as
      | { cls: string; outcome: string; keptHash: string | null; contentHash: string | null; note: string | null; page: number }
      | undefined;
    if (!o || o.contentHash !== r.contentHash || o.note !== null) continue;
    if (!isLlmClass(o.cls)) {
      log('[llm-assist] class_mismatch');
      markNote(db, docId, r.regionId, 'inapplicable');
      continue;
    }
    if (!(OVERLAY_OUTCOMES as readonly string[]).includes(o.outcome)) {
      log('[llm-assist] outcome_mismatch');
      markNote(db, docId, r.regionId, 'inapplicable');
      continue;
    }
    if (!isAskOutcome(o.outcome)) continue;
    out.push({ regionId: r.regionId, page: o.page, outcome: o.outcome, keptHash: o.keptHash, contentHash: r.contentHash, markdown: r.markdown });
  }
  return out;
}

/** `markdownFileHash` of a file read in 1 MiB chunks (never held whole); null when unreadable. */
function fileMarkdownHash(p: string): string | null {
  let fd: number;
  try {
    fd = fs.openSync(p, 'r');
  } catch {
    return null;
  }
  try {
    const hash = createHash('sha256');
    const decoder = new StringDecoder('utf8');
    const buf = Buffer.alloc(HASH_READ_BYTES);
    let carry = '';
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      let s = carry + decoder.write(buf.subarray(0, n));
      carry = '';
      // A `\r` at the end may pair with a `\n` at the start of the next chunk.
      if (s.endsWith('\r')) {
        carry = '\r';
        s = s.slice(0, -1);
      }
      hash.update(s.replace(/\r\n/g, '\n'), 'utf8');
    }
    hash.update((carry + decoder.end()).replace(/\r\n/g, '\n'), 'utf8');
    return hash.digest('hex');
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

function unlinkQuiet(p: string): void {
  try {
    fs.unlinkSync(p);
  } catch {
    /* absent */
  }
}

type InSlot = { status: ApplyResult; newChunks: TextChunk[] };

async function patchInSlot(deps: ReplaceDeps, doc: DocRow & { pdf_source_hash: string }, log: (l: string) => void): Promise<InSlot> {
  const done = (status: ApplyResult): InSlot => ({ status, newChunks: [] });
  const database = deps.db.getDatabase();
  const now = deps.now ?? Date.now;
  const name = doc.source_name;
  const target: CollectionTarget = { scope: 'global', sourceName: name };

  // Step 1 (L2, R7): a leftover journal row is replayed first; Chroma unhealthy or a failed replay -> busy, no INSERT.
  const leftover = database.prepare('SELECT * FROM llm_patch_journal WHERE document_id = ?').get(doc.id) as PatchJournalRow | undefined;
  if (leftover) {
    let healthy = false;
    try {
      healthy = (await deps.vectorService.healthCheck()).healthy;
    } catch {
      healthy = false;
    }
    if (!healthy || !(await replayPatchRow({ ...deps, log }, leftover))) return done('busy');
  }

  // Step 2: md, sidecar nonce, selection, per-target checks.
  const p = swapPaths(deps.dirs, name);
  const maxMd = deps.maxMdBytes ?? MAX_INDEX_MD_BYTES;
  let md: string;
  try {
    if (fs.statSync(p.md.final).size > maxMd) {
      log('[llm-assist] md over cap');
      return done('error');
    }
    md = fs.readFileSync(p.md.final, 'utf8');
  } catch {
    log('[llm-assist] md unreadable');
    return done('error');
  }
  const sc = readSidecar(p.sidecar.final);
  if (!sc || sc.pdf_sha256 !== doc.pdf_source_hash || typeof sc.nonce !== 'string' || !NONCE_RE.test(sc.nonce) || sc.md_sha !== markdownFileHash(md)) {
    log('[llm-assist] sidecar mismatch');
    return done('error');
  }
  const nonce = sc.nonce;
  const targets = selectTargets(database, doc.id, doc.pdf_source_hash, log);
  const selected = new Set(
    selectOverlayRows(database, { pdfSha: doc.pdf_source_hash }, { maxBytes: deps.overlayMaxBytes, log }).map((r) => r.regionId),
  );
  const blocks = new Map<string, BlockSpan>();
  for (const b of findBlocks(md, nonce)) if (!blocks.has(b.regionId)) blocks.set(b.regionId, b);
  const accepted: Array<{ target: Target; block: BlockSpan; body: string[] }> = [];
  for (const t of targets) {
    if (!selected.has(t.regionId)) {
      // A bad_markdown entry is already marked by the selection; only a budget misfit is marked here.
      if (markNote(database, doc.id, t.regionId, 'inapplicable') > 0) log('[llm-assist] over_budget');
      continue;
    }
    if (t.keptHash === null || t.keptHash !== t.contentHash) {
      markNote(database, doc.id, t.regionId, 'kept_mismatch');
      log('[llm-assist] kept_mismatch');
      continue;
    }
    const block = blocks.get(t.regionId);
    const body = [labelLineLlm(t.page), ...t.markdown.split('\n')];
    if (!block || !sameInk(block.inner, body)) {
      markNote(database, doc.id, t.regionId, 'inapplicable');
      log('[llm-assist] ink_mismatch');
      continue;
    }
    accepted.push({ target: t, block, body });
  }
  if (accepted.length === 0) return done('nothing');

  accepted.sort((a, b) => a.block.start - b.block.start);
  const parts: string[] = [];
  const texts: Array<{ oldText: string; newText: string }> = [];
  let cursor = 0;
  for (const a of accepted) {
    const openEnd = md.indexOf('\n', a.block.start);
    const closeStart = md.lastIndexOf('\n', a.block.end - 1) + 1;
    const newText = `${md.slice(a.block.start, openEnd)}\n${a.body.join('\n')}\n${md.slice(closeStart, a.block.end)}`;
    texts.push({ oldText: md.slice(a.block.start, a.block.end), newText });
    parts.push(md.slice(cursor, a.block.start), newText);
    cursor = a.block.end;
  }
  parts.push(md.slice(cursor));
  const newMd = parts.join('');
  const newMdBytes = Buffer.byteLength(newMd);
  if (newMdBytes > maxMd) {
    for (const a of accepted) markNote(database, doc.id, a.target.regionId, 'inapplicable');
    log('[llm-assist] over_cap');
    return done('skipped');
  }

  // Step 3: the new block chunks, metadata from the block's first old chunk.
  const oldStmt = database.prepare(
    `SELECT c.id, c.chunk_index, c.page_start, c.page_end, c.section_title, c.section_path, c.parent_chunk_id,
            c.pdf_page_start, c.pdf_page_end
       FROM text_chunks c JOIN chunk_regions cr ON cr.chunk_id = c.id
      WHERE cr.document_id = ? AND cr.region_id = ? ORDER BY c.chunk_index`,
  );
  const patches: Patch[] = [];
  for (let i = 0; i < accepted.length; i++) {
    const a = accepted[i];
    const oldChunks = oldStmt.all(doc.id, a.target.regionId) as OldChunk[];
    if (oldChunks.length === 0) {
      log('[llm-assist] block chunks missing');
      return done('error');
    }
    const first = oldChunks[0];
    const newChunks = deps.markdownExtractor.chunkRecoveredBlock(doc.id, texts[i].newText, nonce).map((c): TextChunk => ({
      ...c,
      page_start: first.page_start,
      page_end: first.page_end,
      ...(first.section_title !== null ? { section_title: first.section_title } : {}),
      ...(first.section_path !== null ? { section_path: first.section_path } : {}),
      ...(first.pdf_page_start !== null ? { pdf_page_start: first.pdf_page_start } : {}),
      ...(first.pdf_page_end !== null ? { pdf_page_end: first.pdf_page_end } : {}),
    }));
    patches.push({ target: a.target, block: a.block, ...texts[i], oldChunks, newChunks });
  }
  const oldIds = patches.flatMap((x) => x.oldChunks.map((c) => c.id));
  const newChunks = patches.flatMap((x) => x.newChunks);
  const newIds = newChunks.map((c) => c.id);

  // Step 4 (A4/A5): journal the adds, then add the vectors.
  let healthy = false;
  try {
    healthy = (await deps.vectorService.healthCheck()).healthy;
  } catch {
    healthy = false;
  }
  if (!healthy) return done('busy');
  if (!docLive(database, doc.id, name)) return done('busy');
  const createdAt = new Date(now()).toISOString();
  database.prepare(
    "INSERT INTO llm_patch_journal (document_id, source_name, state, add_ids_json, delete_ids_json, created_at) VALUES (?, ?, 'pending', ?, ?, ?)",
  ).run(doc.id, name, JSON.stringify(newIds), JSON.stringify(oldIds), createdAt);
  const dropJournal = (): void => {
    database.prepare('DELETE FROM llm_patch_journal WHERE document_id = ? AND created_at = ?').run(doc.id, createdAt);
  };
  // Removes the added vectors; only when that succeeds the journal row goes, else it stays `pending` for a replay.
  const undoAdds = async (): Promise<void> => {
    try {
      await deps.vectorService.removeChunkVectors(target, newIds);
      dropJournal();
    } catch {
      log('[llm-assist] add cleanup failed, journal kept');
    }
  };
  try {
    await deps.vectorService.addChunkVectors(target, newChunks, doc.filename);
  } catch {
    log('[llm-assist] add vectors failed');
    await undoAdds();
    return done('error');
  }

  // Step 5: the `.llm.tmp` companions, then one synchronous block: guards, renames (rebuild order), one transaction.
  const tmp = { md: `${p.md.final}.llm.tmp`, sidecar: `${p.sidecar.final}.llm.tmp`, staging: `${p.staging.final}.llm.tmp` };
  const unlinkTmps = (): void => {
    for (const f of [tmp.staging, tmp.sidecar, tmp.md]) unlinkQuiet(f);
  };
  const newHash = markdownFileHash(newMd);
  let writeStaging = false;
  try {
    fs.writeFileSync(tmp.md, newMd);
    const counts: Record<string, number> = { ...(sc.counts ?? {}) };
    for (const x of patches) {
      counts[x.target.outcome] = Math.max(0, (counts[x.target.outcome] ?? 0) - 1);
      counts.table_llm = (counts.table_llm ?? 0) + 1;
    }
    const next: Record<string, unknown> = { ...sc, md_sha: newHash, counts };
    carryPhaseRFields(next, sc);
    fs.writeFileSync(tmp.sidecar, JSON.stringify(next));
    const fileHash = database.prepare('SELECT file_hash FROM documents WHERE id = ?').pluck().get(doc.id) as string | undefined;
    writeStaging = fileHash !== undefined && fileMarkdownHash(p.staging.final) === fileHash;
    if (writeStaging) fs.writeFileSync(tmp.staging, newMd);
  } catch {
    log('[llm-assist] tmp write failed');
    unlinkTmps();
    await undoAdds();
    return done('error');
  }
  // --- synchronous from here to the end of the transaction: no await between the guards and the writes (S2) ---
  let refused = !docLive(database, doc.id, name);
  if (!refused) {
    try {
      rejectIfExtracting(deps.db, name);
    } catch {
      refused = true;
    }
  }
  if (!refused && database.prepare('SELECT 1 FROM documents WHERE source_name = ? AND file_hash = ? AND id <> ?').get(name, newHash, doc.id)) {
    refused = true;
  }
  if (refused) {
    log('[llm-assist] commit refused');
    unlinkTmps();
    await undoAdds();
    return done('busy');
  }
  try {
    if (writeStaging) fs.renameSync(tmp.staging, p.staging.final);
    fs.renameSync(tmp.sidecar, p.sidecar.final);
    fs.renameSync(tmp.md, p.md.final);
  } catch {
    // The journal stays `pending`: the next apply (step 1) or Phase L removes the adds.
    log('[llm-assist] rename failed');
    unlinkTmps();
    return done('error');
  }
  try {
    database.transaction(() => {
      const delChunk = database.prepare('DELETE FROM text_chunks WHERE id = ?');
      for (const id of oldIds) delChunk.run(id);
      const readParent = database.prepare('SELECT content FROM parent_sections WHERE id = ?').pluck();
      const writeParent = database.prepare('UPDATE parent_sections SET content = ? WHERE id = ?');
      for (const x of patches) {
        const parentId = x.oldChunks[0].parent_chunk_id;
        if (parentId === null) continue;
        const content = readParent.get(parentId) as string | undefined;
        if (content === undefined) continue;
        // #334 (TIER 1 item 2): parents of rows rebuilt since #334 are stored normalised (`parseSections` normalize
        // flag), older rows hold the raw md. Try the raw block first, then the normalised one with the normalised
        // replacement. Block boundaries are line starts next to `\n` and the separator regex is line-anchored, so
        // normalising the slice equals the slice of the normalised section. The cap applies to the normalised length.
        let oldText = x.oldText;
        let newText = x.newText;
        if (!content.includes(oldText)) {
          oldText = normalizeNonceSection(x.oldText);
          newText = normalizeNonceSection(x.newText);
          if (!content.includes(oldText)) continue;
        }
        writeParent.run(cutText(content.replace(oldText, () => newText), PARENT_MAX_CONTENT), parentId);
      }
      database.prepare('UPDATE text_chunks SET chunk_index = -1 - chunk_index WHERE document_id = ?').run(doc.id);
      const insChunk = database.prepare(
        `INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count, section_title,
           section_path, parent_chunk_id, pdf_page_start, pdf_page_end, content_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insRegion = database.prepare('INSERT OR IGNORE INTO chunk_regions (chunk_id, document_id, region_id) VALUES (?, ?, ?)');
      const anchorOf: number[] = [];
      let k = 0;
      for (const x of patches) {
        const first = x.oldChunks[0];
        for (const c of x.newChunks) {
          insChunk.run(
            c.id, doc.id, NEW_INDEX_BASE - k, c.content, c.page_start, c.page_end, c.token_count, c.section_title ?? null,
            c.section_path ?? null, first.parent_chunk_id, c.pdf_page_start ?? null, c.pdf_page_end ?? null,
            createHash('sha256').update(c.content).digest('hex'),
          );
          for (const regionId of c.region_ids ?? []) insRegion.run(c.id, doc.id, regionId);
          anchorOf[k] = first.chunk_index;
          k++;
        }
      }
      // Compaction: old chunks keep their order, each block's new chunks take its first old index's place.
      const rows = database.prepare('SELECT id, chunk_index FROM text_chunks WHERE document_id = ?').all(doc.id) as Array<{ id: string; chunk_index: number }>;
      const keyed = rows.map((r) => (r.chunk_index <= NEW_INDEX_BASE
        ? { id: r.id, a: anchorOf[NEW_INDEX_BASE - r.chunk_index], b: 1 + NEW_INDEX_BASE - r.chunk_index }
        : { id: r.id, a: -1 - r.chunk_index, b: 0 }));
      keyed.sort((x, y) => x.a - y.a || x.b - y.b);
      const setIndex = database.prepare('UPDATE text_chunks SET chunk_index = ? WHERE id = ?');
      keyed.forEach((r, i) => setIndex.run(i, r.id));
      const setOutcome = database.prepare("UPDATE document_picture_regions SET outcome = 'table_llm' WHERE document_id = ? AND id = ?");
      for (const x of patches) setOutcome.run(doc.id, x.target.regionId);
      database.prepare('UPDATE documents SET file_hash = ?, file_size_bytes = ? WHERE id = ?').run(newHash, newMdBytes, doc.id);
      database.prepare("UPDATE llm_patch_journal SET state = 'committed' WHERE document_id = ? AND created_at = ?").run(doc.id, createdAt);
    })();
  } catch {
    // Renames are done, the commit is not: the `pending` row and the old `file_hash` put the doc in Phase L's repair set.
    log('[llm-assist] commit failed');
    return done('error');
  }

  // Step 6: the old block vectors; success drops the journal row, failure leaves it `committed` for a replay.
  try {
    await deps.vectorService.removeChunkVectors(target, oldIds);
    dropJournal();
  } catch {
    log('[llm-assist] old vectors kept, journal kept');
  }
  return { status: 'ok', newChunks };
}

/**
 * Applies the doc's applicable accepted answers live (plan Phase 3 steps 0-7). Steps 0 and the guard check take no
 * slot and no claim; the patch runs under the doc's ingest claim and `indexingSlot`. Classification of the new
 * chunks (step 7) starts detached after the slot release and `endIngest` and is not awaited. Never throws.
 */
export async function applyAcceptedAnswers(deps: ReplaceDeps, docId: string, opts: ApplyOptions = {}): Promise<ApplyResult> {
  const log = deps.log ?? ((l: string) => console.warn(l));
  const now = deps.now ?? Date.now;
  try {
    const database = deps.db.getDatabase();
    const doc = database.prepare(
      "SELECT id, source_name, filename, pdf_source_hash, file_hash FROM documents WHERE id = ? AND scope = 'global'",
    ).get(docId) as DocRow | undefined;
    if (!doc || !doc.source_name || !doc.pdf_source_hash) return 'nothing';
    const pdfSha = doc.pdf_source_hash;
    const name = doc.source_name;

    // Step 0 (A3, F4, A9): no slot, no claim.
    const targets = selectTargets(database, docId, pdfSha, log);
    if (targets.length === 0) return 'nothing';
    if (readSidecar(swapPaths(deps.dirs, name).sidecar.final)?.compose === 'fallback') {
      for (const t of targets) markNote(database, docId, t.regionId, 'inapplicable');
      log('[llm-assist] fallback');
      return 'nothing';
    }

    // Step 1 (S2, #289): synchronous guards, then claim, then slot.
    if (!docLive(database, docId, name) || isIngestingName(name) || deleteBlocker(deps.db, name, docId) !== null) return 'busy';
    beginIngest(docId, name);
    let result: InSlot;
    try {
      const run = await indexingSlot.run(() => patchInSlot(deps, { ...doc, pdf_source_hash: pdfSha }, log), { waitMs: INDEXING_SLOT_ROUTE_WAIT_MS });
      if (run.status === 'timeout') return 'busy';
      result = run.value;
    } finally {
      endIngest(docId);
    }

    // Step 7 (A6, A16, L3): detached, after the slot release and endIngest.
    if (result.status === 'ok' && result.newChunks.length > 0) {
      const classified = deps.vectorService
        .classifyChunkSubset(docId, result.newChunks, {
          gmIdle: () => gmIdle(now(), LLM_ASSIST_GM_QUIET_MS),
          takeDayAsk: () => !(opts.cliUnavailable?.() ?? false) && docLive(database, docId, name) && takeDayAsk(database, now()),
          signal: opts.signal,
          llm: deps.classifyLlm,
          maxPromptBytes: LLM_ASSIST_CLIENT_MAX_PROMPT_BYTES,
        })
        .catch(() => log('[llm-assist] classification failed'));
      opts.onClassify?.(classified);
    }
    return result.status;
  } catch {
    log('[llm-assist] apply failed');
    return 'error';
  }
}
