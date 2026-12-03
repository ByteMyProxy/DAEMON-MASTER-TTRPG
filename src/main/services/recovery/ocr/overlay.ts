// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 4, C5, A1, D7): the one OCR overlay source for every compose
// (import, Phase D, file mode). Accepted results joined through the region mapping at the current engine key,
// ordered by region id, read with `.iterate()` against the bytes the LLM overlay left of the shared budget.
import type Database from 'better-sqlite3';
import { OCR_ENGINE_KEY } from './version.js';
import { overlayEntryBytes, type OcrOverlayEntry } from './eligibility.js';

/**
 * The OCR overlay for the PDF `sha`: an entry that does not fit `maxBytes` is skipped, and reading stops as soon as
 * the budget is used up. `maxBytes` = `LLM_ASSIST_OVERLAY_MAX_BYTES` minus the LLM overlay bytes.
 */
export function ocrOverlayForPdf(db: Database.Database, sha: string, maxBytes: number, engineKey: string = OCR_ENGINE_KEY): OcrOverlayEntry[] {
  const out: OcrOverlayEntry[] = [];
  if (!(maxBytes > 0)) return out;
  const rows = db.prepare(
    `SELECT m.region_id AS regionId, r.text AS text
       FROM region_ocr_regions m JOIN region_ocr_results r ON r.crop_hash = m.crop_hash AND r.engine_key = m.engine_key
      WHERE m.pdf_sha = ? AND m.engine_key = ? AND m.verdict = 'candidate' AND r.status = 'accepted' AND r.text IS NOT NULL
      ORDER BY m.region_id`,
  ).iterate(sha, engineKey) as IterableIterator<{ regionId: string; text: string }>;
  let total = 0;
  for (const row of rows) {
    const lines = row.text.split('\n');
    const bytes = overlayEntryBytes(lines);
    if (total + bytes <= maxBytes) {
      total += bytes;
      out.push({ regionId: row.regionId, lines });
    }
    if (total >= maxBytes) break;
  }
  return out;
}

/** UTF-8 bytes of an overlay list (the shared budget measure). */
export function overlayBytes(entries: ReadonlyArray<{ lines: readonly string[] }>): number {
  return entries.reduce((n, e) => n + overlayEntryBytes(e.lines), 0);
}
