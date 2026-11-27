import fs from 'fs/promises';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import type { DatabaseService } from './database/sqlite.js';
import type { MarkdownExtractor } from './markdown/MarkdownExtractor.js';
import type { VectorizationService } from './rag/VectorizationService.js';
import type { ChromaDBService } from './rag/chromadb.js';
import { rejectIfDeletingName, beginIngest, endIngest } from '../utils/extractionGuard.js';
import { indexingSlot } from '../utils/isolatedChild.js';
import { INDEXING_SLOT_WAIT_MS } from './recovery/caps.js';
import { sweepOrphanAnswers } from './recovery/llmAssist/cache.js';

const CORE_RULEBOOK_SOURCE = '.omc/cache/core-rulebook.md';
const SOURCE_NAME = 'core-rulebook';
const UPLOAD_TEMP_DIR = process.env.UPLOAD_TEMP_DIR || './temp-uploads';

// Terminal success state — do NOT re-seed if document is already ready.
// game_data_status is tracked separately; bootstrap only cares about RAG completion.
const TERMINAL_SUCCESS_STATES = ['ready'];

interface BootstrapServices {
  db: DatabaseService;
  markdownExtractor: MarkdownExtractor;
  vectorService: VectorizationService;
  chromadb: ChromaDBService;
}

function shouldSeed(db: DatabaseService): boolean {
  // Skip if document exists in any terminal success state (ready or staged_for_extraction)
  const placeholders = TERMINAL_SUCCESS_STATES.map(() => '?').join(', ');
  const row = db.getDatabase().prepare(
    `SELECT status FROM documents WHERE scope = 'global' AND source_name = ? AND status IN (${placeholders})`
  ).get(SOURCE_NAME, ...TERMINAL_SUCCESS_STATES);
  return !row;
}

function handlePartialState(db: DatabaseService): void {
  // Clean up documents in ANY non-terminal state: error, uploaded, extracting, chunking, vectorizing.
  // These indicate incomplete processing from a previous run (crash, timeout, etc.).
  const placeholders = TERMINAL_SUCCESS_STATES.map(() => '?').join(', ');
  const staleRows = db.getDatabase().prepare(
    `SELECT id, status FROM documents WHERE scope = 'global' AND source_name = ? AND status NOT IN (${placeholders})`
  ).all(SOURCE_NAME, ...TERMINAL_SUCCESS_STATES) as Array<{ id: string; status: string }>;

  for (const row of staleRows) {
    console.log(`[Bootstrap] Found stale state '${row.status}' for core-rulebook (id=${row.id}), clearing for retry`);
    // Cascade deletes text_chunks and entities via FK
    db.getDatabase().prepare('DELETE FROM documents WHERE id = ?').run(row.id);
  }
  // #332 (S5): cached LLM answers no remaining region references go with the deleted rows.
  if (staleRows.length > 0) sweepOrphanAnswers(db.getDatabase());
}

/**
 * Wait for ChromaDB to become healthy before vectorization.
 * ChromaDB initialization is fire-and-forget in server.ts,
 * so bootstrap may start before it's ready.
 */
export async function waitForChromaDB(chromadb: ChromaDBService, maxRetries = 3, delayMs = 5000): Promise<boolean> {
  for (let i = 0; i < maxRetries; i++) {
    const healthy = await chromadb.isHealthy();
    if (healthy) return true;
    if (i < maxRetries - 1) {
      console.log(`[Bootstrap] ChromaDB not ready (attempt ${i + 1}/${maxRetries}), retrying in ${delayMs / 1000}s...`);
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
  return false;
}

async function seed(services: BootstrapServices): Promise<void> {
  const { db, markdownExtractor, vectorService, chromadb } = services;

  // Check source file exists
  try {
    await fs.access(CORE_RULEBOOK_SOURCE);
  } catch {
    console.warn(`[Bootstrap] Core rulebook cache not found at ${CORE_RULEBOOK_SOURCE} — skipping bootstrap`);
    return;
  }

  // Wait for ChromaDB before proceeding
  const chromaReady = await waitForChromaDB(chromadb);
  if (!chromaReady) {
    console.warn('[Bootstrap] ChromaDB not available after retries — skipping bootstrap');
    return;
  }

  // SEC (#289 N-3): a DELETE holding the name is removing its collection; refuse before making the temp copy
  rejectIfDeletingName(SOURCE_NAME);

  // Copy to temp (do NOT use the cache file directly — MarkdownExtractor.processUpload deletes it)
  await fs.mkdir(UPLOAD_TEMP_DIR, { recursive: true });
  const tempFile = path.join(UPLOAD_TEMP_DIR, `bootstrap-${uuidv4()}.md`);
  await fs.copyFile(CORE_RULEBOOK_SOURCE, tempFile);

  // SEC (#289 N-3): preassigned id claimed as ingesting for the whole run, so a DELETE of the new row 409s until the
  // vectors are written (processUpload re-checks the name synchronously before its INSERT).
  const docId = uuidv4();
  beginIngest(docId, SOURCE_NAME);
  try {
    // #273 (O15): the whole indexing run holds indexingSlot (acquired before processUpload, released after vectorize);
    // the temp copy is the only thing held while waiting.
    const run = await indexingSlot.run(async () => {
      const stat = await fs.stat(tempFile);

      const result = await markdownExtractor.processUpload(
        'global',
        null,
        SOURCE_NAME,
        tempFile,
        'core-rulebook.md',
        stat.size,
        docId,
        { blockNonce: null }
      );

      // Synchronous re-check directly before vectorizeDocument's synchronous status claim (no await between)
      rejectIfDeletingName(SOURCE_NAME);
      await vectorService.vectorizeDocument(
        { scope: 'global', sourceName: SOURCE_NAME },
        docId,
        result.chunks,
        'core-rulebook.md'
      );
      return result.chunks.length;
    }, { waitMs: INDEXING_SLOT_WAIT_MS });
    if (run.status === 'timeout') {
      await fs.unlink(tempFile).catch(() => {});
      console.log('[Bootstrap] indexing busy, core rulebook skipped this boot');
      return;
    }
    console.log(`[Bootstrap] Core rulebook ready: ${run.value} chunks vectorized`);
  } finally {
    // MarkdownExtractor.processUpload cleans up tempFile on both success and error paths
    endIngest(docId);
  }
}

export async function runBootstrap(services: BootstrapServices): Promise<void> {
  try {
    if (!shouldSeed(services.db)) {
      console.log('[Bootstrap] Core rulebook already seeded — skipping');
      return;
    }
    handlePartialState(services.db);
    await seed(services);
  } catch (err) {
    console.error('[Bootstrap] Failed to seed core rulebook:', err instanceof Error ? err.message : String(err));
    // Do NOT rethrow — server must start even if bootstrap fails
  }
}
