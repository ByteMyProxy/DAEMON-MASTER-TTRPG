// #273 P5 tests for the rag routes (plan §5.1, §5.10; O15, O17, O18, O23, O26; appendix §A, B.6, B.7). Expected
// values come from the plan and the stub names. Fixtures are synthetic: no RTG text.
//
// Harness: the real rag router on an express app with a real SQLite database (chunk-bytes SQL), mocked
// markdownExtractor / pdfExtractor / vectorService, and a partial `fs` mock so `statSync` can report a size for the
// cap checks without writing 32 MiB files. The admin token fixture is assembled at runtime (not a real credential).
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express from 'express';
import http from 'http';
import net from 'net';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { EventEmitter } from 'events';

const hooks = vi.hoisted(() => ({ statSize: null as null | ((p: string) => number | null) }));

vi.hoisted(() => {
  process.env.UPLOAD_TEMP_DIR = `${process.env.DATA_DIR}/rag-temp-uploads`;
  process.env.ADMIN_TOKEN = '';
  process.env.RATE_LIMIT_UPLOAD_MAX = '100000';
  process.env.RATE_LIMIT_VECTORIZE_MAX = '100000';
});

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const statSync = ((p: fs.PathLike, ...rest: unknown[]) => {
    const st = (actual.statSync as Function)(p, ...rest);
    const size = hooks.statSize?.(String(p));
    if (size !== null && size !== undefined) return new Proxy(st, { get: (t, k) => (k === 'size' ? size : Reflect.get(t, k)) });
    return st;
  }) as typeof fs.statSync;
  return { ...actual, default: { ...actual.default, statSync }, statSync };
});

// rag.ts imports isValidUUID from server.ts, which mounts ragRoutes: load the app module first so the cycle resolves.
import '../server.js';
import ragRoutes, { INDEXING_BUSY_MESSAGE, MD_TOO_LARGE_MESSAGE, RAG_UPLOAD_FILE_LIMIT, TOO_MANY_UPLOADS_MESSAGE, ragUploadGate_ } from './rag.js';
import { DatabaseService } from '../services/database/sqlite.js';
import { campaignIndexSlot, indexingSlot, ragUploadGate } from '../utils/isolatedChild.js';
import {
  INDEXING_SLOT_ROUTE_WAIT_MS, INDEXING_SLOT_WAIT_MS, MAX_CAMPAIGN_CHUNK_BYTES, MAX_INDEX_CHUNK_BYTES, MAX_INDEX_MD_BYTES,
  MAX_RAG_UPLOADS_IN_FLIGHT, RAG_UPLOAD_BODY_TIMEOUT_MS,
} from '../services/recovery/caps.js';
import { beginIngest, endIngest, isIngesting, isIngestingName, DOCUMENT_DELETING_ERROR, DOCUMENT_INGEST_IN_PROGRESS_ERROR } from '../utils/extractionGuard.js';
import { SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR, SOURCEBOOK_REINDEX_DISABLED_ERROR } from '../utils/extractionGuard.js';

const UPLOAD_DIR = process.env.UPLOAD_TEMP_DIR!;
const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
/** A synthetic bearer value for the admin-pool tests, assembled at runtime. */
const TEST_TOKEN = ['unit', 'bearer', 'fixture'].join('-');
let db: DatabaseService;
let app: express.Express;
let svc: Record<string, { [k: string]: ReturnType<typeof vi.fn> }>;
let server: http.Server;
let port: number;

function makeApp(): express.Express {
  const a = express();
  a.use((req, _res, next) => { (req as unknown as { services: unknown }).services = svc; next(); });
  a.use('/api/rag', ragRoutes);
  a.use((err: Error & { statusCode?: number; code?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err.code === 'LIMIT_FILE_SIZE') { res.status(413).json({ error: 'File too large' }); return; }
    res.status(err.statusCode ?? 500).json({ error: err.message });
  });
  return a;
}

function seedDoc(scope: 'global' | 'campaign', id: string, opts: { chunkBytes?: number; chunkText?: string; fileSize?: number; status?: string } = {}): void {
  db.getDatabase().prepare(
    `INSERT INTO documents (id, scope, campaign_id, source_name, filename, file_size_bytes, uploaded_at, status)
     VALUES (?, ?, ?, ?, 'doc.md', ?, ?, ?)`,
  ).run(id, scope, scope === 'campaign' ? CAMPAIGN : null, scope === 'global' ? 'guard-book' : null, opts.fileSize ?? 100, new Date().toISOString(), opts.status ?? 'ready');
  const text = opts.chunkText ?? (opts.chunkBytes ? 'a'.repeat(opts.chunkBytes) : 'chunk');
  db.getDatabase().prepare('INSERT INTO text_chunks (id, document_id, chunk_index, content, page_start, page_end, token_count) VALUES (?, ?, 0, ?, 1, 1, 1)').run(`${id}-c0`, id, text);
}

/** Sends the upload at once (a supertest request only fires when awaited; held-slot tests need it in flight). */
function uploadReq(scope: 'global' | 'campaign', bytes: Buffer, extra: Record<string, string> = {}, bearer?: string): Promise<request.Response> {
  let r = request(app).post('/api/rag/upload');
  if (bearer !== undefined) r = r.set('Authorization', `Bearer ${bearer}`);
  r = r.field('scope', scope);
  if (scope === 'campaign') r = r.field('campaign_id', extra.campaign_id ?? CAMPAIGN);
  else r = r.field('source_name', extra.source_name ?? 'guard-book');
  return r.attach('document', bytes, { filename: 'doc.md', contentType: 'text/markdown' }).then((res) => res);
}

function vectorizeReq(id: string): Promise<request.Response> {
  return request(app).post(`/api/rag/documents/${id}/vectorize`).then((res) => res);
}

function tempFiles(): string[] {
  try {
    return fs.readdirSync(UPLOAD_DIR);
  } catch {
    return [];
  }
}

