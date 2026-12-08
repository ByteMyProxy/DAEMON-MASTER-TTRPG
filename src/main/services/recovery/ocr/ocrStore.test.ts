// #335 (plan .omc/02_plans/resolved/issue-335.md Phases 3-4, C4, D3, D4, D7): the OCR cache store and the overlay
// source on a real SQLite database (per-file DATA_DIR). Synthetic [EXAMPLE] rows only; expected values from the plan.
import path from 'path';
import fs from 'fs';
import { DatabaseService } from '../../database/sqlite.js';
import {
  ocrMappings, removeOcrFor, skipHashesFor, sweepOrphanOcr, upsertOcrRegion, upsertOcrResult,
} from './ocrStore.js';
import { ocrOverlayForPdf } from './overlay.js';
import { OCR_ENGINE_KEY } from './version.js';

const DIR = path.join(process.env.DATA_DIR!, 'ocr-store-test');
const K = OCR_ENGINE_KEY;
const hex = (c: string): string => c.repeat(64);
let svc: DatabaseService;
let n = 0;

beforeEach(() => {
  fs.mkdirSync(DIR, { recursive: true });
  svc = new DatabaseService(path.join(DIR, `db-${n++}.sqlite`));
});
afterEach(() => svc.close());

const db = () => svc.getDatabase();

function addDoc(id: string, sha: string | null, name = id): void {
  db().prepare(
    `INSERT INTO documents (id, scope, source_name, filename, file_hash, uploaded_at, status, pdf_source_hash)
     VALUES (?, 'global', ?, ?, 'x', '2026-12-03T00:00:00.000Z', 'ready', ?)`,
  ).run(id, name, `${name}.md`, sha);
}

function addRegion(docId: string, regionId: string): void {
  db().prepare(
    `INSERT INTO document_picture_regions (document_id, id, page, ordinal, bbox_json, class, outcome, placement, hidden_count, features_json, lines_json, recovery_version)
     VALUES (?, ?, 1, 0, '[0,0,10,10]', 'unknown', 'no_text', 'token', 0, '{}', '[]', 3)`,
  ).run(docId, regionId);
}

function map(sha: string, regionId: string, cropHash: string, verdict: 'candidate' | 'art' | 'failed' = 'candidate'): void {
  upsertOcrRegion(db(), { pdfSha: sha, regionId, engineKey: K, verdict, rule: 'ruled', cropHash, attempts: 0 });
}

function accept(cropHash: string, text: string): void {
  upsertOcrResult(db(), { cropHash, engineKey: K, status: 'accepted', text, confidence: 82, reason: null });
}

const count = (sql: string, ...args: unknown[]): number => (db().prepare(sql).get(...args) as { n: number }).n;
const regionsOf = (sha: string): number => count('SELECT COUNT(*) AS n FROM region_ocr_regions WHERE pdf_sha = ?', sha);
const resultExists = (h: string): boolean => count('SELECT COUNT(*) AS n FROM region_ocr_results WHERE crop_hash = ?', h) === 1;

