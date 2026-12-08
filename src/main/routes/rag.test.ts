// Issue #265 (Commit B of #258's plan) tests for /api/rag: global-scope auth on every rag.ts write route
// (Phase B1, decision 8 item 1 and S-LOW-1) and the 'gamedata' import reservation (Phase B2).
//
// Harness notes (architect B-1, B-2 in the approved plan):
//  - rag.ts:9 value-imports isValidUUID from '../server.js' and server.ts imports './routes/rag.js' (import cycle),
//    and loading server.ts would run 'dotenv/config', which can set ADMIN_TOKEN from a dev .env. So server.js is
//    mocked, copying server.ts:97-100 exactly, and the test builds its own express app around the router.
//  - Rate limiters are module-level (upload, vectorize and extract-entities allow 5 per minute). A FRESH router is
//    imported per test (vi.resetModules), and each test sends at most one request per limited route.
//  - ADMIN_TOKEN is stubbed to '' in beforeEach (dev shells and .env may set it) and restored in afterEach.
//    The token value is generated per run with randomUUID(), never a literal.
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'fs';
import { randomUUID } from 'crypto';

const { UPLOAD_TEMP_DIR } = vi.hoisted(() => {
  // rag.ts reads UPLOAD_TEMP_DIR at module load; keeps multer temp files out of ./temp-uploads
  const dir = process.env.TMPDIR ? `${process.env.TMPDIR}/dm-265-rag-${Date.now()}-${Math.random().toString(36).slice(2)}` : `/tmp/dm-265-rag-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  process.env.UPLOAD_TEMP_DIR = dir;
  return { UPLOAD_TEMP_DIR: dir };
});

vi.mock('../server.js', () => ({
  isValidUUID: (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v),
}));

const AUTH_VALUE = randomUUID();
const DOC_ID = '11111111-1111-4111-8111-111111111111';
const CAMPAIGN_ID = '22222222-2222-4222-8222-222222222222';
const ENTITY_ID = '44444444-4444-4444-8444-444444444444';

let ragRoutes: express.Router;

beforeEach(async () => {
  vi.stubEnv('ADMIN_TOKEN', '');
  vi.resetModules();
  ({ default: ragRoutes } = await import('./rag.js'));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(() => {
  fs.rmSync(UPLOAD_TEMP_DIR, { recursive: true, force: true });
});

function makeServices(doc?: Record<string, unknown>) {
  const get = vi.fn();
  const run = vi.fn();
  const all = vi.fn().mockReturnValue([]);
  // #438: the vectorize route reads `enabled` before its claim; the fixture row is live and enabled
  const enabledGet = vi.fn(() => (doc ? { enabled: 1 } : undefined));
  const prepare = vi.fn((sql: string) => ({ get: sql.startsWith('SELECT enabled FROM documents') ? enabledGet : get, run, all }));
  return {
    markdownExtractor: { processUpload: vi.fn().mockResolvedValue({ document: { id: 'doc-1' }, chunks: [{ id: 'c1' }] }) },
    pdfExtractor: {
      getDocument: vi.fn().mockResolvedValue(doc),
      getChunks: vi.fn().mockResolvedValue([{ id: 'c1' }]),
      deleteDocument: vi.fn().mockResolvedValue(undefined),
    },
    vectorService: {
      vectorizeDocument: vi.fn().mockResolvedValue(undefined),
      removeDocument: vi.fn().mockResolvedValue(undefined),
    },
    entityExtractor: { extractFromDocument: vi.fn().mockResolvedValue([{ id: 'e1' }]) },
    db: { getDatabase: () => ({ prepare }) },
    get, run, prepare,
  };
}

function buildApp(services: ReturnType<typeof makeServices>) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).services = services; next(); });
  app.use('/api/rag', ragRoutes);
  app.use((err: any, _req: any, res: any, _next: any) => {
    res.status(typeof err.statusCode === 'number' ? err.statusCode : 500).json({ error: err.message });
  });
  return app;
}

const bearer = (v: string) => `Bearer ${v}`;
const sqlCalls = (s: ReturnType<typeof makeServices>) => s.prepare.mock.calls.map(c => String(c[0]));

const globalDoc = { id: DOC_ID, scope: 'global', source_name: 'my-book', filename: 'x.md', source_type: 'markdown' };
const campaignDoc = { id: DOC_ID, scope: 'campaign', campaign_id: CAMPAIGN_ID, filename: 'x.md', source_type: 'markdown' };

describe('POST /api/rag/upload reserved source names (#265 Phase B2)', () => {
  const uploadAs = (app: express.Express, name: string) => request(app).post('/api/rag/upload')
    .field('scope', 'global').field('source_name', name)
    .attach('document', Buffer.from('# x'), 'x.md');

  it('global upload with source_name "gamedata" returns 400 (reserved import name)', async () => {
    const s = makeServices();
    const res = await uploadAs(buildApp(s), 'gamedata');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('source_name cannot be a reserved word');
    expect(s.markdownExtractor.processUpload).not.toHaveBeenCalled();
  });

  it('global upload with source_name "template" returns 400 (reserved import name)', async () => {
    const s = makeServices();
    const res = await uploadAs(buildApp(s), 'template');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('source_name cannot be a reserved word');
    expect(s.markdownExtractor.processUpload).not.toHaveBeenCalled();
  });

  it('RESERVED_IMPORT_NAMES contains "gamedata" and "template"; RESERVED_SOURCE_NAMES still lacks "gamedata"', async () => {
    const { RESERVED_IMPORT_NAMES, RESERVED_SOURCE_NAMES } = await import('../../shared/data/reservedSourceNames.js');
    expect(RESERVED_IMPORT_NAMES.has('gamedata')).toBe(true);
    expect(RESERVED_IMPORT_NAMES.has('template')).toBe(true);
    expect(RESERVED_IMPORT_NAMES.has('null')).toBe(true);
    expect(RESERVED_SOURCE_NAMES.has('gamedata')).toBe(false);
  });
});

describe('global-scope /api/rag document auth (#265 Phase B1, decision 8 item 1)', () => {
  const upload = (app: express.Express) => request(app).post('/api/rag/upload')
    .field('scope', 'global').field('source_name', 'my-book')
    .attach('document', Buffer.from('# x'), 'x.md');

  it('global upload without a Bearer header returns 401 when ADMIN_TOKEN is set, and leaves no temp file', async () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const s = makeServices();
    fs.mkdirSync(UPLOAD_TEMP_DIR, { recursive: true });
    const before = fs.readdirSync(UPLOAD_TEMP_DIR).sort();
    const res = await upload(buildApp(s));
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Authorization header required (Bearer token)');
    expect(s.markdownExtractor.processUpload).not.toHaveBeenCalled();
    expect(fs.readdirSync(UPLOAD_TEMP_DIR).sort()).toEqual(before); // compare, do not assert emptiness
  });

  it('global upload with a wrong Bearer value returns 401 when ADMIN_TOKEN is set', async () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const s = makeServices();
    const res = await upload(buildApp(s)).set('Authorization', bearer(`${AUTH_VALUE}x`));
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid token');
    expect(s.markdownExtractor.processUpload).not.toHaveBeenCalled();
  });

  it('global upload with the correct Bearer value returns 201 when ADMIN_TOKEN is set', async () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const s = makeServices();
    const res = await upload(buildApp(s)).set('Authorization', bearer(AUTH_VALUE));
    expect(res.status).toBe(201);
    expect(res.body.chunk_count).toBe(1);
    expect(s.markdownExtractor.processUpload).toHaveBeenCalledTimes(1);
    expect(s.markdownExtractor.processUpload.mock.calls[0][0]).toBe('global');
    expect(s.markdownExtractor.processUpload.mock.calls[0][2]).toBe('my-book');
  });

  it('global upload needs no Authorization header when ADMIN_TOKEN is unset (local mode unchanged)', async () => {
    const s = makeServices();
    const res = await upload(buildApp(s));
    expect(res.status).toBe(201);
  });

  it('campaign-scope upload is not gated when ADMIN_TOKEN is set', async () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const s = makeServices();
    const res = await request(buildApp(s)).post('/api/rag/upload')
      .field('scope', 'campaign').field('campaign_id', CAMPAIGN_ID)
      .attach('document', Buffer.from('# x'), 'x.md');
    expect(res.status).toBe(201);
    expect(s.markdownExtractor.processUpload.mock.calls[0][0]).toBe('campaign');
  });

  it('POST /documents/:id/vectorize on a global document returns 401 without a Bearer header when ADMIN_TOKEN is set', async () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const s = makeServices(globalDoc);
    const res = await request(buildApp(s)).post(`/api/rag/documents/${DOC_ID}/vectorize`);
    expect(res.status).toBe(401);
    expect(s.vectorService.vectorizeDocument).not.toHaveBeenCalled();
  });

  it('POST /documents/:id/vectorize on a global document succeeds with the correct Bearer value', async () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const s = makeServices(globalDoc);
    const res = await request(buildApp(s)).post(`/api/rag/documents/${DOC_ID}/vectorize`).set('Authorization', bearer(AUTH_VALUE));
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ready');
    expect(s.vectorService.vectorizeDocument.mock.calls[0][0]).toEqual({ scope: 'global', sourceName: 'my-book' });
  });

  it('POST /documents/:id/vectorize on a campaign document is not gated when ADMIN_TOKEN is set', async () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const s = makeServices(campaignDoc);
    const res = await request(buildApp(s)).post(`/api/rag/documents/${DOC_ID}/vectorize`);
    expect(res.status).toBe(200);
  });

  it('DELETE /documents/:id on a global document returns 401 without a Bearer header when ADMIN_TOKEN is set', async () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const s = makeServices(globalDoc);
    const res = await request(buildApp(s)).delete(`/api/rag/documents/${DOC_ID}`);
    expect(res.status).toBe(401);
    expect(s.vectorService.removeDocument).not.toHaveBeenCalled();
    expect(sqlCalls(s).some(q => q.includes('DELETE FROM documents'))).toBe(false);
  });

  // #366: global (sourcebook) rows are deleted only by DELETE /api/sourcebooks/:id, which removes files and corrections.
  const GLOBAL_DELETE_TEXT = 'Sourcebooks are deleted from the Sourcebooks library.';
  const nothingDeleted = async (s: ReturnType<typeof makeServices>) => {
    expect(s.vectorService.removeDocument).not.toHaveBeenCalled();
    expect(s.pdfExtractor.deleteDocument).not.toHaveBeenCalled();
    expect(sqlCalls(s).some(q => q.includes('DELETE FROM documents'))).toBe(false);
    const guard = await import('../utils/extractionGuard.js');
    expect(guard.isDeleting(DOC_ID)).toBe(false);
    expect(guard.isDeletingName('my-book')).toBe(false);
  };

  it('DELETE /documents/:id on a global document answers 409 with the fixed text and deletes nothing (#366)', async () => {
    const s = makeServices(globalDoc);
    const res = await request(buildApp(s)).delete(`/api/rag/documents/${DOC_ID}`);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: GLOBAL_DELETE_TEXT });
    await nothingDeleted(s);
  });

  it('DELETE /documents/:id on a global PDF document with a valid Bearer header still answers 409 (#366)', async () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const s = makeServices({ ...globalDoc, source_type: 'pdf' });
    const res = await request(buildApp(s)).delete(`/api/rag/documents/${DOC_ID}`).set('Authorization', bearer(AUTH_VALUE));
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: GLOBAL_DELETE_TEXT });
    await nothingDeleted(s);
  });

  it('a global row without source_name also answers 409 (refused before any source_name check, #366)', async () => {
    const s = makeServices({ ...globalDoc, source_name: null });
    const res = await request(buildApp(s)).delete(`/api/rag/documents/${DOC_ID}`);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: GLOBAL_DELETE_TEXT });
  });

  it('a campaign PDF document is deleted through pdfExtractor.deleteDocument and its campaign collection (#366 regression net)', async () => {
    const s = makeServices({ ...campaignDoc, source_type: 'pdf' });
    const res = await request(buildApp(s)).delete(`/api/rag/documents/${DOC_ID}`);
    expect(res.status).toBe(204);
    expect(s.vectorService.removeDocument).toHaveBeenCalledWith({ scope: 'campaign', campaignId: CAMPAIGN_ID }, DOC_ID);
    expect(s.pdfExtractor.deleteDocument).toHaveBeenCalledWith(DOC_ID);
    expect(sqlCalls(s).some(q => q.includes('DELETE FROM documents'))).toBe(false);
  });

  it('a campaign markdown document is deleted with a row DELETE (#366 regression net)', async () => {
    const s = makeServices(campaignDoc);
    const res = await request(buildApp(s)).delete(`/api/rag/documents/${DOC_ID}`);
    expect(res.status).toBe(204);
    expect(s.vectorService.removeDocument).toHaveBeenCalledWith({ scope: 'campaign', campaignId: CAMPAIGN_ID }, DOC_ID);
    expect(s.pdfExtractor.deleteDocument).not.toHaveBeenCalled();
    expect(sqlCalls(s).some(q => q.includes('DELETE FROM documents'))).toBe(true);
  });

  it('RAG_GLOBAL_DELETE_ERROR is the exported fixed text (#366)', async () => {
    const mod = await import('./rag.js');
    expect(mod.RAG_GLOBAL_DELETE_ERROR).toBe(GLOBAL_DELETE_TEXT);
  });

  it('DELETE /documents/:id on a campaign document is not gated when ADMIN_TOKEN is set', async () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const s = makeServices(campaignDoc);
    const res = await request(buildApp(s)).delete(`/api/rag/documents/${DOC_ID}`);
    expect(res.status).toBe(204);
  });
});

describe('DELETE /documents/:id vs same-name ingest claims (epic #291 architect A1; #366)', () => {
  const OTHER_ID = '55555555-5555-4555-8555-555555555555';

  it('a global document answers 409 with the fixed #366 text while a same-name ingest claim is held, and takes no claim', async () => {
    const guard = await import('../utils/extractionGuard.js');
    const s = makeServices(globalDoc);
    guard.beginIngest(OTHER_ID, 'my-book');
    try {
      const res = await request(buildApp(s)).delete(`/api/rag/documents/${DOC_ID}`);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('Sourcebooks are deleted from the Sourcebooks library.');
      expect(s.vectorService.removeDocument).not.toHaveBeenCalled();
      expect(guard.isDeleting(DOC_ID)).toBe(false);
    } finally {
      guard.endIngest(OTHER_ID);
    }
  });

  it('a campaign document is not blocked by a same-name ingest claim', async () => {
    const guard = await import('../utils/extractionGuard.js');
    const s = makeServices({ ...campaignDoc, source_name: 'my-book' });
    guard.beginIngest(OTHER_ID, 'my-book');
    try {
      const res = await request(buildApp(s)).delete(`/api/rag/documents/${DOC_ID}`);
      expect(res.status).toBe(204);
    } finally {
      guard.endIngest(OTHER_ID);
    }
  });
});

describe('global-scope /api/rag entity auth (#265 Phase B1, S-LOW-1)', () => {
  it('POST /documents/:id/extract-entities on a global document returns 401 without a Bearer header when ADMIN_TOKEN is set', async () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const s = makeServices(globalDoc);
    const res = await request(buildApp(s)).post(`/api/rag/documents/${DOC_ID}/extract-entities`);
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Authorization header required (Bearer token)');
    expect(s.entityExtractor.extractFromDocument).not.toHaveBeenCalled();
  });

  it('POST /documents/:id/extract-entities on a global document succeeds with the correct Bearer value', async () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const s = makeServices(globalDoc);
    const res = await request(buildApp(s)).post(`/api/rag/documents/${DOC_ID}/extract-entities`).set('Authorization', bearer(AUTH_VALUE));
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(1);
    expect(s.entityExtractor.extractFromDocument).toHaveBeenCalledTimes(1);
    expect(s.entityExtractor.extractFromDocument.mock.calls[0][0]).toBe(DOC_ID);
  });

  it('POST /documents/:id/extract-entities on a campaign document is not gated when ADMIN_TOKEN is set', async () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const s = makeServices(campaignDoc);
    const res = await request(buildApp(s)).post(`/api/rag/documents/${DOC_ID}/extract-entities`);
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(1);
  });

  it('POST /documents/:id/extract-entities on a global document needs no header when ADMIN_TOKEN is unset', async () => {
    const s = makeServices(globalDoc);
    const res = await request(buildApp(s)).post(`/api/rag/documents/${DOC_ID}/extract-entities`);
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(1);
  });

  it('POST /documents/:id/extract-entities for an unknown document returns 404', async () => {
    const s = makeServices(undefined);
    const res = await request(buildApp(s)).post(`/api/rag/documents/${DOC_ID}/extract-entities`);
    expect(res.status).toBe(404);
    expect(s.entityExtractor.extractFromDocument).not.toHaveBeenCalled();
  });

  it('DELETE /entities/:id of an entity from a global document returns 401 without a Bearer header when ADMIN_TOKEN is set', async () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const s = makeServices();
    s.get.mockReturnValue({ id: ENTITY_ID, scope: 'global' }); // entity joined to its document
    const res = await request(buildApp(s)).delete(`/api/rag/entities/${ENTITY_ID}`);
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Authorization header required (Bearer token)');
    expect(sqlCalls(s).some(q => q.includes('DELETE FROM entities'))).toBe(false);
  });

  it('DELETE /entities/:id of an entity from a global document returns 204 with the correct Bearer value', async () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const s = makeServices();
    s.get.mockReturnValue({ id: ENTITY_ID, scope: 'global' });
    const res = await request(buildApp(s)).delete(`/api/rag/entities/${ENTITY_ID}`).set('Authorization', bearer(AUTH_VALUE));
    expect(res.status).toBe(204);
    expect(sqlCalls(s).filter(q => q.includes('DELETE FROM entities'))).toHaveLength(1);
    expect(s.run).toHaveBeenCalledWith(ENTITY_ID);
  });

  it('DELETE /entities/:id of an entity from a campaign document is not gated when ADMIN_TOKEN is set', async () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const s = makeServices();
    s.get.mockReturnValue({ id: ENTITY_ID, scope: 'campaign' });
    const res = await request(buildApp(s)).delete(`/api/rag/entities/${ENTITY_ID}`);
    expect(res.status).toBe(204);
  });

  it('DELETE /entities/:id of an entity from a global document needs no header when ADMIN_TOKEN is unset', async () => {
    const s = makeServices();
    s.get.mockReturnValue({ id: ENTITY_ID, scope: 'global' });
    const res = await request(buildApp(s)).delete(`/api/rag/entities/${ENTITY_ID}`);
    expect(res.status).toBe(204);
  });

  it('DELETE /entities/:id fails closed: an entity whose document scope is missing needs the token', async () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const s = makeServices();
    s.get.mockReturnValue({ id: ENTITY_ID, scope: null }); // LEFT JOIN found no document
    const res = await request(buildApp(s)).delete(`/api/rag/entities/${ENTITY_ID}`);
    expect(res.status).toBe(401);
    expect(sqlCalls(s).some(q => q.includes('DELETE FROM entities'))).toBe(false);
  });

  it('DELETE /entities/:id for an unknown entity returns 404', async () => {
    const s = makeServices();
    s.get.mockReturnValue(undefined);
    const res = await request(buildApp(s)).delete(`/api/rag/entities/${ENTITY_ID}`);
    expect(res.status).toBe(404);
  });
});

describe('POST /api/rag/upload heading cap (#426)', () => {
  it('campaign-scope upload of heading-dense md (one H1/H2 line over max(4096, len/256)) answers 400 with the fixed HEADING_CAP_ERROR text, writes no documents row and leaves no temp file', async () => {
    const path = await import('path');
    const { DatabaseService } = await import('../services/database/sqlite.js');
    const { MarkdownExtractor, HEADING_CAP_ERROR } = await import('../services/markdown/MarkdownExtractor.js');
    const { heapFixture } = await import('../services/recovery/__fixtures__/heapFixtures.js');
    const dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'rag-426-'));
    const db = new DatabaseService(path.join(dir, 'rag.sqlite'));
    try {
      const s = { ...makeServices(), markdownExtractor: new MarkdownExtractor(db), db };
      fs.mkdirSync(UPLOAD_TEMP_DIR, { recursive: true });
      const before = fs.readdirSync(UPLOAD_TEMP_DIR).sort();
      const md = heapFixture('k', 256 * 1024, { overCap: true });
      const res = await request(buildApp(s as never)).post('/api/rag/upload')
        .field('scope', 'campaign').field('campaign_id', CAMPAIGN_ID)
        .attach('document', Buffer.from(md), 'dense.md');
      expect(res.status).toBe(400);
      expect(res.body.error).toBe(HEADING_CAP_ERROR);
      expect(db.getDatabase().prepare('SELECT COUNT(*) AS n FROM documents').get()).toEqual({ n: 0 });
      expect(fs.readdirSync(UPLOAD_TEMP_DIR).sort()).toEqual(before);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
