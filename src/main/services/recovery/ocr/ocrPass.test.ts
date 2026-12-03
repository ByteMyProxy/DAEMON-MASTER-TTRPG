// #335 (plan .omc/02_plans/resolved/issue-335.md Phases 3 and 5, D1, D7, E2, C6): the OCR pass with a real SQLite
// store and an injected `runChild` (no child process), and startup Phase O. Synthetic [EXAMPLE] data only.
import fs from 'fs';
import path from 'path';
import { DatabaseService } from '../../database/sqlite.js';
import { beginIngest, deleteBlocker, endIngest, isIngesting, isIngestingName } from '../../../utils/extractionGuard.js';
import { OcrRunBudget } from './budget.js';
import { runOcrChild, type OcrRequest } from './ocr.child.js';
import { ocrMappings, upsertOcrRegion, upsertOcrResult } from './ocrStore.js';
import { runOcrPass, runPhaseO, scheduleOcrPass, type OcrChildRun, type OcrPassRegion } from './ocrPass.js';
import type { OcrReply, OcrResult } from './reply.js';
import { OCR_ENGINE_KEY } from './version.js';

const DIR = path.join(process.env.DATA_DIR!, 'ocr-pass-test');
const K = OCR_ENGINE_KEY;
const SHA = 'f'.repeat(64);
const hex = (c: string): string => c.repeat(64);
const cropOf = (regionId: string): string => (regionId[0] === '9' ? '8' : '9').repeat(63) + regionId[0];
let svc: DatabaseService;
let n = 0;

beforeEach(() => {
  fs.mkdirSync(DIR, { recursive: true });
  svc = new DatabaseService(path.join(DIR, `db-${n++}.sqlite`));
});
afterEach(() => {
  svc.close();
  vi.restoreAllMocks();
});

const deps = () => ({ db: svc, log: () => {} });

function region(c: string, page = 1, ordinal = 0): OcrPassRegion {
  return { id: hex(c), page, ordinal, bbox: [0, 0, 720, 360], cls: 'unknown', outcome: 'no_text' };
}

const textResult = (id: string): OcrResult => ({ id, verdict: 'candidate', rule: 'ruled', cropHash: cropOf(id), confidence: 90, text: 'Item Cost Mass\nAlpha 10 2' });

/** A reply for `req`: the first `maxEngineRuns` regions with text, the rest capped. */
function textReply(req: OcrRequest): OcrReply {
  const results = req.regions.map((r, i) => (i < req.maxEngineRuns ? textResult(r.id) : { id: r.id, verdict: 'capped' as const, rule: 'capped', cropHash: cropOf(r.id) }));
  return { status: 'ok', engineRuns: Math.min(req.maxEngineRuns, req.regions.length), results, unprocessed: [] };
}

const pass = (regions: OcrPassRegion[], runChild: OcrChildRun, extra: Record<string, unknown> = {}) =>
  runOcrPass(deps(), { pdfSha: SHA, pdfPath: '/tmp/example.pdf', regions, runChild, deadlineAt: Date.now() + 60_000, ...extra });