describe('sweepOrphanOcr (C4, D4)', () => {
  it('sweepOrphanOcr (Phase 3, ocrStore.test.ts): rows for sha A (documents row), B (no row, pdfStore.refcount 1: in-flight import), C (no row, no claim, <sha>.pdf still on disk), D (none) -> A, B kept, C and D deleted; results referenced only by C or D deleted; an A row whose region_id is not in document_picture_regions deleted', () => {
    const [A, B, C, D] = ['a', 'b', 'c', 'd'].map(hex);
    addDoc('doc-a', A);
    addRegion('doc-a', hex('1'));
    map(A, hex('1'), hex('5'));
    map(A, hex('2'), hex('6')); // region id not in document_picture_regions
    map(B, hex('3'), hex('7'));
    map(C, hex('4'), hex('8'));
    map(D, hex('9'), hex('e'));
    for (const h of ['5', '6', '7', '8', 'e']) accept(hex(h), 'Alpha 10 2');
    const refs: Record<string, number> = { [B]: 1 };
    // C's PDF on disk does not make it live: liveness is a row or a claim, never file existence.
    sweepOrphanOcr(db(), { refcount: (sha: string) => refs[sha] ?? 0 });
    expect([regionsOf(A), regionsOf(B), regionsOf(C), regionsOf(D)]).toEqual([1, 1, 0, 0]);
    expect(count('SELECT COUNT(*) AS n FROM region_ocr_regions WHERE pdf_sha = ? AND region_id = ?', A, hex('2'))).toBe(0);
    expect(['5', '6', '7', '8', 'e'].map((h) => resultExists(hex(h)))).toEqual([true, false, true, false, false]);
  });

  it('sweepOrphanOcr step (2) (Phase 3, ocrStore.test.ts): sha A with a documents row AND refcount 1 (same-sha re-conversion) keeps its rows whose region_id is not in document_picture_regions', () => {
    const A = hex('a');
    addDoc('doc-a', A);
    addRegion('doc-a', hex('1'));
    map(A, hex('1'), hex('5'));
    map(A, hex('2'), hex('6'));
    sweepOrphanOcr(db(), { refcount: () => 1 });
    expect(regionsOf(A)).toBe(2);
  });

  it('without a refcount (unknown claims) every sha counts as claimed: only unreferenced results go', () => {
    map(hex('c'), hex('1'), hex('5'));
    accept(hex('5'), 'Alpha 10 2');
    accept(hex('6'), 'Beta 20 3');
    sweepOrphanOcr(db(), {});
    expect(regionsOf(hex('c'))).toBe(1);
    expect([resultExists(hex('5')), resultExists(hex('6'))]).toEqual([true, false]);
  });

  it('#437: rows of any other engine key go (old-key mapping and result), rows of OCR_ENGINE_KEY stay, even with every sha claimed', () => {
    const A = hex('a');
    addDoc('doc-a', A);
    addRegion('doc-a', hex('1'));
    upsertOcrRegion(db(), { pdfSha: A, regionId: hex('1'), engineKey: 'old-key', verdict: 'candidate', rule: 'ruled', cropHash: hex('5'), attempts: 0 });
    upsertOcrResult(db(), { cropHash: hex('5'), engineKey: 'old-key', status: 'accepted', text: 'Alpha 10 2', confidence: 82, reason: null });
    map(A, hex('1'), hex('5'));
    accept(hex('5'), 'Alpha 10 2');
    sweepOrphanOcr(db(), { refcount: () => 1 });
    expect(count('SELECT COUNT(*) AS n FROM region_ocr_regions WHERE engine_key = ?', 'old-key')).toBe(0);
    expect(count('SELECT COUNT(*) AS n FROM region_ocr_results WHERE engine_key = ?', 'old-key')).toBe(0);
    expect(count('SELECT COUNT(*) AS n FROM region_ocr_regions WHERE engine_key = ?', K)).toBe(1);
    expect(count('SELECT COUNT(*) AS n FROM region_ocr_results WHERE engine_key = ?', K)).toBe(1);
  });

  it('removeOcrFor deletes the sha rows and the results no other row references', () => {
    map(hex('a'), hex('1'), hex('5'));
    map(hex('b'), hex('2'), hex('5'));
    map(hex('a'), hex('3'), hex('6'));
    accept(hex('5'), 'Alpha 10 2');
    accept(hex('6'), 'Beta 20 3');
    removeOcrFor(db(), hex('a'));
    expect(regionsOf(hex('a'))).toBe(0);
    expect([resultExists(hex('5')), resultExists(hex('6'))]).toEqual([true, false]);
  });
});

describe('OCR result cache writes (D3)', () => {
  const H = hex('1');
  const row = () => db().prepare('SELECT status, text, confidence, reason FROM region_ocr_results WHERE crop_hash = ? AND engine_key = ?').get(H, K);

  it("D3 cache write (Phase 3, ocrStore.test.ts): accepted (H, K) 'Alpha 10 2' at 82, then rejected (H, K) ocr_low_confidence -> row still accepted, text and confidence unchanged; rejected then accepted -> accepted", () => {
    accept(H, 'Alpha 10 2');
    upsertOcrResult(db(), { cropHash: H, engineKey: K, status: 'rejected', text: null, confidence: 40, reason: 'ocr_low_confidence' });
    expect(row()).toEqual({ status: 'accepted', text: 'Alpha 10 2', confidence: 82, reason: null });
    const H2 = hex('2');
    upsertOcrResult(db(), { cropHash: H2, engineKey: K, status: 'rejected', text: null, confidence: 40, reason: 'ocr_low_confidence' });
    upsertOcrResult(db(), { cropHash: H2, engineKey: K, status: 'accepted', text: 'Beta 20 3', confidence: 90, reason: null });
    expect(db().prepare('SELECT status, text FROM region_ocr_results WHERE crop_hash = ?').get(H2)).toEqual({ status: 'accepted', text: 'Beta 20 3' });
  });

  it("D3 (Phase 3, ocrStore.test.ts): inserting status 'failed' into region_ocr_results violates the CHECK; skipHashes for K with accepted H1, rejected H2 and a failed region mapping on H3 -> [H1, H2]", () => {
    expect(() => db().prepare(
      "INSERT INTO region_ocr_results (crop_hash, engine_key, status, text, confidence, reason, created_at) VALUES (?, ?, 'failed', NULL, NULL, NULL, 'x')",
    ).run(hex('9'), K)).toThrow(/CHECK/);
    const [H1, H2, H3] = ['1', '2', '3'].map(hex);
    accept(H1, 'Alpha 10 2');
    upsertOcrResult(db(), { cropHash: H2, engineKey: K, status: 'rejected', text: null, confidence: 30, reason: 'ocr_low_confidence' });
    upsertOcrRegion(db(), { pdfSha: hex('a'), regionId: hex('4'), engineKey: K, verdict: 'failed', rule: 'engine_failed', cropHash: H3, attempts: 1 });
    expect(skipHashesFor(db(), K)).toEqual([H1, H2]);
    expect(skipHashesFor(db(), 'other-key')).toEqual([]);
  });

  it('ocrMappings reports hasResult per mapping', () => {
    map(hex('a'), hex('1'), hex('5'));
    map(hex('a'), hex('2'), hex('6'));
    accept(hex('5'), 'Alpha 10 2');
    const m = ocrMappings(db(), hex('a'), K);
    expect(m.get(hex('1'))?.hasResult).toBe(true);
    expect(m.get(hex('2'))?.hasResult).toBe(false);
  });
});