/** Opens a raw multipart POST and leaves its body unfinished (the gate slot stays taken). */
function openHeldUpload(opts: { scope: 'global' | 'campaign'; bearer?: string } = { scope: 'campaign' }): { socket: net.Socket; headersSent: Promise<void>; close: () => void } {
  const boundary = 'heldboundary';
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="scope"\r\n\r\n${opts.scope}\r\n--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="held.md"\r\nContent-Type: text/markdown\r\n\r\n# partial`;
  const socket = net.connect(port, '127.0.0.1');
  const headersSent = new Promise<void>((resolve) => {
    socket.on('connect', () => {
      socket.write(
        `POST /api/rag/upload HTTP/1.1\r\nHost: localhost\r\n${opts.bearer ? `Authorization: Bearer ${opts.bearer}\r\n` : ''}Content-Type: multipart/form-data; boundary=${boundary}\r\nContent-Length: 1000000\r\n\r\n${head}`,
        () => resolve(),
      );
    });
  });
  return { socket, headersSent, close: () => socket.destroy() };
}

async function tick(ms = 30): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

/** Bounded poll on real setImmediate (works under faked setTimeout). */
async function untilImmediate(cond: () => boolean, maxIterations = 200_000): Promise<void> {
  for (let i = 0; i < maxIterations; i++) {
    if (cond()) return;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error('condition never held');
}

/**
 * #373: waits for an observable condition instead of a fixed delay. Polls on real setImmediate with a Date.now()
 * deadline (both untouched by the faked setTimeout), giving up under the 5 s vitest test timeout.
 */
async function waitFor(cond: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('condition never held');
    await new Promise((r) => setImmediate(r));
  }
}

function fakeResponse(headersSent: boolean): express.Response & EventEmitter {
  const res = new EventEmitter() as express.Response & EventEmitter;
  Object.assign(res, { headersSent, set: () => res, status: () => ({ json: () => undefined }) });
  return res;
}

beforeAll(async () => {
  db = new DatabaseService(path.join(process.env.DATA_DIR!, 'rag-guard.sqlite'));
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  db.getDatabase().prepare("INSERT INTO campaigns (id, name, created_at, tone) VALUES (?, 'guard campaign', ?, 'noir')").run(CAMPAIGN, new Date().toISOString());
});

afterAll(() => {
  server?.close();
});

