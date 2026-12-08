// #50 Phase 2: expected values from .omc/02_plans/resolved/issue-50.md (Phase 2 Success Criteria, Security Success
// Criteria S1-S5) and the ralplan milestone (.omc/03_milestones/2026-11-25_issue-50-ralplan-review.md, required items
// 1-3). `runRenderChild` is mocked at the module boundary; the database is real SQLite in a temp dir.
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as mupdf from 'mupdf';
import { vi } from 'vitest';
import type { RenderRequest } from './render.child.js';

const child = vi.hoisted(() => ({
  impl: null as null | ((req: RenderRequest) => unknown),
  calls: [] as RenderRequest[],
}));
vi.mock('./render.child.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./render.child.js')>();
  return {
    ...actual,
    runRenderChild: vi.fn(async (req: RenderRequest) => {
      child.calls.push(JSON.parse(JSON.stringify(req)) as RenderRequest);
      return child.impl!(req);
    }),
  };
});

import { DatabaseService } from '../database/sqlite.js';
import { MAP_PASS_EXTRA_CHILDREN, MAP_RENDER_BATCH, MAP_RENDER_MAX_ATTEMPTS, MAP_RENDER_TIMEOUT_MS } from '../recovery/caps.js';
import { childSemaphore } from '../../utils/isolatedChild.js';
import { createPdfStore } from '../sourcebooks/pdfStore.js';
import { mapDir, mapPngPath } from './mapStore.js';
import { runMapPass, runPhaseM, scheduleMapPass, type MapPassDeps } from './mapPass.js';
import { MAP_RENDER_VERSION } from './version.js';

// ---------------------------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------------------------

const hex = (prefix: string, n: number): string => `${prefix}${n.toString(16).padStart(63, '0')}`;
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const rid = (n: number): string => hex('f', n + 1);

/** A real PNG (mupdf-encoded white pixmap) of w x h. */
function png(w = 10, h = 8): Buffer {
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], false);
  pix.clear(255);
  const out = Buffer.from(pix.asPNG());
  pix.destroy();
  return out;
}

let tmp: string;
let db: DatabaseService;
let deps: MapPassDeps;
let pdfDir: string;
let mapsRoot: string;
/** #437: the fixture pdfStore refcount (sha -> holders); empty means every sha is unreferenced. */
const refs = new Map<string, number>();

function raw() {
  return db.getDatabase();
}

let docSeq = 0;
function seedDoc(id: string, sha: string | null, status = 'ready'): void {
  docSeq++;
  raw().prepare(`INSERT INTO documents (id, scope, campaign_id, source_name, filename, file_hash, uploaded_at, status, pdf_source_hash)
    VALUES (?, 'global', NULL, ?, 'book.md', 'h', ?, ?, ?)`)
    .run(id, `src-${id}`, `2026-01-01T00:00:${String(docSeq % 60).padStart(2, '0')}.000Z`, status, sha);
  if (sha) fs.writeFileSync(path.join(pdfDir, `${sha}.pdf`), '%PDF-1.7 fixture');
}

function seedRegion(docId: string, regionId: string, page: number, opts: { ordinal?: number; cls?: string; lines?: string | null } = {}): void {
  raw().prepare(`INSERT INTO document_picture_regions
      (document_id, id, page, ordinal, bbox_json, class, outcome, placement, hidden_count, features_json, lines_json, recovery_version)
    VALUES (?, ?, ?, ?, ?, ?, 'recovered', 'token', 0, '{}', ?, 1)`)
    .run(docId, regionId, page, opts.ordinal ?? 0, JSON.stringify([1000, 1000, 4000, 3000]), opts.cls ?? 'map', opts.lines ?? null);
}

interface Row {
  region_id: string;
  image_status: string;
  attempts: number;
  width: number | null;
  height: number | null;
  render_version: number;
  title: string;
}

function rows(docId: string): Map<string, Row> {
  return new Map((raw().prepare('SELECT * FROM document_maps WHERE document_id = ?').all(docId) as Row[]).map((r) => [r.region_id, r]));
}

function row(docId: string, regionId: string): Row | undefined {
  return rows(docId).get(regionId);
}

function setRow(docId: string, regionId: string, page: number, s: { status: string; attempts?: number; version?: number; w?: number | null; h?: number | null }): void {
  raw().prepare(`INSERT OR REPLACE INTO document_maps
      (document_id, region_id, page, title, labels_json, markers_json, image_status, attempts, width, height, render_version)
    VALUES (?, ?, ?, 'T', '[]', '[]', ?, ?, ?, ?, ?)`)
    .run(docId, regionId, page, s.status, s.attempts ?? 0, s.w ?? null, s.h ?? null, s.version ?? MAP_RENDER_VERSION);
}

