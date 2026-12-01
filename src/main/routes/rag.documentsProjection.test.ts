// #255 (milestone INFO-rag): the three rag document readers return the projected filename and never file_hash.
// GET /api/rag/documents?scope=global reads a real SQLite in the per-file DATA_DIR; the campaign list and
// GET /documents/:id get full rows (file_hash included, as PDFExtractor returns them to internal callers) from a
// mocked pdfExtractor, so the projection is checked at the HTTP response.
// Harness (rag.test.ts): server.js is mocked (import cycle, dotenv), a fresh router per test.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { DatabaseService } from '../services/database/sqlite.js';

const { UPLOAD_TEMP_DIR } = vi.hoisted(() => {
  const dir = `${process.env.DATA_DIR ?? process.env.TMPDIR ?? '/tmp'}/dm-255-rag-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  process.env.UPLOAD_TEMP_DIR = dir;
  return { UPLOAD_TEMP_DIR: dir };
});

vi.mock('../server.js', () => ({
  isValidUUID: (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v),
}));

const DOC_ID = '33333333-3333-4333-8333-333333333333';
const CAMPAIGN_ID = '22222222-2222-4222-8222-222222222222';
const HASH = 'f'.repeat(64);
const EVIL = 'Evil\u202Egnp.md';

let db: DatabaseService;
let ragRoutes: express.Router;

const fullRow = (over: Record<string, unknown> = {}) => ({
  id: DOC_ID, scope: 'campaign', campaign_id: CAMPAIGN_ID, source_name: null, filename: EVIL, file_hash: HASH,
  page_count: 1, file_size_bytes: 10, uploaded_at: '2026-11-30T00:00:00.000Z', status: 'ready',
  game_data_status: 'pending', error_message: null, enabled: 1, source_type: 'pdf', processing_started_at: null,
  stage_timings_json: null, extraction_categories_done: null, extraction_categories_total: null, ...over,
});

function buildApp() {
  const services = {
    db,
    pdfExtractor: {
      listDocuments: vi.fn().mockResolvedValue([fullRow()]),
      getDocument: vi.fn().mockResolvedValue(fullRow()),
    },
  };
  const app = express();
  app.use((req, _res, next) => { (req as unknown as { services: unknown }).services = services; next(); });
  app.use('/api/rag', ragRoutes);
  return app;
}

function expectProjected(doc: Record<string, unknown>) {
  expect(Object.keys(doc)).not.toContain('file_hash');
  expect(doc.filename).toBe('Evilgnp.md');
}

beforeAll(() => {
  db = new DatabaseService(path.join(process.env.DATA_DIR!, 'rag-projection.sqlite'));
});

beforeEach(async () => {
  vi.stubEnv('ADMIN_TOKEN', '');
  vi.resetModules();
  ({ default: ragRoutes } = await import('./rag.js'));
  db.getDatabase().prepare('DELETE FROM documents').run();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(() => {
  fs.rmSync(UPLOAD_TEMP_DIR, { recursive: true, force: true });
});

describe('rag document readers: projected filename, no file_hash (#255 INFO-rag)', () => {
  it('GET /api/rag/documents?scope=global', async () => {
    db.getDatabase().prepare(
      `INSERT INTO documents (id, scope, source_name, filename, file_hash, file_size_bytes, uploaded_at, status, game_data_status, enabled)
       VALUES (?, 'global', 'evil-book', ?, ?, 1, ?, 'ready', 'extraction_complete', 1)`,
    ).run(DOC_ID, EVIL, HASH, new Date().toISOString());
    const res = await request(buildApp()).get('/api/rag/documents?scope=global');
    expect(res.status).toBe(200);
    expect(res.body.documents).toHaveLength(1);
    expectProjected(res.body.documents[0]);
    expect(res.text).not.toContain('\u202E');
    expect(res.text).not.toContain(HASH);
  });

  it('GET /api/rag/documents?campaign_id=... (PDFExtractor.listDocuments)', async () => {
    const res = await request(buildApp()).get(`/api/rag/documents?campaign_id=${CAMPAIGN_ID}`);
    expect(res.status).toBe(200);
    expect(res.body.documents).toHaveLength(1);
    expectProjected(res.body.documents[0]);
    expect(res.text).not.toContain('\u202E');
    expect(res.text).not.toContain(HASH);
  });

  it('GET /api/rag/documents/:id (PDFExtractor.getDocument)', async () => {
    const res = await request(buildApp()).get(`/api/rag/documents/${DOC_ID}`);
    expect(res.status).toBe(200);
    expectProjected(res.body.document);
    expect(res.body.document.id).toBe(DOC_ID);
    expect(res.text).not.toContain('\u202E');
    expect(res.text).not.toContain(HASH);
  });
});