beforeEach(async () => {
  db.getDatabase().prepare('DELETE FROM text_chunks').run();
  db.getDatabase().prepare('DELETE FROM documents').run();
  for (const f of tempFiles()) fs.rmSync(path.join(UPLOAD_DIR, f), { force: true });
  hooks.statSize = null;
  await tick(20);
  process.env.ADMIN_TOKEN = '';
  svc = {
    db: db as never,
    markdownExtractor: {
      processUpload: vi.fn(async (scope: string, campaignId: string | null, sourceName: string | null, filePath: string, _o: string, size: number, id: string) => {
        await fs.promises.unlink(filePath).catch(() => undefined);
        return { document: { id, scope, campaign_id: campaignId, source_name: sourceName, file_size_bytes: size }, chunks: [{ id: 'c' }] };
      }),
    },
    pdfExtractor: {
      getDocument: vi.fn(async (id: string) => db.getDatabase().prepare('SELECT * FROM documents WHERE id = ?').get(id) ?? null),
      getChunks: vi.fn(async (id: string) => db.getDatabase().prepare('SELECT * FROM text_chunks WHERE document_id = ?').all(id)),
    },
    vectorService: { vectorizeDocument: vi.fn(async () => undefined), removeDocument: vi.fn(async () => undefined) },
  };
  // #395: campaign DELETE removes the row (source_type defaults to 'pdf', so the pdfExtractor branch runs)
  svc.pdfExtractor.deleteDocument = vi.fn(async (id: string) => { db.getDatabase().prepare('DELETE FROM documents WHERE id = ?').run(id); });
  app = makeApp();
  ragUploadGate._reset();
  indexingSlot._reset();
  campaignIndexSlot._reset();
  if (!server) {
    server = http.createServer(app).listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    port = (server.address() as net.AddressInfo).port;
  } else {
    server.removeAllListeners('request');
    server.on('request', app);
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('same-name ingest guards in rag routes (#273 P5)', () => {
  it('POST /api/rag/documents/:id/vectorize answers 409 while another row of the same source_name is ingesting', async () => {
    const id = '22222222-2222-4222-8222-222222222222';
    seedDoc('global', id);
    beginIngest('other-row', 'guard-book');
    try {
      const res = await vectorizeReq(id);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe(SOURCEBOOK_IMPORT_IN_PROGRESS_ERROR);
      expect(svc.vectorService.vectorizeDocument).not.toHaveBeenCalled();
    } finally {
      endIngest('other-row');
    }
  });

  it('#438 item 7: POST /api/rag/documents/:id/vectorize of a disabled global book answers 409 with the re-index disabled text and never vectorizes', async () => {
    const id = '33333333-3333-4333-8333-333333333333';
    seedDoc('global', id);
    db.getDatabase().prepare('UPDATE documents SET enabled = 0 WHERE id = ?').run(id);
    const res = await vectorizeReq(id);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(SOURCEBOOK_REINDEX_DISABLED_ERROR);
    expect(svc.vectorService.vectorizeDocument).not.toHaveBeenCalled();
  });

  it('POST /api/rag/upload (global scope) answers 409 while the source_name is ingesting, and inserts no row', async () => {
    beginIngest('other-row', 'guard-book');
    try {
      const res = await uploadReq('global', Buffer.from('# md\n\ntext'));
      expect(res.status).toBe(409);
      expect(svc.markdownExtractor.processUpload).not.toHaveBeenCalled();
      expect(tempFiles()).toEqual([]);
    } finally {
      endIngest('other-row');
    }
  });
});

describe('global upload refuses a name with a PDF edition (#438 item 6)', () => {
  const PDF_EDITION = 'A PDF edition of this sourcebook exists; upload a PDF to replace it';

  it('POST /api/rag/upload (global) answers 409 for a name whose row has a pdf_source_hash; no processUpload, one row, temp file gone', async () => {
    const id = '33333333-3333-4333-8333-333333333333';
    seedDoc('global', id);
    db.getDatabase().prepare('UPDATE documents SET pdf_source_hash = ? WHERE id = ?').run('b'.repeat(64), id);
    const res = await uploadReq('global', Buffer.from('# md\n\ntext'));
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(PDF_EDITION);
    expect(svc.markdownExtractor.processUpload).not.toHaveBeenCalled();
    expect((db.getDatabase().prepare('SELECT COUNT(*) AS n FROM documents').get() as { n: number }).n).toBe(1);
    expect(tempFiles()).toEqual([]);
    expect(isIngestingName('guard-book')).toBe(false);
  });

  it('control: a same-name row with no pdf_source_hash is not refused by this rule', async () => {
    seedDoc('global', '44444444-4444-4444-8444-444444444444');
    const res = await uploadReq('global', Buffer.from('# md\n\ntext'));
    expect(res.status).toBe(201);
    expect(svc.markdownExtractor.processUpload).toHaveBeenCalledTimes(1);
  });
});

describe('iteration-8 rag routes in the indexing slot (#273 P5, O15, F7-1)', () => {
  it('a 49 MiB campaign-scope POST /api/rag/upload answers 413 without being read (processUpload 0 calls, fs.readFile 0 calls on the temp path, temp file absent afterwards)', async () => {
    const readSpy = vi.spyOn(fs.promises, 'readFile');
    const res = await uploadReq('campaign', Buffer.alloc(49 * 1024 * 1024, 0x61));
    expect(res.status).toBe(413);
    expect(svc.markdownExtractor.processUpload).not.toHaveBeenCalled();
    expect(readSpy.mock.calls.filter((c) => String(c[0]).startsWith(UPLOAD_DIR))).toHaveLength(0);
    await tick();
    expect(tempFiles()).toEqual([]);
  }, 30_000);

  it("a global-scope POST /api/rag/upload over 32 MiB (stat size 33554433, multer limit raised in the test; iteration 10, O21) answers 413 { error: 'Markdown file too large to index' } before any read; temp file unlinked; no row inserted", async () => {
    hooks.statSize = (p) => (p.startsWith(UPLOAD_DIR) ? MAX_INDEX_MD_BYTES + 1 : null);
    const res = await uploadReq('global', Buffer.from('# small file, big stat'));
    expect(res.status).toBe(413);
    expect(res.body.error).toBe(MD_TOO_LARGE_MESSAGE);
    expect(svc.markdownExtractor.processUpload).not.toHaveBeenCalled();
    await tick();
    expect(tempFiles()).toEqual([]);
    expect(db.getDatabase().prepare('SELECT COUNT(*) AS n FROM documents').get()).toEqual({ n: 0 });
  });

  it('the rag.ts multer limit is 33554432 bytes (32 MiB, MAX_INDEX_MD_BYTES; iteration 10, O21), lowered from 200 MB', () => {
    expect(RAG_UPLOAD_FILE_LIMIT).toBe(33_554_432);
    expect(RAG_UPLOAD_FILE_LIMIT).toBe(MAX_INDEX_MD_BYTES);
  });

  it('POST /api/rag/upload (global scope; campaign scope moved to campaignIndexSlot in iteration 9, O17) waits on indexingSlot before processUpload; processUpload never overlaps a held slot', async () => {
    const held = await indexingSlot.acquire();
    const pending = uploadReq('global', Buffer.from('# md\n\ntext'));
    await waitFor(() => indexingSlot.queueLength === 1);
    expect(svc.markdownExtractor.processUpload).not.toHaveBeenCalled();
    expect(indexingSlot.queueLength).toBe(1);
    if (held.status === 'ok') held.permit.release();
    const res = await pending;
    expect(res.status).toBe(201);
    expect(svc.markdownExtractor.processUpload).toHaveBeenCalledTimes(1);
    expect(indexingSlot.holders).toBe(0);
  });

  it("global-scope POST /api/rag/upload slot wait over INDEXING_SLOT_ROUTE_WAIT_MS (fake timers, 30001 ms; O18, never the 2 h cap): 503 { error: 'Indexing is busy, try again later' }, Retry-After header '60', temp file unlinked, no row", async () => {
    const held = await indexingSlot.acquire();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = uploadReq('global', Buffer.from('# md\n\ntext'));
    await untilImmediate(() => indexingSlot.queueLength > 0);
    await vi.advanceTimersByTimeAsync(INDEXING_SLOT_ROUTE_WAIT_MS + 1);
    vi.useRealTimers();
    const res = await pending;
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: INDEXING_BUSY_MESSAGE });
    expect(res.headers['retry-after']).toBe('60');
    expect(svc.markdownExtractor.processUpload).not.toHaveBeenCalled();
    await tick();
    expect(tempFiles()).toEqual([]);
    if (held.status === 'ok') held.permit.release();
  });

  it('global-scope manual vectorize acquires indexingSlot before getChunks: getChunks is called 0 times while the slot is held by another job', async () => {
    const id = '33333333-3333-4333-8333-333333333333';
    seedDoc('global', id);
    const held = await indexingSlot.acquire();
    const pending = vectorizeReq(id);
    await tick(100);
    expect(svc.pdfExtractor.getChunks).not.toHaveBeenCalled();
    if (held.status === 'ok') held.permit.release();
    const res = await pending;
    expect(res.status).toBe(200);
    expect(svc.pdfExtractor.getChunks).toHaveBeenCalledTimes(1);
  });

  it("global-scope manual vectorize slot wait over 30001 ms (INDEXING_SLOT_ROUTE_WAIT_MS, O18): 503 { error: 'Indexing is busy, try again later' } with Retry-After '60'; row status unchanged; no ingest claim taken", async () => {
    const id = '44444444-4444-4444-8444-444444444444';
    seedDoc('global', id);
    const held = await indexingSlot.acquire();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = vectorizeReq(id);
    await untilImmediate(() => indexingSlot.queueLength > 0);
    await vi.advanceTimersByTimeAsync(30_001);
    vi.useRealTimers();
    const res = await pending;
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: INDEXING_BUSY_MESSAGE });
    expect(res.headers['retry-after']).toBe('60');
    expect((db.getDatabase().prepare('SELECT status FROM documents WHERE id = ?').get(id) as { status: string }).status).toBe('ready');
    expect(isIngestingName('guard-book')).toBe(false);
    if (held.status === 'ok') held.permit.release();
  });
});

