// #332 Phase 5: Audit status, chat activity, delete sweep (plan .omc/02_plans/resolved/issue-332.md). Expected values
// come from the plan's Phase 5 success criteria. Real SQLite in the per-file DATA_DIR; no LLM call, no live service.
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';

vi.hoisted(() => {
  process.env.ADMIN_TOKEN = '';
});
import express from 'express';
import fs from 'fs';
import path from 'path';

import sourcebookRoutes from './sourcebooks.js';
import { DatabaseService } from '../services/database/sqlite.js';
import { DIRS } from '../services/sourcebooks/importPipeline.js';
import { swapPaths } from '../services/sourcebooks/editionSwap.js';
import { markdownFileHash } from '../services/markdown/MarkdownExtractor.js';
import { DOCLING_FORMAT, RECOVERY_VERSION, SIDECAR_FORMAT, TEXTLAYER_FORMAT } from '../services/recovery/version.js';
import type { Sidecar } from '../services/recovery/types.js';
import { _resetRegionAssistForTests } from '../services/recovery/llmAssist/queue.js';
import { gmIdle, _resetGmActivity } from '../services/llm/gmActivity.js';
import { recoveryRows } from '../../renderer/pages/auditHelpers.js';
import { app as serverApp, llmClient } from '../server.js';

const DATA_DIR = process.env.DATA_DIR!;
const SHA = 'a'.repeat(64);
const HASH = 'b'.repeat(64);
const REGION = 'c'.repeat(64);
let db: DatabaseService;
let app: express.Express;

function makeApp(): express.Express {
  const svc = {
    db,
    vectorService: { removeDocument: vi.fn(async () => undefined), removeVectorsByDocumentId: vi.fn(async () => undefined), syncGameData: vi.fn(async () => undefined) },
    chromadb: { deleteCollection: vi.fn(async () => undefined), isHealthy: vi.fn(async () => true) },
    gameDataService: { reloadGameData: vi.fn() },
    // #359: DELETE removes the corrections of a fully gone name
    correctionStore: { deleteBySlug: vi.fn(() => 0) },
    markdownExtractor: { maxExtractedTextBytes: 1024 * 1024 },
    gameDataExtractor: { extract: vi.fn(async () => undefined) },
  };
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => { (req as unknown as { services: unknown }).services = svc; next(); });
  a.use('/api/sourcebooks', sourcebookRoutes);
  a.use((err: Error & { statusCode?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.statusCode ?? 500).json({ error: err.message });
  });
  return a;
}

/** A global book row with one `table_llm` region and the answer row cached for its content hash. */
function seedBook(name: string, withSidecar: boolean): string {
  const id = crypto.randomUUID();
  const md = '# Synthetic\n';
  db.getDatabase().prepare(
    `INSERT INTO documents (id, scope, source_name, filename, file_hash, file_size_bytes, uploaded_at, status, game_data_status, enabled, md_cache_path, pdf_source_hash)
     VALUES (?, 'global', ?, ?, ?, ?, ?, 'ready', 'complete', 1, ?, ?)`,
  ).run(id, name, `${name}.md`, markdownFileHash(md), md.length, new Date().toISOString(), `${name}.md`, SHA);
  db.getDatabase().prepare(
    `INSERT INTO document_picture_regions (document_id, id, page, ordinal, bbox_json, class, outcome, placement, hidden_count, features_json, lines_json, recovery_version, content_hash)
     VALUES (?, ?, 1, 0, '[0,0,1,1]', 'table', 'table_llm', 'token', 0, '{}', NULL, ?, ?)`,
  ).run(id, REGION, RECOVERY_VERSION, HASH);
  db.getDatabase().prepare(
    "INSERT OR IGNORE INTO region_llm_answers (content_hash, prompt_version, model, status, markdown, reason, created_at) VALUES (?, 1, 'm', 'accepted', '| a |', NULL, ?)",
  ).run(HASH, new Date().toISOString());
  if (withSidecar) {
    const sc: Sidecar = {
      format: SIDECAR_FORMAT, pdf_sha256: SHA, nonce: 'a1b2c3d4e5f60718', recovery_version: RECOVERY_VERSION, docling_format: DOCLING_FORMAT,
      textlayer_format: TEXTLAYER_FORMAT, md_sha: markdownFileHash(md), counts: { table_llm: 1 }, hidden_counts: {},
      page_box_mismatch_pages: 0, textlayer_status: 'ok', partial_reasons: [], compose: 'ok',
    };
    fs.mkdirSync(DIRS.cacheDir, { recursive: true });
    fs.writeFileSync(swapPaths(DIRS, name).sidecar.final, JSON.stringify(sc));
  }
  return id;
}

beforeAll(() => {
  db = new DatabaseService(path.join(DATA_DIR, 'llmassist.sqlite'));
});