describe('runOcrPass budgets and bisection (D1)', () => {
  it('D1 (b) runOcrPass (Phase 3, ocrPass.test.ts): cap 2; batch 1 [a, b, c] gets maxEngineRuns 2, replies a, b with text and c capped; batch 2 [d, e] is never dispatched (runChild called once), d and e unmapped, c mapped capped', async () => {
    const runChild = vi.fn(async (req: OcrRequest) => textReply(req));
    const s = await pass(['a', 'b', 'c', 'd', 'e'].map((c, i) => region(c, 1, i)), runChild, { cap: 2, batchCount: 3 });
    expect(runChild).toHaveBeenCalledTimes(1);
    expect(runChild.mock.calls[0][0].maxEngineRuns).toBe(2);
    const m = ocrMappings(svc.getDatabase(), SHA, K);
    expect(m.get(hex('a'))?.verdict).toBe('candidate');
    expect(m.get(hex('b'))?.verdict).toBe('candidate');
    expect(m.get(hex('c'))?.verdict).toBe('capped');
    expect(m.has(hex('d'))).toBe(false);
    expect(m.has(hex('e'))).toBe(false);
    expect(s.accepted).toBe(2);
  });

  it('D1 (b): with a grant of 0, a known candidate (mapping without a results row) is mapped capped; an unrendered region stays unmapped', async () => {
    upsertOcrRegion(svc.getDatabase(), { pdfSha: SHA, regionId: hex('d'), engineKey: K, verdict: 'candidate', rule: 'ruled', cropHash: cropOf(hex('d')), attempts: 0 });
    const runChild = vi.fn(async (req: OcrRequest) => textReply(req));
    await pass([region('a', 1, 0), region('d', 1, 1), region('e', 1, 2)], runChild, { cap: 1, batchCount: 1 });
    expect(runChild).toHaveBeenCalledTimes(1);
    const m = ocrMappings(svc.getDatabase(), SHA, K);
    expect(m.get(hex('d'))?.verdict).toBe('capped');
    expect(m.has(hex('e'))).toBe(false);
  });

  it('D1 (c) runOcrPass (Phase 3, ocrPass.test.ts): cap 8; batch [a, b, c, d] crashes, its halves are re-dispatched; reserve calls [4, 2, 2], maxEngineRuns sent [4, 2, 2], remaining 0, runChild called 3 times', async () => {
    const reserve = vi.spyOn(OcrRunBudget.prototype, 'reserve');
    let calls = 0;
    const runChild = vi.fn(async (req: OcrRequest) => (calls++ === 0 ? { status: 'partial' as const, reason: 'crash' as const } : textReply(req)));
    await pass(['a', 'b', 'c', 'd'].map((c, i) => region(c, 1, i)), runChild, { cap: 8 });
    expect(reserve.mock.calls.map((c) => c[0])).toEqual([4, 2, 2]);
    expect(runChild.mock.calls.map((c) => c[0].maxEngineRuns)).toEqual([4, 2, 2]);
    expect((reserve.mock.contexts[0] as OcrRunBudget).remaining).toBe(0);
    expect(runChild).toHaveBeenCalledTimes(3);
  });

  it('a single region that keeps crashing is charged one attempt per pass and is failed at OCR_MAX_ATTEMPTS (2), then never selected', async () => {
    const runChild = vi.fn(async () => ({ status: 'partial' as const, reason: 'timeout' as const }));
    await pass([region('a')], runChild, { cap: 8 });
    expect(ocrMappings(svc.getDatabase(), SHA, K).get(hex('a'))).toMatchObject({ verdict: 'failed', attempts: 1 });
    await pass([region('a')], runChild, { cap: 8 });
    expect(ocrMappings(svc.getDatabase(), SHA, K).get(hex('a'))).toMatchObject({ verdict: 'failed', attempts: 2 });
    await pass([region('a')], runChild, { cap: 8 });
    expect(runChild).toHaveBeenCalledTimes(2);
  });

  it('a protocol-failing reply (malformed shape) stores nothing, refunds nothing and is bisected like a crash', async () => {
    let calls = 0;
    const runChild = vi.fn(async (req: OcrRequest) => {
      if (calls++ === 0) return { status: 'ok', engineRuns: 0, results: {}, unprocessed: [] } as unknown as OcrReply;
      return textReply(req);
    });
    await pass([region('a', 1, 0), region('b', 1, 1)], runChild, { cap: 3 });
    // the first grant (2) is not refunded: 1 run left for the two halves
    expect(runChild.mock.calls.map((c) => [c[0].regions.length, c[0].maxEngineRuns])).toEqual([[2, 2], [1, 1]]);
    const results = (svc.getDatabase().prepare('SELECT COUNT(*) AS n FROM region_ocr_results').get() as { n: number }).n;
    expect(results).toBe(1);
  });

  it('a grant of 0 after a crash leaves the halves unsent (cap 1: text beyond the grant is a protocol failure)', async () => {
    const runChild = vi.fn(async (req: OcrRequest) =>
      ({ status: 'ok', engineRuns: 0, results: req.regions.map((r) => textResult(r.id)), unprocessed: [] }) as OcrReply);
    await pass([region('a', 1, 0), region('b', 1, 1)], runChild, { cap: 1 });
    expect(runChild).toHaveBeenCalledTimes(1);
    expect((svc.getDatabase().prepare('SELECT COUNT(*) AS n FROM region_ocr_results').get() as { n: number }).n).toBe(0);
    expect(ocrMappings(svc.getDatabase(), SHA, K).size).toBe(0);
  });

  it('cap 0 (the off switch): no child, no write', async () => {
    const runChild = vi.fn(async (req: OcrRequest) => textReply(req));
    await pass([region('a')], runChild, { cap: 0 });
    expect(runChild).not.toHaveBeenCalled();
    expect(ocrMappings(svc.getDatabase(), SHA, K).size).toBe(0);
  });

  it('live() false before the write: the reply is not stored and the pass stops', async () => {
    let alive = true;
    const runChild = vi.fn(async (req: OcrRequest) => {
      alive = false;
      return textReply(req);
    });
    const s = await pass([region('a', 1, 0), region('b', 1, 1)], runChild, { cap: 8, batchCount: 1, live: () => alive });
    expect(runChild).toHaveBeenCalledTimes(1);
    expect(s.stopped).toBe(true);
    expect(ocrMappings(svc.getDatabase(), SHA, K).size).toBe(0);
  });

  it('art, map-like and rejected results map without a stored text; unprocessed ids follow nextUnprocessedRow', async () => {
    const runChild = vi.fn(async (req: OcrRequest): Promise<OcrReply> => ({
      status: 'partial',
      engineRuns: 1,
      results: [
        { id: req.regions[0].id, verdict: 'art', rule: 'tones', cropHash: cropOf(req.regions[0].id) },
        { id: req.regions[1].id, verdict: 'map_like', rule: 'scattered', cropHash: cropOf(req.regions[1].id) },
        { id: req.regions[2].id, verdict: 'candidate', rule: 'text_rows', cropHash: cropOf(req.regions[2].id), confidence: 30, text: 'Alpha 10 2' },
      ],
      unprocessed: [req.regions[3].id],
    }));
    const s = await pass(['a', 'b', 'c', 'd'].map((c, i) => region(c, 1, i)), runChild, { cap: 8 });
    const m = ocrMappings(svc.getDatabase(), SHA, K);
    expect([m.get(hex('a'))?.verdict, m.get(hex('b'))?.verdict, m.get(hex('c'))?.verdict]).toEqual(['art', 'map_like', 'candidate']);
    expect(m.get(hex('d'))).toMatchObject({ verdict: 'capped', rule: 'unprocessed', attempts: 0 });
    expect(s.accepted).toBe(0);
    expect(svc.getDatabase().prepare('SELECT status, reason FROM region_ocr_results').get()).toEqual({ status: 'rejected', reason: 'ocr_low_confidence' });
  });
});