describe('iteration-9 campaign slot, route wait and upload order (#273 P5, O17, O18, F8-1, architect iteration 8 fixes 5-6)', () => {
  it("campaign-scope POST /api/rag/upload while campaignIndexSlot is held: 503 { error: 'Indexing is busy, try again later' }, Retry-After '60', answered with 0 ms of fake-timer advance (no wait), temp file absent, processUpload 0 calls", async () => {
    let release!: () => void;
    const holder = campaignIndexSlot.tryRun(() => new Promise<void>((r) => { release = r; }));
    expect(holder).toBeInstanceOf(Promise);
    const res = await uploadReq('campaign', Buffer.from('# md\n\ntext'));
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: INDEXING_BUSY_MESSAGE });
    expect(res.headers['retry-after']).toBe('60');
    expect(svc.markdownExtractor.processUpload).not.toHaveBeenCalled();
    await tick();
    expect(tempFiles()).toEqual([]);
    release();
    await holder;
  });

  it("campaign-scope manual vectorize while campaignIndexSlot is held: 503 { error: 'Indexing is busy, try again later' }, Retry-After '60'; getChunks 0 calls; row status unchanged", async () => {
    const id = '55555555-5555-4555-8555-555555555555';
    seedDoc('campaign', id);
    let release!: () => void;
    const holder = campaignIndexSlot.tryRun(() => new Promise<void>((r) => { release = r; }));
    const res = await vectorizeReq(id);
    expect(res.status).toBe(503);
    expect(res.headers['retry-after']).toBe('60');
    expect(svc.pdfExtractor.getChunks).not.toHaveBeenCalled();
    expect((db.getDatabase().prepare('SELECT status FROM documents WHERE id = ?').get(id) as { status: string }).status).toBe('ready');
    release();
    await holder;
  });

  it("a 9 MiB (9437184 bytes) campaign-scope upload answers 413 { error: 'Markdown file too large to index' } before any read (processUpload 0 calls, fs.readFile 0 calls on the temp path), temp file absent, no slot acquired", async () => {
    const tryRun = vi.spyOn(campaignIndexSlot, 'tryRun');
    const readSpy = vi.spyOn(fs.promises, 'readFile');
    const res = await uploadReq('campaign', Buffer.alloc(9_437_184, 0x62));
    expect(res.status).toBe(413);
    expect(res.body.error).toBe(MD_TOO_LARGE_MESSAGE);
    expect(svc.markdownExtractor.processUpload).not.toHaveBeenCalled();
    expect(readSpy.mock.calls.filter((c) => String(c[0]).startsWith(UPLOAD_DIR))).toHaveLength(0);
    expect(tryRun).not.toHaveBeenCalled();
    await tick();
    expect(tempFiles()).toEqual([]);
  }, 30_000);

  it('an 8 MiB (8388608 bytes) campaign-scope upload is accepted (201) inside campaignIndexSlot', async () => {
    let holdersInside = -1;
    svc.markdownExtractor.processUpload.mockImplementationOnce(async (...args: unknown[]) => {
      holdersInside = campaignIndexSlot.holders;
      await fs.promises.unlink(args[3] as string).catch(() => undefined);
      return { document: { id: args[6] }, chunks: [] };
    });
    const res = await uploadReq('campaign', Buffer.alloc(8_388_608, 0x63));
    expect(res.status).toBe(201);
    expect(holdersInside).toBe(1);
    expect(campaignIndexSlot.holders).toBe(0);
  }, 30_000);

  it("campaign-scope manual vectorize of a row whose text_chunks content sums to 9828302 bytes (over ceil(8 MiB x 1024/874) = 9828301; iteration 10, architect fix 2) answers 413 { error: 'Markdown file too large to index' }; getChunks 0 calls; row unchanged", async () => {
    const id = '66666666-6666-4666-8666-666666666666';
    seedDoc('campaign', id, { chunkBytes: 9_828_302 });
    const res = await vectorizeReq(id);
    expect(res.status).toBe(413);
    expect(res.body.error).toBe(MD_TOO_LARGE_MESSAGE);
    expect(svc.pdfExtractor.getChunks).not.toHaveBeenCalled();
    expect((db.getDatabase().prepare('SELECT status FROM documents WHERE id = ?').get(id) as { status: string }).status).toBe('ready');
  });

  it('campaign-scope upload and vectorize never call indexingSlot.acquire or indexingSlot.run (spy: 0 calls)', async () => {
    const acquire = vi.spyOn(indexingSlot, 'acquire');
    const run = vi.spyOn(indexingSlot, 'run');
    const id = '77777777-7777-4777-8777-777777777777';
    seedDoc('campaign', id);
    expect((await uploadReq('campaign', Buffer.from('# md\n\ntext'))).status).toBe(201);
    expect((await vectorizeReq(id)).status).toBe(200);
    expect(acquire).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('a sourcebook import queued on indexingSlot behind a global job is granted as soon as that job releases, while a campaign upload holds campaignIndexSlot; the indexingSlot queue length never counts a campaign request', async () => {
    let releaseCampaign!: () => void;
    const campaignHolder = campaignIndexSlot.tryRun(() => new Promise<void>((r) => { releaseCampaign = r; }));
    const held = await indexingSlot.acquire();
    let granted = false;
    const queued = indexingSlot.run(async () => { granted = true; }, { waitMs: INDEXING_SLOT_WAIT_MS });
    await tick(20);
    expect(indexingSlot.queueLength).toBe(1);
    expect(granted).toBe(false);
    if (held.status === 'ok') held.permit.release();
    await queued;
    expect(granted).toBe(true);
    expect(indexingSlot.queueLength).toBe(0);
    releaseCampaign();
    await campaignHolder;
  });

  it('global-scope upload waiting 29999 ms (fake timers) is still queued; a background fresh import still waits past 30001 ms (2 h cap)', async () => {
    const held = await indexingSlot.acquire();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = uploadReq('global', Buffer.from('# md\n\ntext'));
    await untilImmediate(() => indexingSlot.queueLength > 0);
    let background: unknown = null;
    const bg = indexingSlot.run(async () => 'bg', { waitMs: INDEXING_SLOT_WAIT_MS }).then((r) => { background = r; return r; });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(indexingSlot.queueLength).toBe(2);
    await vi.advanceTimersByTimeAsync(2);
    expect(indexingSlot.queueLength).toBe(1);
    expect(background).toBeNull();
    vi.useRealTimers();
    const res = await pending;
    expect(res.status).toBe(503);
    if (held.status === 'ok') held.permit.release();
    expect((await bg).status).toBe('ok');
  });

  it('manual vectorize (both scopes): the row deleted while waiting for the slot -> 404 after the acquire; getChunks 0 calls; slot released (holder count 0)', async () => {
    const id = '88888888-8888-4888-8888-888888888888';
    seedDoc('global', id);
    const held = await indexingSlot.acquire();
    const pending = vectorizeReq(id);
    await tick(50);
    db.getDatabase().prepare('DELETE FROM documents WHERE id = ?').run(id);
    if (held.status === 'ok') held.permit.release();
    const res = await pending;
    expect(res.status).toBe(404);
    expect(svc.pdfExtractor.getChunks).not.toHaveBeenCalled();
    expect(indexingSlot.holders).toBe(0);
    // campaign scope: the row vanishes between the first read and the tryRun grant
    const cid = '99999999-9999-4999-8999-999999999999';
    svc.pdfExtractor.getDocument.mockImplementationOnce(async () => ({ id: cid, scope: 'campaign', campaign_id: CAMPAIGN, filename: 'doc.md' }));
    const res3 = await vectorizeReq(cid);
    expect(res3.status).toBe(404);
    expect(campaignIndexSlot.holders).toBe(0);
  });

  it('upload order: an unauthenticated global-scope upload of 10 MiB answers 401, temp file unlinked, no slot acquired', async () => {
    process.env.ADMIN_TOKEN = TEST_TOKEN;
    const acquire = vi.spyOn(indexingSlot, 'acquire');
    const res = await uploadReq('global', Buffer.alloc(10 * 1024 * 1024, 0x64));
    expect(res.status).toBe(401);
    expect(acquire).not.toHaveBeenCalled();
    await tick();
    expect(tempFiles()).toEqual([]);
  }, 30_000);

  it("upload order: an invalid campaign_id with a 9 MiB file answers 400 'Invalid campaign_id format' (validation before the size check), temp file unlinked", async () => {
    const res = await uploadReq('campaign', Buffer.alloc(9 * 1024 * 1024, 0x65), { campaign_id: 'not-a-uuid' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Invalid campaign_id format');
    await tick();
    expect(tempFiles()).toEqual([]);
  }, 30_000);

  it('upload order: a 413 never acquires indexingSlot or campaignIndexSlot, and a 503 never runs isIngestingName, rejectIfDeletingName or beginIngest', async () => {
    const acquire = vi.spyOn(indexingSlot, 'acquire');
    const tryRun = vi.spyOn(campaignIndexSlot, 'tryRun');
    hooks.statSize = (p) => (p.startsWith(UPLOAD_DIR) ? MAX_INDEX_MD_BYTES + 1 : null);
    expect((await uploadReq('global', Buffer.from('# x'))).status).toBe(413);
    expect((await uploadReq('campaign', Buffer.from('# x'))).status).toBe(413);
    expect(acquire).not.toHaveBeenCalled();
    expect(tryRun).not.toHaveBeenCalled();
    hooks.statSize = null;
    // a 503 (gate full) runs no guard and takes no claim
    ragUploadGate.tryEnter({ admin: false });
    ragUploadGate.tryEnter({ admin: false });
    const res = await uploadReq('global', Buffer.from('# x'));
    expect(res.status).toBe(503);
    expect(isIngestingName('guard-book')).toBe(false);
    expect(svc.markdownExtractor.processUpload).not.toHaveBeenCalled();
    ragUploadGate._reset();
  });

  it('a 33554433-byte upload (either scope) is stopped by multer LIMIT_FILE_SIZE (413) before the route handler runs; the multer limit is 33554432 for both scopes (iteration 10, O21)', async () => {
    const big = Buffer.alloc(MAX_INDEX_MD_BYTES + 1, 0x66);
    for (const scope of ['global', 'campaign'] as const) {
      const res = await uploadReq(scope, big);
      expect(res.status).toBe(413);
      expect(res.body.error).toBe('File too large');
    }
    expect(svc.markdownExtractor.processUpload).not.toHaveBeenCalled();
    expect(RAG_UPLOAD_FILE_LIMIT).toBe(33_554_432);
  }, 60_000);
});

describe('iteration-10 upload gate and chunk-bytes vectorize check (#273 P5, O23, F9-1, architect iteration 9 fix 2)', () => {
  it("with two POST /api/rag/upload requests held open (bodies not finished), a third concurrent upload (campaign scope) answers 503 { error: 'Too many uploads in progress, try again later' } with Retry-After '60' before multer writes: multer storage _handleFile 0 calls, the temp-uploads file count unchanged", async () => {
    const a = openHeldUpload();
    const b = openHeldUpload();
    await a.headersSent;
    await b.headersSent;
    // The tempFiles() term means multer has set file.path for each held upload, so its abort cleanup removes them (#373).
    await waitFor(() => ragUploadGate.publicInFlight === 2 && ragUploadGate.adminInFlight === 0 && tempFiles().length === 2);
    expect(ragUploadGate.publicInFlight).toBe(2);
    const before = tempFiles().length;
    const res = await uploadReq('campaign', Buffer.from('# third'));
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: TOO_MANY_UPLOADS_MESSAGE });
    expect(res.headers['retry-after']).toBe('60');
    expect(tempFiles().length).toBe(before);
    expect(svc.markdownExtractor.processUpload).not.toHaveBeenCalled();
    a.close();
    b.close();
    await waitFor(() => ragUploadGate.publicInFlight === 0 && ragUploadGate.adminInFlight === 0 && tempFiles().length === 0);
  });

  it('the third concurrent upload in global scope gets the same 503 before auth runs (no 401), and nothing is written', async () => {
    process.env.ADMIN_TOKEN = TEST_TOKEN;
    const a = openHeldUpload();
    const b = openHeldUpload();
    await a.headersSent;
    await b.headersSent;
    await waitFor(() => ragUploadGate.publicInFlight === 2 && ragUploadGate.adminInFlight === 0 && tempFiles().length === 2);
    const before = tempFiles().length;
    const res = await uploadReq('global', Buffer.from('# third'));
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: TOO_MANY_UPLOADS_MESSAGE });
    expect(tempFiles().length).toBe(before);
    expect(svc.markdownExtractor.processUpload).not.toHaveBeenCalled();
    a.close();
    b.close();
    await waitFor(() => ragUploadGate.publicInFlight === 0 && ragUploadGate.adminInFlight === 0 && tempFiles().length === 0);
  });

  it("the gate is released exactly once per admitted request: a response emitting 'finish' then 'close' lowers the in-flight count by 1; a client abort ('close' only) lowers it by 1; the count is 0 after both requests end and a new upload is admitted", async () => {
    const res = await uploadReq('campaign', Buffer.from('# ok'));
    expect(res.status).toBe(201);
    await waitFor(() => ragUploadGate.publicInFlight === 0);
    expect(ragUploadGate.publicInFlight).toBe(0);
    const a = openHeldUpload();
    await a.headersSent;
    await waitFor(() => ragUploadGate.publicInFlight === 1 && tempFiles().length === 1);
    expect(ragUploadGate.publicInFlight).toBe(1);
    a.close();
    await waitFor(() => ragUploadGate.publicInFlight === 0 && tempFiles().length === 0);
    expect(ragUploadGate.publicInFlight).toBe(0);
    expect((await uploadReq('campaign', Buffer.from('# again'))).status).toBe(201);
    // the release itself is once-only
    const fakeRes = fakeResponse(false);
    const fakeReq = { headers: {}, destroy: vi.fn() } as unknown as express.Request;
    let nextCalled = 0;
    ragUploadGate_(fakeReq, fakeRes, () => { nextCalled++; });
    expect(nextCalled).toBe(1);
    expect(ragUploadGate.publicInFlight).toBe(1);
    fakeRes.emit('finish');
    fakeRes.emit('close');
    expect(ragUploadGate.publicInFlight).toBe(0);
  });

  it('RAG_UPLOAD_BODY_TIMEOUT_MS: a body still incomplete at 120001 ms (fake timers) is destroyed, its partial temp file is absent, processUpload 0 calls and the in-flight count is 0; a body completed at 119999 ms is processed normally', async () => {
    expect(RAG_UPLOAD_BODY_TIMEOUT_MS).toBe(120_000);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const held = openHeldUpload();
    await held.headersSent;
    await untilImmediate(() => ragUploadGate.publicInFlight === 1);
    await vi.advanceTimersByTimeAsync(119_999);
    expect(ragUploadGate.publicInFlight).toBe(1);
    await vi.advanceTimersByTimeAsync(2);
    vi.useRealTimers();
    // req.destroy() tears the socket down; the response 'close' releases the gate
    await untilImmediate(() => ragUploadGate.publicInFlight === 0);
    held.close();
    await tick(50);
    expect(ragUploadGate.publicInFlight).toBe(0);
    expect(svc.markdownExtractor.processUpload).not.toHaveBeenCalled();
    expect(tempFiles()).toEqual([]);
    expect((await uploadReq('campaign', Buffer.from('# in time'))).status).toBe(201);
  });

  it('campaign-scope manual vectorize of a row with 7864320 bytes (7.5 MiB) of chunk content is accepted (vectorizeDocument called once)', async () => {
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    seedDoc('campaign', id, { chunkBytes: 7_864_320 });
    expect((await vectorizeReq(id)).status).toBe(200);
    expect(svc.vectorService.vectorizeDocument).toHaveBeenCalledTimes(1);
  });

  it('campaign-scope manual vectorize at exactly 9828301 chunk bytes is accepted; at 9828302 it answers 413', async () => {
    expect(MAX_CAMPAIGN_CHUNK_BYTES).toBe(9_828_301);
    const ok = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    seedDoc('campaign', ok, { chunkBytes: 9_828_301 });
    expect((await vectorizeReq(ok)).status).toBe(200);
    const over = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    seedDoc('campaign', over, { chunkBytes: 9_828_302 });
    expect((await vectorizeReq(over)).status).toBe(413);
  });

  it("global-scope manual vectorize of a row whose chunk content sums to 39313203 bytes (over ceil(32 MiB x 1024/874) = 39313202) answers 413 { error: 'Markdown file too large to index' }; getChunks 0 calls; 39313202 is accepted", async () => {
    expect(MAX_INDEX_CHUNK_BYTES).toBe(39_313_202);
    const over = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    seedDoc('global', over, { chunkBytes: 39_313_203 });
    const res = await vectorizeReq(over);
    expect(res.status).toBe(413);
    expect(res.body.error).toBe(MD_TOO_LARGE_MESSAGE);
    expect(svc.pdfExtractor.getChunks).not.toHaveBeenCalled();
    db.getDatabase().prepare('DELETE FROM text_chunks').run();
    db.getDatabase().prepare('DELETE FROM documents').run();
    const ok = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    seedDoc('global', ok, { chunkBytes: 39_313_202 });
    expect((await vectorizeReq(ok)).status).toBe(200);
  }, 60_000);

  it('the vectorize check ignores file_size_bytes: a campaign row with file_size_bytes 52428800 (a legacy PDF size) and 1048576 bytes of chunks is accepted; a row with file_size_bytes 1 and 9828302 chunk bytes answers 413', async () => {
    const legacy = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    seedDoc('campaign', legacy, { chunkBytes: 1_048_576, fileSize: 52_428_800 });
    expect((await vectorizeReq(legacy)).status).toBe(200);
    const tiny = '12121212-1212-4121-8121-121212121212';
    seedDoc('campaign', tiny, { chunkBytes: 9_828_302, fileSize: 1 });
    expect((await vectorizeReq(tiny)).status).toBe(413);
  });

  it('the chunk bytes are measured as UTF-8 (length(CAST(content AS BLOB))): a row of 3000000 three-byte characters (9000000 bytes) is accepted for campaign scope and one of 3300000 (9900000 bytes) answers 413', async () => {
    const ok = '13131313-1313-4131-8131-131313131313';
    seedDoc('campaign', ok, { chunkText: '€'.repeat(3_000_000) });
    expect((await vectorizeReq(ok)).status).toBe(200);
    const over = '14141414-1414-4141-8141-141414141414';
    seedDoc('campaign', over, { chunkText: '€'.repeat(3_300_000) });
    expect((await vectorizeReq(over)).status).toBe(413);
  }, 60_000);
});