beforeEach(() => {
  for (const t of ['document_picture_regions', 'region_llm_answers', 'document_retrieval_checks', 'text_chunks', 'parent_sections', 'documents']) {
    db.getDatabase().prepare(`DELETE FROM ${t}`).run();
  }
  fs.rmSync(DIRS.cacheDir, { recursive: true, force: true });
  fs.mkdirSync(DIRS.cacheDir, { recursive: true });
  _resetRegionAssistForTests();
  _resetGmActivity();
  vi.restoreAllMocks();
  app = makeApp();
});

describe('#332 Phase 5: Audit status, chat activity, delete sweep', () => {
  it('reports the LLM-assisted count and queue status', async () => {
    const id = seedBook('llm-current', true);
    const res = await request(app).get(`/api/sourcebooks/${id}/recovery`);
    expect(res.status).toBe(200);
    expect(res.body.llm_assisted).toBe(1);
    expect(res.body.llm_queue).toBe('idle');
    expect(res.body.regions.table_llm).toBe(1);

    const legacy = seedBook('llm-legacy', false);
    const res2 = await request(app).get(`/api/sourcebooks/${legacy}/recovery`);
    expect(res2.body.recovery).toBe('not_run');
    expect(res2.body.llm_assisted).toBe(1);
    expect(res2.body.llm_queue).toBe('idle');
  });

  it('renders status rows only', async () => {
    const id = seedBook('llm-rows', true);
    const body = (await request(app).get(`/api/sourcebooks/${id}/recovery`)).body;
    const rows = recoveryRows(body);
    expect(rows).toContainEqual({ label: 'LLM-assisted regions', value: '1' });
    expect(rows).toContainEqual({ label: 'LLM queue', value: 'idle' });
    expect(recoveryRows({ ...body, llm_queue: 'budget' })).toContainEqual({ label: 'LLM queue', value: 'budget' });
    expect(recoveryRows({ ...body, llm_queue: 'cli_unavailable' })).toContainEqual({ label: 'LLM queue', value: 'cli unavailable' });
    expect(recoveryRows({ ...body, llm_queue: '<b>' })).toContainEqual({ label: 'LLM queue', value: 'unknown' });
  });

  it('marks GM chat activity (S1)', async () => {
    const QUIET_MS = 120_000;
    const camp = await request(serverApp).post('/api/campaigns').send({ name: 'Gm Activity', tone: 'gritty' });
    expect(camp.status).toBe(201);
    const sess = await request(serverApp).post('/api/sessions/start').send({ campaign_id: camp.body.id });
    expect(sess.status).toBe(201);

    let release: () => void = () => undefined;
    let started: () => void = () => undefined;
    const startedP = new Promise<void>((r) => { started = r; });
    vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
    vi.spyOn(llmClient, 'completeStream').mockImplementation((_sys, _usr, onChunk) => {
      const promise = new Promise<{ inputTokens: number; outputTokens: number }>((resolve) => {
        release = () => { onChunk('ok'); resolve({ inputTokens: 1, outputTokens: 1 }); };
      });
      started();
      return { promise, abort: vi.fn() };
    });

    expect(gmIdle(Date.now() + 10 * QUIET_MS, QUIET_MS)).toBe(true);
    const pending = request(serverApp).post(`/api/chat/${camp.body.id}/message`).send({ session_id: sess.body.id, content: 'hello' }).then((r) => r);
    await startedP;
    // in flight: never idle, however long ago the last request ended
    expect(gmIdle(Date.now() + 10 * QUIET_MS, QUIET_MS)).toBe(false);
    release();
    const res = await pending;
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    const closedAt = Date.now();
    // quiet period: busy just after the close, idle once 120 s have passed
    expect(gmIdle(closedAt, QUIET_MS)).toBe(false);
    expect(gmIdle(closedAt + QUIET_MS - 1_000, QUIET_MS)).toBe(false);
    expect(gmIdle(closedAt + QUIET_MS, QUIET_MS)).toBe(true);
  });

  it('sweeps orphan answers on DELETE (S5)', async () => {
    const id = seedBook('llm-delete', true);
    db.getDatabase().prepare(
      "INSERT INTO region_llm_answers (content_hash, prompt_version, model, status, markdown, reason, created_at) VALUES (?, 1, 'm', 'rejected', NULL, 'x', ?)"
    ).run('d'.repeat(64), new Date().toISOString());
    const count = () => (db.getDatabase().prepare('SELECT COUNT(*) AS n FROM region_llm_answers').get() as { n: number }).n;
    expect(count()).toBe(2);
    const res = await request(app).delete(`/api/sourcebooks/${id}`);
    expect(res.status).toBe(204);
    expect(count()).toBe(0);
  });
});