describe('E2: results row deleted between dispatch and reply', () => {
  it('E2 race (Phase 3, ocrPass.test.ts): region r1 sent with its crop hash H in skipHashes; the region_ocr_results row (H, K) is deleted between dispatch and reply; the reply returns r1 without text -> r1 stays unmapped, and the next pass selects r1', async () => {
    const db = svc.getDatabase();
    const H = cropOf(hex('1'));
    upsertOcrResult(db, { cropHash: H, engineKey: K, status: 'accepted', text: 'Alpha 10 2', confidence: 80, reason: null });
    const runChild = vi.fn(async (req: OcrRequest): Promise<OcrReply> => {
      expect(req.skipHashes).toContain(H);
      db.prepare('DELETE FROM region_ocr_results WHERE crop_hash = ?').run(H);
      return { status: 'ok', engineRuns: 0, results: [{ id: hex('1'), verdict: 'candidate', rule: 'ruled', cropHash: H }], unprocessed: [] };
    });
    await pass([region('1')], runChild, { cap: 8 });
    expect(ocrMappings(db, SHA, K).has(hex('1'))).toBe(false);
    const second = vi.fn(async (req: OcrRequest) => textReply(req));
    await pass([region('1')], second, { cap: 8 });
    expect(second).toHaveBeenCalledTimes(1);
    expect(second.mock.calls[0][0].regions.map((r) => r.id)).toEqual([hex('1')]);
  });
});

describe('scheduleOcrPass (D7)', () => {
  it('D7 scheduleOcrPass (Phase 3, ocrPass.test.ts): a Phase O pass with 3 batches; an import pass queued during its batch 1 runs before Phase O batch 2; runChild order [O1, I1]; Phase O writes nothing for batches 2-3 (unmapped)', async () => {
    const order: string[] = [];
    const IMPORT_SHA = 'e'.repeat(64);
    let importDone: Promise<unknown> | null = null;
    const importChild = vi.fn(async (req: OcrRequest) => {
      order.push('I1');
      return textReply(req);
    });
    const phaseOChild = vi.fn(async (req: OcrRequest) => {
      order.push(`O${order.filter((o) => o.startsWith('O')).length + 1}`);
      if (importDone === null) {
        importDone = scheduleOcrPass(deps(), { pdfSha: IMPORT_SHA, pdfPath: '/tmp/import.pdf', regions: [region('7')], runChild: importChild, deadlineAt: Date.now() + 60_000, cap: 8 });
      }
      return textReply(req);
    });
    const o = await scheduleOcrPass(deps(), {
      pdfSha: SHA, pdfPath: '/tmp/example.pdf', regions: [region('a', 1, 0), region('b', 1, 1), region('c', 1, 2)], runChild: phaseOChild,
      deadlineAt: Date.now() + 60_000, cap: 8, batchCount: 1,
    }, { priority: 'low' });
    await importDone;
    expect(order).toEqual(['O1', 'I1']);
    expect(o.stopped).toBe(true);
    const m = ocrMappings(svc.getDatabase(), SHA, K);
    expect(m.has(hex('a'))).toBe(true);
    expect(m.has(hex('b'))).toBe(false);
    expect(m.has(hex('c'))).toBe(false);
  });
});