describe('iteration-11 upload gate position, admin pool and timer release (#273 P5, O26, F10-1, F10-3, architect iteration-10 notes 1-2)', () => {
  it("the POST /api/rag/upload route stack is uploadRateLimit, then ragUploadGate, then upload.single('document') (gate index = rate limit index + 1 = multer index - 1)", () => {
    const layer = (ragRoutes as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Function; name: string }> } }> })
      .stack.find((l) => l.route?.path === '/upload' && l.route.methods.post)!;
    const names = layer.route!.stack.map((l) => l.name);
    const gate = names.indexOf('ragUploadGate_');
    const multer = names.indexOf('multerMiddleware');
    expect(gate).toBe(1);
    expect(multer).toBe(gate + 1);
    expect(layer.route!.stack[0].handle).not.toBe(ragUploadGate_);
  });

  it('with ADMIN_TOKEN set and the public pool full (2 uploads held open), an upload with the valid Bearer header is admitted (admin slot) and multer stores its file', async () => {
    process.env.ADMIN_TOKEN = TEST_TOKEN;
    const a = openHeldUpload();
    const b = openHeldUpload();
    await a.headersSent;
    await b.headersSent;
    await waitFor(() => ragUploadGate.publicInFlight === 2 && ragUploadGate.adminInFlight === 0 && tempFiles().length === 2);
    expect(ragUploadGate.publicInFlight).toBe(2);
    const res = await uploadReq('global', Buffer.from('# admin'), {}, TEST_TOKEN);
    expect(res.status).toBe(201);
    expect(svc.markdownExtractor.processUpload).toHaveBeenCalledTimes(1);
    a.close();
    b.close();
    await waitFor(() => ragUploadGate.publicInFlight === 0 && ragUploadGate.adminInFlight === 0 && tempFiles().length === 0);
  });

  it("with ADMIN_TOKEN set, the admin slot held and the public pool full, a second valid-token upload answers 503 { error: 'Too many uploads in progress, try again later' } with Retry-After '60'", async () => {
    process.env.ADMIN_TOKEN = TEST_TOKEN;
    const a = openHeldUpload();
    const b = openHeldUpload();
    const admin = openHeldUpload({ scope: 'global', bearer: TEST_TOKEN });
    await a.headersSent;
    await b.headersSent;
    await admin.headersSent;
    await waitFor(() => ragUploadGate.publicInFlight === 2 && ragUploadGate.adminInFlight === 1 && tempFiles().length === 3);
    expect(ragUploadGate.adminInFlight).toBe(1);
    const res = await uploadReq('global', Buffer.from('# admin 2'), {}, TEST_TOKEN);
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: TOO_MANY_UPLOADS_MESSAGE });
    expect(res.headers['retry-after']).toBe('60');
    a.close(); b.close(); admin.close();
    await waitFor(() => ragUploadGate.publicInFlight === 0 && ragUploadGate.adminInFlight === 0 && tempFiles().length === 0);
  });

  it('an upload with an invalid or absent Bearer header uses the public pool and is never answered 401 by the gate (a global-scope one still gets 401 from the route after multer)', async () => {
    process.env.ADMIN_TOKEN = TEST_TOKEN;
    let adminAtGate = -1;
    let publicAtGate = -1;
    const origTry = ragUploadGate.tryEnter.bind(ragUploadGate);
    vi.spyOn(ragUploadGate, 'tryEnter').mockImplementation((o) => { const r = origTry(o); adminAtGate = ragUploadGate.adminInFlight; publicAtGate = ragUploadGate.publicInFlight; return r; });
    const res = await uploadReq('global', Buffer.from('# wrong value'), {}, 'wrong');
    expect(res.status).toBe(401);
    expect(adminAtGate).toBe(0);
    expect(publicAtGate).toBe(1);
    const res2 = await uploadReq('campaign', Buffer.from('# no header'));
    expect(res2.status).toBe(201);
  });

  it('with ADMIN_TOKEN unset, a request carrying any Bearer header uses the public pool; a third concurrent upload answers 503', async () => {
    process.env.ADMIN_TOKEN = '';
    const a = openHeldUpload({ scope: 'campaign', bearer: 'anything' });
    const b = openHeldUpload({ scope: 'campaign', bearer: 'anything' });
    await a.headersSent;
    await b.headersSent;
    await waitFor(() => ragUploadGate.publicInFlight === 2 && ragUploadGate.adminInFlight === 0 && tempFiles().length === 2);
    expect(ragUploadGate.adminInFlight).toBe(0);
    expect(ragUploadGate.publicInFlight).toBe(MAX_RAG_UPLOADS_IN_FLIGHT);
    const res = await uploadReq('campaign', Buffer.from('# third'), {}, 'anything');
    expect(res.status).toBe(503);
    a.close(); b.close();
    await waitFor(() => ragUploadGate.publicInFlight === 0 && ragUploadGate.adminInFlight === 0 && tempFiles().length === 0);
  });

  it('a 33554433-byte upload answers 413 (LIMIT_FILE_SIZE) and at 120001 ms (fake timers) req.destroy is called 0 times, no socket is destroyed and the body timer has been cleared by the release', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const destroySpy = vi.spyOn(http.IncomingMessage.prototype, 'destroy');
    const res = await uploadReq('campaign', Buffer.alloc(MAX_INDEX_MD_BYTES + 1, 0x67));
    expect(res.status).toBe(413);
    await new Promise((r) => setImmediate(r));
    expect(vi.getTimerCount()).toBe(0);
    const destroysBeforeTimer = destroySpy.mock.calls.length; // multer/http teardown of the refused body
    await vi.advanceTimersByTimeAsync(120_001);
    expect(destroySpy.mock.calls.length).toBe(destroysBeforeTimer);
    vi.useRealTimers();
  }, 60_000);

  it('the body timer never destroys once released is true or res.headersSent is true (req.destroy 0 calls at 120001 ms in both cases)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const mk = (headersSent: boolean) => ({
      req: { headers: {}, destroy: vi.fn() } as unknown as express.Request & { destroy: ReturnType<typeof vi.fn> },
      res: fakeResponse(headersSent),
    });
    const a = mk(false);
    ragUploadGate_(a.req, a.res, () => undefined);
    a.res.emit('finish');
    await vi.advanceTimersByTimeAsync(120_001);
    expect(a.req.destroy).not.toHaveBeenCalled();
    const b = mk(true);
    ragUploadGate_(b.req, b.res, () => undefined);
    await vi.advanceTimersByTimeAsync(120_001);
    expect(b.req.destroy).not.toHaveBeenCalled();
    b.res.emit('close');
    const c = mk(false);
    ragUploadGate_(c.req, c.res, () => undefined);
    await vi.advanceTimersByTimeAsync(120_001);
    expect(c.req.destroy).toHaveBeenCalledTimes(1);
    c.res.emit('close');
    expect(ragUploadGate.publicInFlight).toBe(0);
  });
});