/** Child behaviour: write a valid PNG for every region and answer ok/ready. */
function okImpl(req: RenderRequest): unknown {
  for (const r of req.regions) fs.writeFileSync(path.join(req.outDir, `${r.id}.png`), png(12, 9));
  return { status: 'ok', results: req.regions.map((r) => ({ id: r.id, status: 'ready', width: 12, height: 9 })) };
}
const TIMEOUT = { status: 'partial', reason: 'timeout' };
const CRASH = { status: 'partial', reason: 'crash' };

function sentIds(req: RenderRequest): string[] {
  return req.regions.map((r) => r.id);
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mappass-'));
  pdfDir = path.join(tmp, 'pdfs');
  mapsRoot = path.join(tmp, 'maps');
  fs.mkdirSync(pdfDir);
  db = new DatabaseService(path.join(tmp, 'test.sqlite'));
  refs.clear();
  deps = { db, mapsDir: mapsRoot, pdfStore: { pdfPath: (sha: string) => path.join(pdfDir, `${sha}.pdf`), refcount: (s: string) => refs.get(s) ?? 0 } };
  child.calls = [];
  child.impl = okImpl;
});
afterEach(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------------------------
// Pass basics and keep rules
// ---------------------------------------------------------------------------------------------------------------

describe('runMapPass (#50)', () => {
  it('2 map + 1 table regions -> 2 rows ready, 2 files; re-run with one region removed -> its row and file gone', async () => {
    seedDoc('d1', SHA_A);
    seedRegion('d1', rid(1), 3, { lines: JSON.stringify([[0, 0, 0, 1100, 1100, 3000, 1500, 'NIGHT CITY', null]]) });
    seedRegion('d1', rid(2), 4);
    seedRegion('d1', rid(3), 5, { cls: 'table' });
    await runMapPass(deps, 'd1');
    const r = rows('d1');
    expect([...r.keys()].sort()).toEqual([rid(1), rid(2)]);
    for (const x of r.values()) expect([x.image_status, x.width, x.height, x.render_version]).toEqual(['ready', 12, 9, MAP_RENDER_VERSION]);
    expect(r.get(rid(1))!.title).toBe('NIGHT CITY');
    expect(r.get(rid(2))!.title).toBe('Map, PDF p.4');
    expect(fs.readdirSync(mapDir(mapsRoot, SHA_A)).sort()).toEqual([`${rid(1)}.png`, `${rid(2)}.png`]);

    raw().prepare('DELETE FROM document_picture_regions WHERE document_id = ? AND id = ?').run('d1', rid(2));
    await runMapPass(deps, 'd1');
    expect([...rows('d1').keys()]).toEqual([rid(1)]);
    expect(fs.readdirSync(mapDir(mapsRoot, SHA_A))).toEqual([`${rid(1)}.png`]);
    expect(child.calls).toHaveLength(1); // the ready row with its PNG is kept, not re-rendered
  });

  it('#430: a NUL-led title no longer aborts the transaction: both map rows exist, title cleaned, no pass failure', async () => {
    seedDoc('d1', SHA_A);
    seedRegion('d1', rid(1), 3, { lines: JSON.stringify([[0, 0, 0, 1100, 1100, 3000, 1500, '\u0000Night City', null]]) });
    seedRegion('d1', rid(2), 4, { lines: JSON.stringify([[0, 0, 0, 1100, 1100, 3000, 1500, '[EXAMPLE] Harbor Ward', null]]) });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await scheduleMapPass(deps, 'd1');
      expect(warn).not.toHaveBeenCalledWith('[maps] map pass failed');
    } finally {
      warn.mockRestore();
    }
    const r = rows('d1');
    expect([...r.keys()].sort()).toEqual([rid(1), rid(2)]);
    expect(r.get(rid(1))!.title).toBe('Night City');
  });

  it('skips a document that is not ready, has no kept PDF hash, or whose kept PDF is missing', async () => {
    seedDoc('d1', SHA_A, 'chunking');
    seedRegion('d1', rid(1), 1);
    seedDoc('d2', null);
    seedRegion('d2', rid(2), 1);
    seedDoc('d3', SHA_B);
    seedRegion('d3', rid(3), 1);
    fs.unlinkSync(path.join(pdfDir, `${SHA_B}.pdf`));
    for (const id of ['d1', 'd2', 'd3', 'missing']) await runMapPass(deps, id);
    expect(child.calls).toHaveLength(0);
    expect(raw().prepare('SELECT COUNT(*) AS n FROM document_maps').get()).toEqual({ n: 0 });
  });

  it('keep rule: a ready row whose PNG was deleted is re-rendered (Missing PNG -> pending)', async () => {
    seedDoc('d1', SHA_A);
    seedRegion('d1', rid(1), 1);
    await runMapPass(deps, 'd1');
    fs.unlinkSync(mapPngPath(mapsRoot, SHA_A, rid(1)));
    let atSpawn: Row | undefined;
    child.impl = (req) => {
      atSpawn = row('d1', rid(1));
      return okImpl(req);
    };
    await runMapPass(deps, 'd1');
    expect(child.calls).toHaveLength(2);
    expect([atSpawn!.image_status, atSpawn!.attempts]).toEqual(['pending', 0]);
    expect(row('d1', rid(1))!.image_status).toBe('ready');
    expect(fs.existsSync(mapPngPath(mapsRoot, SHA_A, rid(1)))).toBe(true);
  });

  it('keep rule: pending attempts=1 keeps attempts=1 across the upsert; failed/too_large at the current version stay; an older version -> pending, 0', async () => {
    seedDoc('d1', SHA_A);
    for (let i = 1; i <= 4; i++) seedRegion('d1', rid(i), i);
    setRow('d1', rid(1), 1, { status: 'pending', attempts: 1 });
    setRow('d1', rid(2), 2, { status: 'failed', attempts: 2 });
    setRow('d1', rid(3), 3, { status: 'too_large', attempts: 0 });
    setRow('d1', rid(4), 4, { status: 'failed', attempts: 2, version: MAP_RENDER_VERSION - 1 });
    const atSpawn: Row[] = [];
    child.impl = (req) => {
      for (const id of sentIds(req)) atSpawn.push(row('d1', id)!);
      return TIMEOUT;
    };
    await runMapPass(deps, 'd1');
    // Only the pending row and the older-version row are rendered, uncharged rows first.
    expect(child.calls.map(sentIds)[0]).toEqual([rid(4), rid(1)]);
    const first = new Map(atSpawn.slice(0, 2).map((r) => [r.region_id, r]));
    expect([first.get(rid(1))!.image_status, first.get(rid(1))!.attempts]).toEqual(['pending', 1]);
    expect([first.get(rid(4))!.image_status, first.get(rid(4))!.attempts, first.get(rid(4))!.render_version]).toEqual(['pending', 0, MAP_RENDER_VERSION]);
    const r = rows('d1');
    expect([r.get(rid(2))!.image_status, r.get(rid(2))!.attempts]).toEqual(['failed', 2]);
    expect([r.get(rid(3))!.image_status, r.get(rid(3))!.attempts]).toEqual(['too_large', 0]);
  });

  it('an ok reply: per-region failed or an id missing from results -> attempts += 1; too_large -> too_large', async () => {
    seedDoc('d1', SHA_A);
    for (let i = 1; i <= 4; i++) seedRegion('d1', rid(i), i);
    child.impl = (req) => {
      fs.writeFileSync(path.join(req.outDir, `${rid(1)}.png`), png());
      return {
        status: 'ok',
        results: [
          { id: rid(1), status: 'ready', width: 10, height: 8 },
          { id: rid(2), status: 'failed' },
          { id: rid(3), status: 'too_large' },
          { id: 'e'.repeat(64), status: 'ready', width: 1, height: 1 }, // never sent: ignored
        ],
      };
    };
    await runMapPass(deps, 'd1');
    const r = rows('d1');
    expect([r.get(rid(1))!.image_status, r.get(rid(1))!.width, r.get(rid(1))!.height]).toEqual(['ready', 10, 8]);
    expect([r.get(rid(2))!.image_status, r.get(rid(2))!.attempts]).toEqual(['pending', 1]);
    expect([r.get(rid(3))!.image_status, r.get(rid(3))!.attempts]).toEqual(['too_large', 0]);
    expect([r.get(rid(4))!.image_status, r.get(rid(4))!.attempts]).toEqual(['pending', 1]);
    expect(child.calls).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Retry bounds (S1, S2)
// ---------------------------------------------------------------------------------------------------------------

describe('runMapPass retry bounds (#50, S1/S2)', () => {
  it("the runner's { status: 'partial', reason: 'crash' } is a failure, never results", async () => {
    seedDoc('d1', SHA_A);
    seedRegion('d1', rid(1), 1);
    child.impl = () => ({ ...CRASH, results: [{ id: rid(1), status: 'ready', width: 10, height: 8 }] });
    await runMapPass(deps, 'd1');
    expect([row('d1', rid(1))!.image_status, row('d1', rid(1))!.attempts]).toEqual(['pending', 1]);
  });

  it('always-timing-out R: trigger 1 -> pending/attempts=1, trigger 2 -> failed, trigger 3 spawns nothing for R', async () => {
    seedDoc('d1', SHA_A);
    seedRegion('d1', rid(1), 1);
    child.impl = () => TIMEOUT;
    await runMapPass(deps, 'd1');
    expect([row('d1', rid(1))!.image_status, row('d1', rid(1))!.attempts]).toEqual(['pending', 1]);
    await runMapPass(deps, 'd1');
    expect([row('d1', rid(1))!.image_status, row('d1', rid(1))!.attempts]).toEqual(['failed', MAP_RENDER_MAX_ATTEMPTS]);
    const before = child.calls.length;
    await runMapPass(deps, 'd1');
    expect(child.calls.length).toBe(before);
    expect(row('d1', rid(1))!.image_status).toBe('failed');
  });

  it('a batch of 4 where R crashes the child -> the other 3 end ready (bisection)', async () => {
    seedDoc('d1', SHA_A);
    for (let i = 1; i <= 4; i++) seedRegion('d1', rid(i), i);
    const R = rid(3);
    child.impl = (req) => (sentIds(req).includes(R) ? CRASH : okImpl(req));
    await runMapPass(deps, 'd1');
    const r = rows('d1');
    for (const i of [1, 2, 4]) expect(r.get(rid(i))!.image_status).toBe('ready');
    expect([r.get(R)!.image_status, r.get(R)!.attempts]).toEqual(['pending', 1]);
    // 4 -> halves [1,2] ok and [3,4] crash -> singles 3 (crash) and 4 (ok)
    expect(child.calls.map((c) => c.regions.length)).toEqual([4, 2, 2, 1, 1]);
  });

  it('all-timeout, N=40 on 40 pages: spawns per trigger <= MAP_PASS_MAX_CHILDREN (23); spawned rows failed after 2 attempts; unreached rows uncharged; repeated triggers make every row terminal', async () => {
    seedDoc('d1', SHA_A);
    for (let i = 1; i <= 40; i++) seedRegion('d1', rid(i), i);
    expect(Math.ceil(40 / MAP_RENDER_BATCH) + MAP_PASS_EXTRA_CHILDREN).toBe(23);
    child.impl = () => TIMEOUT;
    const singles = new Map<string, number>();
    for (let trigger = 1; trigger <= 10; trigger++) {
      const pendingBefore = [...rows('d1').values()].filter((r) => r.image_status === 'pending').length;
      if (trigger > 1 && pendingBefore === 0) break;
      const from = child.calls.length;
      await runMapPass(deps, 'd1');
      const calls = child.calls.slice(from);
      const n = trigger === 1 ? 40 : pendingBefore;
      expect(calls.length).toBeLessThanOrEqual(Math.ceil(n / MAP_RENDER_BATCH) + MAP_PASS_EXTRA_CHILDREN);
      if (trigger === 1) expect(calls.length).toBe(23);
      for (const c of calls) if (c.regions.length === 1) singles.set(c.regions[0].id, (singles.get(c.regions[0].id) ?? 0) + 1);
      // A row is charged once per single-region child it timed out in, never otherwise (40 pages: no per-page skip).
      for (const r of rows('d1').values()) {
        const s = singles.get(r.region_id) ?? 0;
        expect(r.attempts).toBe(s);
        expect(r.image_status).toBe(s >= MAP_RENDER_MAX_ATTEMPTS ? 'failed' : 'pending');
      }
      if (trigger === 1) {
        const unreached = [...rows('d1').values()].filter((r) => !singles.has(r.region_id));
        expect(unreached.length).toBeGreaterThan(0);
        for (const r of unreached) expect([r.image_status, r.attempts]).toEqual(['pending', 0]);
      }
    }
    for (const r of rows('d1').values()) expect([r.image_status, r.attempts]).toEqual(['failed', MAP_RENDER_MAX_ATTEMPTS]);
  });

  it('N=64 with 3 crash-poisoned batches (one bad region each) -> after 2 triggers every healthy row is ready', async () => {
    seedDoc('d1', SHA_A);
    for (let i = 1; i <= 64; i++) seedRegion('d1', rid(i), i);
    const bad = new Set([rid(5), rid(21), rid(37)]);
    child.impl = (req) => (sentIds(req).some((id) => bad.has(id)) ? CRASH : okImpl(req));
    await runMapPass(deps, 'd1');
    await runMapPass(deps, 'd1');
    for (const r of rows('d1').values()) {
      if (bad.has(r.region_id)) expect(r.image_status).not.toBe('ready');
      else expect(r.image_status).toBe('ready');
    }
  });

  it('timeout after the child renamed 2 valid PNGs -> those 2 ready, no respawn; a truncated or garbage <id>.png is rejected', async () => {
    seedDoc('d1', SHA_A);
    for (let i = 1; i <= 4; i++) seedRegion('d1', rid(i), i);
    child.impl = (req) => {
      if (req.regions.length === 4) {
        fs.writeFileSync(path.join(req.outDir, `${rid(1)}.png`), png(20, 15));
        fs.writeFileSync(path.join(req.outDir, `${rid(2)}.png`), png(30, 25));
        fs.writeFileSync(path.join(req.outDir, `${rid(3)}.png`), png(20, 15).subarray(0, 20)); // truncated
        fs.writeFileSync(path.join(req.outDir, `${rid(4)}.png`), Buffer.alloc(200, 7)); // garbage
        return TIMEOUT;
      }
      return okImpl(req);
    };
    await runMapPass(deps, 'd1');
    const r = rows('d1');
    expect([r.get(rid(1))!.image_status, r.get(rid(1))!.width, r.get(rid(1))!.height]).toEqual(['ready', 20, 15]);
    expect([r.get(rid(2))!.image_status, r.get(rid(2))!.width, r.get(rid(2))!.height]).toEqual(['ready', 30, 25]);
    expect(child.calls.map(sentIds)).toEqual([[rid(1), rid(2), rid(3), rid(4)], [rid(3)], [rid(4)]]);
    expect([r.get(rid(3))!.image_status, r.get(rid(3))!.width]).toEqual(['ready', 12]);
  });

  it('a version-bumped row with its old PNG on disk + timeout -> file unlinked before the spawn, never salvaged; row pending/attempts=1', async () => {
    seedDoc('d1', SHA_A);
    seedRegion('d1', rid(1), 1);
    setRow('d1', rid(1), 1, { status: 'ready', version: MAP_RENDER_VERSION - 1, w: 10, h: 8 });
    const file = mapPngPath(mapsRoot, SHA_A, rid(1));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, png(10, 8));
    let existedAtSpawn: boolean | null = null;
    child.impl = () => {
      existedAtSpawn = fs.existsSync(file);
      return TIMEOUT;
    };
    await runMapPass(deps, 'd1');
    expect(existedAtSpawn).toBe(false);
    expect([row('d1', rid(1))!.image_status, row('d1', rid(1))!.attempts, row('d1', rid(1))!.render_version]).toEqual(['pending', 1, MAP_RENDER_VERSION]);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("a 'rejected' reply -> exactly one spawn, no bisection, batch rows attempts=1, rows never sent uncharged", async () => {
    seedDoc('d1', SHA_A);
    for (let i = 1; i <= 20; i++) seedRegion('d1', rid(i), i);
    child.impl = () => ({ status: 'rejected' });
    await runMapPass(deps, 'd1');
    expect(child.calls).toHaveLength(1);
    const sent = new Set(sentIds(child.calls[0]));
    expect(sent.size).toBe(MAP_RENDER_BATCH);
    for (const r of rows('d1').values()) {
      expect([r.image_status, r.attempts]).toEqual(['pending', sent.has(r.region_id) ? 1 : 0]);
    }
  });

  it('per-page skip: a single-region timeout on page P charges the other pending regions on P without a spawn', async () => {
    seedDoc('d1', SHA_A);
    seedRegion('d1', rid(1), 1, { ordinal: 0 });
    seedRegion('d1', rid(2), 1, { ordinal: 1 });
    seedRegion('d1', rid(3), 1, { ordinal: 2 });
    seedRegion('d1', rid(4), 2);
    child.impl = (req) => (sentIds(req).includes(rid(4)) && req.regions.length === 1 ? okImpl(req) : TIMEOUT);
    await runMapPass(deps, 'd1');
    expect(child.calls.map(sentIds)).toEqual([[rid(1), rid(2), rid(3), rid(4)], [rid(1)], [rid(4)]]);
    const r = rows('d1');
    for (const i of [1, 2, 3]) expect([r.get(rid(i))!.image_status, r.get(rid(i))!.attempts]).toEqual(['pending', 1]);
    expect(r.get(rid(4))!.image_status).toBe('ready');
  });

  it('a childSemaphore queue timeout ends the pass with the rows pending and uncharged', async () => {
    seedDoc('d1', SHA_A);
    seedRegion('d1', rid(1), 1);
    const spy = vi.spyOn(childSemaphore, 'run').mockResolvedValueOnce({ status: 'timeout', waitedMs: 1 });
    try {
      await runMapPass(deps, 'd1');
    } finally {
      spy.mockRestore();
    }
    expect(child.calls).toHaveLength(0);
    expect([row('d1', rid(1))!.image_status, row('d1', rid(1))!.attempts]).toEqual(['pending', 0]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Shared sha, cleanup (S4, S5)
// ---------------------------------------------------------------------------------------------------------------

describe('runMapPass shared sha and cleanup (#50, S4/S5)', () => {
  it('A ready; B imported with the same sha, child mocked to time out -> A file and row kept; B copies ready + dims; no spawn for that id', async () => {
    seedDoc('A', SHA_A);
    seedRegion('A', rid(1), 1);
    await runMapPass(deps, 'A');
    expect(row('A', rid(1))!.image_status).toBe('ready');
    const file = mapPngPath(mapsRoot, SHA_A, rid(1));
    seedDoc('B', SHA_A);
    seedRegion('B', rid(1), 1);
    child.calls = [];
    child.impl = () => TIMEOUT;
    await runMapPass(deps, 'B');
    expect(child.calls).toHaveLength(0);
    expect(fs.existsSync(file)).toBe(true);
    expect([row('A', rid(1))!.image_status, row('A', rid(1))!.width, row('A', rid(1))!.height]).toEqual(['ready', 12, 9]);
    expect([row('B', rid(1))!.image_status, row('B', rid(1))!.width, row('B', rid(1))!.height]).toEqual(['ready', 12, 9]);
  });

  it('A failed at the current version -> B copies failed with attempts = MAP_RENDER_MAX_ATTEMPTS, no spawn', async () => {
    seedDoc('A', SHA_A);
    seedRegion('A', rid(1), 1);
    setRow('A', rid(1), 1, { status: 'failed', attempts: 2 });
    seedDoc('B', SHA_A);
    seedRegion('B', rid(1), 1);
    await runMapPass(deps, 'B');
    expect(child.calls).toHaveLength(0);
    expect([row('B', rid(1))!.image_status, row('B', rid(1))!.attempts]).toEqual(['failed', MAP_RENDER_MAX_ATTEMPTS]);
  });

  it('an id that becomes ready in a same-sha row mid-pass is dropped from its batch before the unlink and copied', async () => {
    seedDoc('A', SHA_A);
    seedDoc('B', SHA_A);
    for (let i = 1; i <= 17; i++) seedRegion('B', rid(i), i);
    const late = rid(17); // in the second batch
    const file = mapPngPath(mapsRoot, SHA_A, late);
    child.impl = (req) => {
      if (child.calls.length === 1) {
        // While B's first batch renders, A (same sha) gets the late id ready with its PNG.
        setRow('A', late, 17, { status: 'ready', w: 40, h: 30 });
        fs.writeFileSync(file, png(40, 30));
      }
      return okImpl(req);
    };
    await runMapPass(deps, 'B');
    expect(child.calls).toHaveLength(1);
    expect(child.calls.flatMap(sentIds)).not.toContain(late);
    expect([row('B', late)!.image_status, row('B', late)!.width, row('B', late)!.height]).toEqual(['ready', 40, 30]);
    expect(fs.existsSync(file)).toBe(true);
  });

  it('two documents sharing a sha: a pass for one keeps the PNGs of the other', async () => {
    seedDoc('A', SHA_A);
    seedRegion('A', rid(1), 1);
    await runMapPass(deps, 'A');
    seedDoc('B', SHA_A);
    seedRegion('B', rid(2), 2);
    await runMapPass(deps, 'B');
    expect(fs.existsSync(mapPngPath(mapsRoot, SHA_A, rid(1)))).toBe(true);
    expect(fs.existsSync(mapPngPath(mapsRoot, SHA_A, rid(2)))).toBe(true);
    expect(row('A', rid(1))!.image_status).toBe('ready');
  });

  it('step 6: a .png.tmp newer than MAP_RENDER_TIMEOUT_MS survives, an older one and an unreferenced .png are removed', async () => {
    seedDoc('d1', SHA_A);
    seedRegion('d1', rid(1), 1);
    const dir = mapDir(mapsRoot, SHA_A);
    fs.mkdirSync(dir, { recursive: true });
    const fresh = path.join(dir, `${rid(5)}.png.tmp`);
    const old = path.join(dir, `${rid(6)}.png.tmp`);
    const stale = path.join(dir, `${rid(7)}.png`);
    for (const f of [fresh, old, stale]) fs.writeFileSync(f, 'x');
    const past = (Date.now() - MAP_RENDER_TIMEOUT_MS - 5_000) / 1000;
    fs.utimesSync(old, past, past);
    await runMapPass(deps, 'd1');
    expect(fs.existsSync(fresh)).toBe(true);
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(mapPngPath(mapsRoot, SHA_A, rid(1)))).toBe(true);
  });

  it('doc deleted mid-pass -> no maps/<sha>/ left', async () => {
    seedDoc('d1', SHA_A);
    for (let i = 1; i <= 20; i++) seedRegion('d1', rid(i), i);
    child.impl = (req) => {
      const reply = okImpl(req);
      raw().prepare('DELETE FROM documents WHERE id = ?').run('d1');
      return reply;
    };
    await runMapPass(deps, 'd1');
    expect(child.calls).toHaveLength(1);
    expect(fs.existsSync(mapDir(mapsRoot, SHA_A))).toBe(false);
  });

  it('#437: doc deleted mid-pass while the sha is retained (pdfStore refcount 1) -> maps/<sha>/ kept', async () => {
    seedDoc('d1', SHA_A);
    for (let i = 1; i <= 20; i++) seedRegion('d1', rid(i), i);
    refs.set(SHA_A, 1);
    child.impl = (req) => {
      const reply = okImpl(req);
      raw().prepare('DELETE FROM documents WHERE id = ?').run('d1');
      return reply;
    };
    await runMapPass(deps, 'd1');
    expect(child.calls).toHaveLength(1);
    expect(fs.existsSync(mapDir(mapsRoot, SHA_A))).toBe(true);
  });

  it('#437: without a refcount function (unknown claims) a deleted doc keeps maps/<sha>/ (fail-closed)', async () => {
    seedDoc('d1', SHA_A);
    seedRegion('d1', rid(1), 1);
    child.impl = (req) => {
      const reply = okImpl(req);
      raw().prepare('DELETE FROM documents WHERE id = ?').run('d1');
      return reply;
    };
    await runMapPass({ ...deps, pdfStore: { pdfPath: deps.pdfStore.pdfPath } }, 'd1');
    expect(fs.existsSync(mapDir(mapsRoot, SHA_A))).toBe(true);
  });

  it('#437: PDF removed mid-pass -> no second spawn and the batch is not charged (20 regions, two batches)', async () => {
    seedDoc('d1', SHA_A);
    for (let i = 1; i <= 20; i++) seedRegion('d1', rid(i), i);
    child.impl = (req) => {
      fs.unlinkSync(path.join(pdfDir, `${SHA_A}.pdf`));
      return { status: 'ok', results: req.regions.map((r) => ({ id: r.id, status: 'failed' })) };
    };
    await runMapPass(deps, 'd1');
    expect(child.calls).toHaveLength(1);
    const all = [...rows('d1').values()];
    expect(all).toHaveLength(20);
    for (const r of all) expect([r.image_status, r.attempts]).toEqual(['pending', 0]);
  });

  it('#437 (d): step 2 yields once per map region through the injected yieldFn (3 map regions -> 3 calls)', async () => {
    seedDoc('d1', SHA_A);
    for (let i = 1; i <= 3; i++) seedRegion('d1', rid(i), i);
    seedRegion('d1', rid(4), 4, { cls: 'table' });
    let yields = 0;
    await runMapPass({ ...deps, yieldFn: async () => { yields++; } }, 'd1');
    expect(yields).toBe(3);
    expect(rows('d1').size).toBe(3);
  });

  it('#437 (e): a DELETE during a step-2 yield -> no throw, no document_maps rows, no maps/<sha>/', async () => {
    seedDoc('d1', SHA_A);
    for (let i = 1; i <= 3; i++) seedRegion('d1', rid(i), i);
    let n = 0;
    const yieldFn = async (): Promise<void> => {
      if (++n === 2) raw().prepare('DELETE FROM documents WHERE id = ?').run('d1');
    };
    await expect(runMapPass({ ...deps, yieldFn }, 'd1')).resolves.toBeUndefined();
    expect(raw().prepare('SELECT COUNT(*) AS n FROM document_maps').get()).toEqual({ n: 0 });
    expect(fs.existsSync(mapDir(mapsRoot, SHA_A))).toBe(false);
    expect(child.calls).toHaveLength(0);
  });

  it('#437 (e): an edition swap (pdf_source_hash changed) during a step-2 yield -> no document_maps rows, no maps/<old sha>/', async () => {
    seedDoc('d1', SHA_A);
    for (let i = 1; i <= 3; i++) seedRegion('d1', rid(i), i);
    fs.writeFileSync(path.join(pdfDir, `${SHA_B}.pdf`), '%PDF-1.7 fixture');
    let n = 0;
    const yieldFn = async (): Promise<void> => {
      if (++n === 2) raw().prepare('UPDATE documents SET pdf_source_hash = ? WHERE id = ?').run(SHA_B, 'd1');
    };
    await expect(runMapPass({ ...deps, yieldFn }, 'd1')).resolves.toBeUndefined();
    expect(rows('d1').size).toBe(0);
    expect(fs.existsSync(mapDir(mapsRoot, SHA_A))).toBe(false);
    expect(child.calls).toHaveLength(0);
  });

  it('releaseIfUnreferenced removes maps/<sha>/ when mapsDir is set, and is a no-op for maps without it', () => {
    const dir = mapDir(mapsRoot, SHA_A);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${rid(1)}.png`), 'x');
    fs.writeFileSync(path.join(pdfDir, `${SHA_A}.pdf`), 'pdf');
    createPdfStore({ pdfDir, db }).releaseIfUnreferenced(SHA_A);
    expect(fs.existsSync(path.join(pdfDir, `${SHA_A}.pdf`))).toBe(false);
    expect(fs.existsSync(dir)).toBe(true);
    // A referenced sha keeps its maps.
    seedDoc('d1', SHA_A);
    const store = createPdfStore({ pdfDir, db, mapsDir: mapsRoot });
    store.releaseIfUnreferenced(SHA_A);
    expect(fs.existsSync(dir)).toBe(true);
    raw().prepare('DELETE FROM documents').run();
    store.releaseIfUnreferenced(SHA_A);
    expect(fs.existsSync(dir)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Scheduling (S3, milestone items 1-2)
// ---------------------------------------------------------------------------------------------------------------

describe('scheduleMapPass (#50, S3)', () => {
  /** One pending region per document, sha derived from the id; returns the sha. */
  function seedOne(id: string, n: number): string {
    const sha = hex('c', n);
    seedDoc(id, sha);
    seedRegion(id, rid(n), 1);
    return sha;
  }
  const docOf = (req: RenderRequest): string => path.basename(req.outDir);

  it('two documents scheduled together -> at most one runRenderChild in flight or queued at any moment; both passes complete', async () => {
    seedDoc('d1', SHA_A);
    seedDoc('d2', SHA_B);
    for (let i = 1; i <= 20; i++) {
      seedRegion('d1', rid(i), i);
      seedRegion('d2', rid(100 + i), i);
    }
    let inFlight = 0;
    let maxInFlight = 0;
    let maxQueued = 0;
    child.impl = async (req) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      maxQueued = Math.max(maxQueued, childSemaphore.queueLength);
      await new Promise((r) => setTimeout(r, 5));
      maxQueued = Math.max(maxQueued, childSemaphore.queueLength);
      inFlight--;
      return okImpl(req);
    };
    await Promise.all([scheduleMapPass(deps, 'd1'), scheduleMapPass(deps, 'd2')]);
    expect(maxInFlight).toBe(1);
    expect(maxQueued).toBe(0);
    for (const id of ['d1', 'd2']) for (const r of rows(id).values()) expect(r.image_status).toBe('ready');
  });

  it('an import scheduled while 3 Phase M passes are queued runs right after the current pass, before the other Phase M passes', async () => {
    const shas = ['M0', 'M1', 'M2', 'M3', 'I'].map((id, i) => [id, seedOne(id, i + 1)] as const);
    const name = new Map(shas.map(([id, sha]) => [sha, id]));
    const gate = deferred();
    const order: string[] = [];
    child.impl = async (req) => {
      order.push(name.get(docOf(req))!);
      if (order.length === 1) await gate.promise;
      return okImpl(req);
    };
    const passes = [scheduleMapPass(deps, 'M0', { priority: 'low' })];
    await vi.waitFor(() => expect(order).toEqual(['M0']));
    for (const id of ['M1', 'M2', 'M3']) passes.push(scheduleMapPass(deps, id, { priority: 'low' }));
    passes.push(scheduleMapPass(deps, 'I'));
    gate.resolve();
    await Promise.all(passes);
    expect(order).toEqual(['M0', 'I', 'M1', 'M2', 'M3']);
  });

  it('a high trigger joining a pending low pass for D promotes it: D runs before the other queued Phase M passes', async () => {
    const shas = ['M0', 'M1', 'D', 'M2'].map((id, i) => [id, seedOne(id, i + 1)] as const);
    const name = new Map(shas.map(([id, sha]) => [sha, id]));
    const gate = deferred();
    const order: string[] = [];
    child.impl = async (req) => {
      order.push(name.get(docOf(req))!);
      if (order.length === 1) await gate.promise;
      return okImpl(req);
    };
    const p0 = scheduleMapPass(deps, 'M0', { priority: 'low' });
    await vi.waitFor(() => expect(order).toEqual(['M0']));
    const p1 = scheduleMapPass(deps, 'M1', { priority: 'low' });
    const lowD = scheduleMapPass(deps, 'D', { priority: 'low' });
    const p2 = scheduleMapPass(deps, 'M2', { priority: 'low' });
    const highD = scheduleMapPass(deps, 'D');
    expect(highD).toBe(lowD); // coalesced onto the pending pass
    gate.resolve();
    await Promise.all([p0, p1, lowD, p2]);
    expect(order).toEqual(['M0', 'D', 'M1', 'M2']);
  });

  it("a trigger arriving while D's pass runs -> exactly one more pass for D (a third trigger coalesces)", async () => {
    seedOne('D', 1);
    const gate = deferred();
    let calls = 0;
    // Each pass spawns once: the reply says ready but writes no file, so the next pass sees a missing PNG.
    child.impl = async (req) => {
      calls++;
      if (calls === 1) await gate.promise;
      return { status: 'ok', results: req.regions.map((r) => ({ id: r.id, status: 'ready', width: 5, height: 5 })) };
    };
    const first = scheduleMapPass(deps, 'D');
    await vi.waitFor(() => expect(calls).toBe(1));
    const second = scheduleMapPass(deps, 'D');
    const third = scheduleMapPass(deps, 'D');
    expect(third).toBe(second);
    expect(second).not.toBe(first);
    gate.resolve();
    await Promise.all([first, second, third]);
    expect(calls).toBe(2);
  });

  it('never rejects: a pass that throws resolves its promise and the queue moves on', async () => {
    seedOne('ok', 2);
    const broken: MapPassDeps = { ...deps, db: { getDatabase: () => { throw new Error('boom'); } } };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await expect(scheduleMapPass(broken, 'x')).resolves.toBeUndefined();
      await scheduleMapPass(deps, 'ok');
      expect(warn).toHaveBeenCalledWith('[maps] map pass failed');
    } finally {
      warn.mockRestore();
    }
    expect(row('ok', rid(2))!.image_status).toBe('ready');
  });

  it('runPhaseM renders every ready global document with a kept PDF, then sweeps orphan dirs', async () => {
    seedOne('d1', 1);
    seedOne('d2', 2);
    const orphan = mapDir(mapsRoot, 'e'.repeat(64));
    fs.mkdirSync(orphan, { recursive: true });
    await runPhaseM(deps);
    expect(row('d1', rid(1))!.image_status).toBe('ready');
    expect(row('d2', rid(2))!.image_status).toBe('ready');
    expect(fs.existsSync(orphan)).toBe(false);
  });
});