describe('startup Phase O (C6)', () => {
  const PDF_DIR = path.join(DIR, 'pdfs');
  const store = { pdfPath: (sha: string) => path.join(PDF_DIR, `${sha}.pdf`), refcount: () => 0 };

  function addBook(id: string, name: string, sha: string): void {
    const db = svc.getDatabase();
    db.prepare(
      `INSERT INTO documents (id, scope, source_name, filename, file_hash, uploaded_at, status, pdf_source_hash)
       VALUES (?, 'global', ?, ?, 'x', '2026-12-03T00:00:00.000Z', 'ready', ?)`,
    ).run(id, name, `${name}.md`, sha);
    db.prepare(
      `INSERT INTO document_picture_regions (document_id, id, page, ordinal, bbox_json, class, outcome, placement, hidden_count, features_json, lines_json, recovery_version)
       VALUES (?, ?, 1, 0, '[0,0,720,360]', 'unknown', 'no_text', 'token', 0, '{}', '[]', 3)`,
    ).run(id, hex('1'));
    fs.mkdirSync(PDF_DIR, { recursive: true });
    fs.writeFileSync(store.pdfPath(sha), '%PDF-1.4 [EXAMPLE]');
  }

  it('caches OCR for a ready book with a kept PDF (claim-free) and maps the region', async () => {
    addBook('doc-1', 'example-book', SHA);
    const runChild = vi.fn(async (req: OcrRequest) => textReply(req));
    await runPhaseO({ ...deps(), pdfStore: store, runChild });
    expect(runChild).toHaveBeenCalledTimes(1);
    expect(runChild.mock.calls[0][0].pdfPath).toBe(store.pdfPath(SHA));
    expect(ocrMappings(svc.getDatabase(), SHA, K).get(hex('1'))?.verdict).toBe('candidate');
  });

  it('a book whose row is deleted mid-pass gets no further write', async () => {
    addBook('doc-1', 'example-book', SHA);
    const runChild = vi.fn(async (req: OcrRequest) => {
      svc.getDatabase().prepare('DELETE FROM documents WHERE id = ?').run('doc-1');
      return textReply(req);
    });
    await runPhaseO({ ...deps(), pdfStore: store, runChild });
    expect(runChild).toHaveBeenCalledTimes(1);
    expect(ocrMappings(svc.getDatabase(), SHA, K).size).toBe(0);
  });

  it('a busy name (ingest claim) is skipped: Phase O takes no claim and never blocks it', async () => {
    addBook('doc-1', 'example-book', SHA);
    const runChild = vi.fn(async (req: OcrRequest) => textReply(req));
    beginIngest('other-id', 'example-book');
    try {
      await runPhaseO({ ...deps(), pdfStore: store, runChild });
    } finally {
      endIngest('other-id');
    }
    expect(runChild).not.toHaveBeenCalled();
  });

  it('DELETE, re-extract and enable during Phase O are not refused with 409: no ingest claim and no delete blocker while a Phase O batch runs', async () => {
    addBook('doc-1', 'example-book', SHA);
    const seen: unknown[] = [];
    const runChild = vi.fn(async (req: OcrRequest) => {
      seen.push(isIngesting('doc-1'), isIngestingName('example-book'), deleteBlocker(svc, 'example-book', 'doc-1'));
      return textReply(req);
    });
    await runPhaseO({ ...deps(), pdfStore: store, runChild });
    expect(runChild).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([false, false, null]);
  });

  it('server startup: Phase L starts before Phase O, and Phase O is the last startup phase (nothing waits on it)', () => {
    const src = fs.readFileSync(path.resolve('src/main/server.ts'), 'utf8');
    const l = src.indexOf('await runPhaseL();');
    const o = src.indexOf('await runPhaseO(');
    expect(l).toBeGreaterThan(0);
    expect(o).toBeGreaterThan(l);
    const tail = src.slice(o, src.indexOf('\n};', o));
    expect(tail.match(/await /g)).toHaveLength(1);
  });

  it('OCR_MAX_REGIONS_PER_BOOK=0 -> no child spawned (spawnImpl spy)', async () => {
    addBook('doc-1', 'example-book', SHA);
    const spawnImpl = vi.fn();
    const runChild: OcrChildRun = (req) => runOcrChild(req, { spawnImpl: spawnImpl as never });
    const saved = process.env.OCR_MAX_REGIONS_PER_BOOK;
    process.env.OCR_MAX_REGIONS_PER_BOOK = '0';
    try {
      await runPhaseO({ ...deps(), pdfStore: store, runChild });
    } finally {
      if (saved === undefined) delete process.env.OCR_MAX_REGIONS_PER_BOOK;
      else process.env.OCR_MAX_REGIONS_PER_BOOK = saved;
    }
    expect(spawnImpl).not.toHaveBeenCalled();
    expect(ocrMappings(svc.getDatabase(), SHA, K).size).toBe(0);
  });
});