describe('#373 deterministic upload cleanup and gate reset', () => {
  it('an error response (409, global scope, source_name ingesting) is written only after the temp file unlink settles', async () => {
    const order: string[] = [];
    let releaseUnlink!: () => void;
    const held = new Promise<void>((r) => { releaseUnlink = r; });
    const realUnlink = fsp.unlink.bind(fsp);
    const spy = vi.spyOn(fsp, 'unlink').mockImplementation(async (p) => {
      await held;
      await realUnlink(p);
      order.push('unlink');
    });
    beginIngest('other-row', 'guard-book');
    try {
      const pending = uploadReq('global', Buffer.from('# md\n\ntext')).then((res) => { order.push('response'); return res; });
      await waitFor(() => spy.mock.calls.length > 0);
      // Expected (plan Phase 1): the answer cannot overtake the held unlink; give it 500 ms to try.
      await Promise.race([pending, new Promise((r) => setTimeout(r, 500))]);
      releaseUnlink();
      const res = await pending;
      expect(res.status).toBe(409);
      expect(order).toEqual(['unlink', 'response']);
      expect(tempFiles()).toEqual([]);
    } finally {
      releaseUnlink();
      endIngest('other-row');
    }
  });

  it('a gate release from before _reset() does not change the counters after it', () => {
    const stale = ragUploadGate.tryEnter({ admin: false });
    expect(stale).not.toBeNull();
    ragUploadGate._reset();
    stale!();
    expect(ragUploadGate.publicInFlight).toBe(0);
    // MAX_RAG_UPLOADS_IN_FLIGHT is 2: two entries are admitted, the third is refused.
    expect(ragUploadGate.tryEnter({ admin: false })).not.toBeNull();
    expect(ragUploadGate.tryEnter({ admin: false })).not.toBeNull();
    expect(ragUploadGate.tryEnter({ admin: false })).toBeNull();
    ragUploadGate._reset();
  });
});

