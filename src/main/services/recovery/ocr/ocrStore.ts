// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 3, C4, D3, D4, E2, E7): the OCR cache (schema v38).
// `region_ocr_results` holds accepted and rejected texts by (crop hash, engine key); an accepted row is never
// overwritten and an engine failure never enters it. `region_ocr_regions` maps (pdf sha, region id, engine key) to a
// verdict, a crop hash and an attempt count. Rows live while their PDF is live: a `documents` row carries the sha or
// an import holds a `pdfStore` claim on it (`refcount`). `PdfStore` is imported as a type only: `pdfStore.ts` imports
// `removeOcrFor` at runtime, so there is no runtime import cycle.
import type Database from 'better-sqlite3';
import { OCR_MAX_SKIP_HASHES } from '../caps.js';
import type { PdfStore } from '../../sourcebooks/pdfStore.js';
import { OCR_ENGINE_KEY } from './version.js';

export type OcrVerdict = 'candidate' | 'art' | 'map_like' | 'failed' | 'capped';

export interface OcrResultRow {
  cropHash: string;
  engineKey: string;
  status: 'accepted' | 'rejected';
  /** Accepted lines joined by `\n`; null when rejected. */
  text: string | null;
  confidence: number | null;
  reason: string | null;
}

export interface OcrRegionRow {
  pdfSha: string;
  regionId: string;
  engineKey: string;
  verdict: OcrVerdict;
  rule: string | null;
  cropHash: string | null;
  attempts: number;
}

export interface OcrMapping {
  verdict: OcrVerdict;
  rule: string | null;
  attempts: number;
  cropHash: string | null;
  /** A results row exists for the crop hash at the engine key. */
  hasResult: boolean;
}

/** The in-flight claim count of a sha (`pdfStore.refcount`); absent means unknown, so every sha counts as claimed. */
export type OcrClaims = Partial<Pick<PdfStore, 'refcount'>>;

/** D3: insert, or update a non-accepted row; an accepted row is never overwritten. */
export function upsertOcrResult(db: Database.Database, r: OcrResultRow, now: string = new Date().toISOString()): void {
  db.prepare(
    `INSERT INTO region_ocr_results (crop_hash, engine_key, status, text, confidence, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(crop_hash, engine_key) DO UPDATE SET status = excluded.status, text = excluded.text,
       confidence = excluded.confidence, reason = excluded.reason, created_at = excluded.created_at
     WHERE region_ocr_results.status <> 'accepted'`,
  ).run(r.cropHash, r.engineKey, r.status, r.status === 'accepted' ? r.text : null, r.confidence, r.reason, now);
}

export function upsertOcrRegion(db: Database.Database, m: OcrRegionRow): void {
  db.prepare(
    `INSERT INTO region_ocr_regions (pdf_sha, region_id, engine_key, verdict, rule, crop_hash, attempts)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(pdf_sha, region_id, engine_key) DO UPDATE SET verdict = excluded.verdict, rule = excluded.rule,
       crop_hash = excluded.crop_hash, attempts = excluded.attempts`,
  ).run(m.pdfSha, m.regionId, m.engineKey, m.verdict, m.rule, m.cropHash, m.attempts);
}

/** The mappings of `pdfSha` at `engineKey`, by region id. */
export function ocrMappings(db: Database.Database, pdfSha: string, engineKey: string): Map<string, OcrMapping> {
  const rows = db.prepare(
    `SELECT m.region_id AS regionId, m.verdict AS verdict, m.rule AS rule, m.attempts AS attempts, m.crop_hash AS cropHash,
            EXISTS (SELECT 1 FROM region_ocr_results r WHERE r.crop_hash = m.crop_hash AND r.engine_key = m.engine_key) AS hasResult
       FROM region_ocr_regions m WHERE m.pdf_sha = ? AND m.engine_key = ?`,
  ).all(pdfSha, engineKey) as Array<{ regionId: string; verdict: OcrVerdict; rule: string | null; attempts: number; cropHash: string | null; hasResult: number }>;
  return new Map(rows.map((r) => [r.regionId, { verdict: r.verdict, rule: r.rule, attempts: r.attempts, cropHash: r.cropHash, hasResult: r.hasResult === 1 }]));
}

