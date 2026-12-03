// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 4, C5, D7): the one OCR overlay source on a real SQLite
// database (per-file DATA_DIR). Synthetic [EXAMPLE] rows only; expected values from the plan.
import path from 'path';
import fs from 'fs';
import { DatabaseService } from '../../database/sqlite.js';
import {
  ocrMappings, removeOcrFor, skipHashesFor, sweepOrphanOcr, upsertOcrRegion, upsertOcrResult,
} from './ocrStore.js';
import { ocrOverlayForPdf } from './overlay.js';
import { OCR_ENGINE_KEY } from './version.js';

const DIR = path.join(process.env.DATA_DIR!, 'ocr-overlay-test');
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

describe('ocrOverlayForPdf (D7, Phase 4)', () => {
  it("D7 ocrOverlayForPdf (Phase 4, overlay.test.ts): maxBytes 4; accepted rows by region_id 'ab' (2 B), 'xyz' (3 B, skipped: 5 > 4), 'cd' (2 B, total 4), 'ef' -> overlay ['ab', 'cd'], 3 rows read ('ef' never read)", () => {
    const A = hex('a');
    const texts = ['ab', 'xyz', 'cd', 'ef'];
    texts.forEach((t, i) => {
      map(A, hex(String(i + 1)), hex(String(i + 5)));
      accept(hex(String(i + 5)), t);
    });
    const real = db();
    let reads = 0;
    const prepare = real.prepare.bind(real);
    const spy = vi.spyOn(real, 'prepare').mockImplementation(((sql: string) => {
      const stmt = prepare(sql);
      const iterate = stmt.iterate.bind(stmt);
      (stmt as unknown as { iterate: unknown }).iterate = function* (...args: unknown[]) {
        for (const row of iterate(...args)) {
          reads++;
          yield row;
        }
      };
      return stmt;
    }) as typeof real.prepare);
    try {
      const out = ocrOverlayForPdf(real, A, 4);
      expect(out.map((e) => e.lines.join('\n'))).toEqual(['ab', 'cd']);
      expect(reads).toBe(3);
    } finally {
      spy.mockRestore();
    }
  });

  it('only accepted results of candidate mappings at the engine key, ordered by region id; lines split on newlines', () => {
    const A = hex('a');
    map(A, hex('2'), hex('5'));
    map(A, hex('1'), hex('6'));
    map(A, hex('3'), hex('7'), 'art');
    accept(hex('5'), 'Beta 20 3');
    accept(hex('6'), 'Item Cost Mass\nAlpha 10 2');
    accept(hex('7'), 'not used');
    upsertOcrRegion(db(), { pdfSha: A, regionId: hex('4'), engineKey: 'old-key', verdict: 'candidate', rule: 'ruled', cropHash: hex('5'), attempts: 0 });
    expect(ocrOverlayForPdf(db(), A, 1 << 20)).toEqual([
      { regionId: hex('1'), lines: ['Item Cost Mass', 'Alpha 10 2'] },
      { regionId: hex('2'), lines: ['Beta 20 3'] },
    ]);
    expect(ocrOverlayForPdf(db(), A, 0)).toEqual([]);
  });
});