// #395 item 9b: campaign-scope upload and manual vectorize claim their row id; a campaign DELETE refuses while the id is
// ingesting and holds a delete claim that a campaign vectorize refuses. Master baseline (measured before the change):
// DELETE mid-upload answered 204, and a vectorize during or after a campaign DELETE re-added vectors.
describe('campaign document claims (#395)', () => {
  const deleteReq = (id: string) => request(app).delete(`/api/rag/documents/${id}`).then((res) => res);
  const rowExists = (id: string) => db.getDatabase().prepare('SELECT 1 FROM documents WHERE id = ?').get(id) !== undefined;

  /** A campaign upload whose processUpload inserts its row, then waits until released. */
  function gatedUpload() {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let docId = '';
    svc.markdownExtractor.processUpload.mockImplementationOnce(async (...args: unknown[]) => {
      docId = args[6] as string;
      seedDoc('campaign', docId);
      await fs.promises.unlink(args[3] as string).catch(() => undefined);
      await gate;
      return { document: { id: docId }, chunks: [{ id: 'c' }] };
    });
    const pending = uploadReq('campaign', Buffer.from('# md\n\ntext'));
    return { pending, release, id: () => docId };
  }

  it('DELETE of a campaign document whose upload is still running answers 409; after the upload it answers 204', async () => {
    const up = gatedUpload();
    await waitFor(() => up.id() !== '');
    const mid = await deleteReq(up.id());
    expect(mid.status).toBe(409);
    expect(mid.body).toEqual({ error: DOCUMENT_INGEST_IN_PROGRESS_ERROR });
    expect(svc.vectorService.removeDocument).not.toHaveBeenCalled();
    expect(rowExists(up.id())).toBe(true);
    up.release();
    expect((await up.pending).status).toBe(201);
    expect((await deleteReq(up.id())).status).toBe(204);
    expect(rowExists(up.id())).toBe(false);
  });

  it('a campaign vectorize during a campaign DELETE answers 409 and never vectorizes', async () => {
    const id = '66666666-6666-4666-8666-666666666666';
    seedDoc('campaign', id);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    svc.vectorService.removeDocument.mockImplementationOnce(async () => { await gate; });
    const del = deleteReq(id);
    await waitFor(() => svc.vectorService.removeDocument.mock.calls.length > 0);
    const vec = await vectorizeReq(id);
    expect(vec.status).toBe(409);
    expect(vec.body).toEqual({ error: DOCUMENT_DELETING_ERROR });
    expect(svc.vectorService.vectorizeDocument).not.toHaveBeenCalled();
    release();
    expect((await del).status).toBe(204);
  });

  it('a campaign DELETE that finishes while a vectorize reads its chunks: the vectorize answers 404 and adds no vectors', async () => {
    const id = '77777777-7777-4777-8777-777777777777';
    seedDoc('campaign', id);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    svc.pdfExtractor.getChunks.mockImplementationOnce(async (docId: string) => {
      const rows = db.getDatabase().prepare('SELECT * FROM text_chunks WHERE document_id = ?').all(docId);
      await gate;
      return rows;
    });
    const vec = vectorizeReq(id);
    await waitFor(() => svc.pdfExtractor.getChunks.mock.calls.length > 0);
    expect((await deleteReq(id)).status).toBe(204);
    release();
    const res = await vec;
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Document not found' });
    expect(svc.vectorService.vectorizeDocument).not.toHaveBeenCalled();
  });

  it('(guard) a refused vectorize never releases the upload\'s claim', async () => {
    const up = gatedUpload();
    await waitFor(() => up.id() !== '');
    const id = up.id();
    const vec = await vectorizeReq(id);
    expect([409, 503]).toContain(vec.status);
    expect(isIngesting(id)).toBe(true);
    expect((await deleteReq(id)).status).toBe(409);
    up.release();
    expect((await up.pending).status).toBe(201);
    expect(isIngesting(id)).toBe(false);
  });

  it('(guard) an upload that throws releases its claim', async () => {
    let docId = '';
    svc.markdownExtractor.processUpload.mockImplementationOnce(async (...args: unknown[]) => {
      docId = args[6] as string;
      await fs.promises.unlink(args[3] as string).catch(() => undefined);
      throw new Error('boom');
    });
    const res = await uploadReq('campaign', Buffer.from('# md\n\ntext'));
    expect(res.status).toBe(500);
    expect(docId).not.toBe('');
    expect(isIngesting(docId)).toBe(false);
  });
});