/** E2: a results row exists for (crop hash, engine key). */
export function hasOcrResult(db: Database.Database, cropHash: string, engineKey: string): boolean {
  return db.prepare('SELECT 1 FROM region_ocr_results WHERE crop_hash = ? AND engine_key = ?').get(cropHash, engineKey) !== undefined;
}

/**
 * D3: the crop hashes a request may skip: accepted and rejected results at `engineKey` (never a failure, which is
 * not stored here), those mapped by `pdfSha` first, at most `limit`.
 */
export function skipHashesFor(db: Database.Database, engineKey: string, pdfSha: string | null = null, limit: number = OCR_MAX_SKIP_HASHES): string[] {
  return db.prepare(
    `SELECT r.crop_hash FROM region_ocr_results r
      WHERE r.engine_key = ? AND r.status IN ('accepted', 'rejected')
      ORDER BY EXISTS (SELECT 1 FROM region_ocr_regions m WHERE m.pdf_sha = ? AND m.crop_hash = r.crop_hash AND m.engine_key = r.engine_key) DESC,
               r.crop_hash
      LIMIT ?`,
  ).pluck().all(engineKey, pdfSha, limit) as string[];
}

const DELETE_UNREFERENCED_RESULTS =
  `DELETE FROM region_ocr_results WHERE NOT EXISTS
     (SELECT 1 FROM region_ocr_regions m WHERE m.crop_hash = region_ocr_results.crop_hash AND m.engine_key = region_ocr_results.engine_key)`;

/**
 * C4, D4, one transaction: (0) #437: mappings and results of any engine key other than `OCR_ENGINE_KEY` go (no
 * reader or writer of this process uses an old key; Phase O re-runs OCR under the new one); (1) mappings of a sha that is not live (no `documents.pdf_source_hash` equals it and no
 * claim) go; (2) for a sha with no claim and a document, mappings whose region id no region row of such a document
 * has go (a same-sha re-conversion in flight keeps its new ids while the claim is held); (3) results no mapping
 * references go. Stray PDFs themselves are removed by `pdfStore.sweepSync`.
 */
export function sweepOrphanOcr(db: Database.Database, claims: OcrClaims): void {
  const claimed = (sha: string): boolean => (typeof claims.refcount === 'function' ? claims.refcount(sha) > 0 : true);
  db.transaction(() => {
    db.prepare('DELETE FROM region_ocr_regions WHERE engine_key <> ?').run(OCR_ENGINE_KEY);
    db.prepare('DELETE FROM region_ocr_results WHERE engine_key <> ?').run(OCR_ENGINE_KEY);
    const shas = (db.prepare('SELECT DISTINCT pdf_sha AS sha FROM region_ocr_regions').all() as Array<{ sha: string }>).map((r) => r.sha);
    const hasDoc = db.prepare('SELECT 1 FROM documents WHERE pdf_source_hash = ? LIMIT 1');
    const delSha = db.prepare('DELETE FROM region_ocr_regions WHERE pdf_sha = ?');
    const delStaleIds = db.prepare(
      `DELETE FROM region_ocr_regions WHERE pdf_sha = ? AND region_id NOT IN
         (SELECT r.id FROM document_picture_regions r JOIN documents d ON d.id = r.document_id WHERE d.pdf_source_hash = ?)`,
    );
    for (const sha of shas) {
      const doc = hasDoc.get(sha) !== undefined;
      if (claimed(sha)) continue;
      if (!doc) delSha.run(sha);
      else delStaleIds.run(sha, sha);
    }
    db.prepare(DELETE_UNREFERENCED_RESULTS).run();
  })();
}

/** D4: the sha's PDF was unlinked: its mappings go, then every result no remaining mapping references. */
export function removeOcrFor(db: Database.Database, sha: string): void {
  db.transaction(() => {
    db.prepare('DELETE FROM region_ocr_regions WHERE pdf_sha = ?').run(sha);
    db.prepare(DELETE_UNREFERENCED_RESULTS).run();
  })();
}
