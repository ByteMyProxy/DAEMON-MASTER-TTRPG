// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 3, D4): the kept PDF's release removes its OCR rows in the same
// call (no later sweep). Synthetic rows only.
import fs from 'fs';
import path from 'path';
import { DatabaseService } from '../database/sqlite.js';
import { upsertOcrRegion, upsertOcrResult } from '../recovery/ocr/ocrStore.js';
import { OCR_ENGINE_KEY } from '../recovery/ocr/version.js';
import { createPdfStore } from './pdfStore.js';

const DIR = path.join(process.env.DATA_DIR!, 'pdfstore-test');
const hex = (c: string): string => c.repeat(64);

describe('pdfStore.releaseIfUnreferenced and OCR rows (D4)', () => {
  it('releaseIfUnreferenced (Phase 3, pdfStore.test.ts): after DELETE of the only row for sha A, count(region_ocr_regions WHERE pdf_sha = A) = 0 and its unreferenced results are gone, with no sweep; same for the old sha after an edition swap', () => {
    fs.mkdirSync(path.join(DIR, 'pdfs'), { recursive: true });
    const svc = new DatabaseService(path.join(DIR, 'db.sqlite'));
    const db = svc.getDatabase();
    const store = createPdfStore({ pdfDir: path.join(DIR, 'pdfs'), db: svc });
    const [A, B] = [hex('a'), hex('b')];
    for (const sha of [A, B]) fs.writeFileSync(store.pdfPath(sha), '%PDF-1.4 [EXAMPLE]');
    const addDoc = (id: string, sha: string) => db.prepare(
      `INSERT INTO documents (id, scope, source_name, filename, file_hash, uploaded_at, status, pdf_source_hash)
       VALUES (?, 'global', 'example-book', 'example-book.md', 'x', '2026-12-03T00:00:00.000Z', 'ready', ?)`,
    ).run(id, sha);
    const map = (sha: string, region: string, crop: string) => {
      upsertOcrRegion(db, { pdfSha: sha, regionId: region, engineKey: OCR_ENGINE_KEY, verdict: 'candidate', rule: 'ruled', cropHash: crop, attempts: 0 });
      upsertOcrResult(db, { cropHash: crop, engineKey: OCR_ENGINE_KEY, status: 'accepted', text: 'Alpha 10 2', confidence: 80, reason: null });
    };
    const rows = (sha: string) => (db.prepare('SELECT COUNT(*) AS n FROM region_ocr_regions WHERE pdf_sha = ?').get(sha) as { n: number }).n;
    const results = () => (db.prepare('SELECT COUNT(*) AS n FROM region_ocr_results').get() as { n: number }).n;

    // DELETE of the only row for A
    addDoc('doc-a', A);
    map(A, hex('1'), hex('5'));
    db.prepare('DELETE FROM documents WHERE id = ?').run('doc-a');
    store.releaseIfUnreferenced(A);
    expect(rows(A)).toBe(0);
    expect(results()).toBe(0);
    expect(fs.existsSync(store.pdfPath(A))).toBe(false);

    // edition swap: the row moves from the old sha B to the new sha A; B's OCR rows go when B is released
    addDoc('doc-b', B);
    map(B, hex('2'), hex('6'));
    store.retain(B);
    store.releaseIfUnreferenced(B); // claimed: nothing removed
    expect(rows(B)).toBe(1);
    store.release(B);
    db.prepare('UPDATE documents SET pdf_source_hash = ? WHERE id = ?').run(A, 'doc-b');
    store.releaseIfUnreferenced(B);
    expect(rows(B)).toBe(0);
    expect(results()).toBe(0);
    svc.close();
  });
});
