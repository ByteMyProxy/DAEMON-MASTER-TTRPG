// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 4, A1, D6, D7): when an OCR overlay entry applies to a region,
// and the shared overlay byte budget (LLM entries first, then OCR, against one `LLM_ASSIST_OVERLAY_MAX_BYTES`). Pure:
// imported by compose, the compose child and the parent.
import { LLM_ASSIST_OVERLAY_MAX_BYTES } from '../caps.js';

/** One accepted OCR text for a region: the self-checked lines, no label. */
export interface OcrOverlayEntry {
  regionId: string;
  lines: string[];
}

/** UTF-8 bytes of an entry's lines joined by `\n` (the #332 budget measure). */
export function overlayEntryBytes(lines: readonly string[]): number {
  return Buffer.byteLength(lines.join('\n'));
}

/**
 * The OCR branch applies only to a region of class `unknown` with outcome `no_text` and no error (no text-layer line
 * kept) and an entry with at least one line. An `art` region with kept lines never takes it (D6). The release gate's
 * image-table rule (`scripts/release-gate.ts` evaluateRun) exempts `unknown` + `text_ocr` because only this branch
 * writes it; widening this condition widens that exemption too.
 */
export function ocrOverlayApplies(
  region: { cls: string; outcome: string; error: string | null },
  entry: { lines: readonly string[] } | undefined,
): boolean {
  return region.cls === 'unknown' && region.outcome === 'no_text' && region.error === null && entry !== undefined && entry.lines.length > 0;
}

/**
 * Walks `entries` in order, keeping one only while the running total stays <= `maxBytes` (a non-fitting entry is
 * skipped) and stopping as soon as the budget is used up.
 */
export function selectOcrWithinBudget<T extends { lines: readonly string[] }>(entries: readonly T[], maxBytes: number): T[] {
  const out: T[] = [];
  if (maxBytes <= 0) return out;
  let total = 0;
  for (const e of entries) {
    const bytes = overlayEntryBytes(e.lines);
    if (total + bytes <= maxBytes) {
      total += bytes;
      out.push(e);
    }
    if (total >= maxBytes) break;
  }
  return out;
}

/** A1: one budget, LLM entries first, then OCR entries with what is left. */
export function combineOverlays<L extends { lines: readonly string[] }, O extends { lines: readonly string[] }>(
  llm: readonly L[],
  ocr: readonly O[],
  maxBytes: number = LLM_ASSIST_OVERLAY_MAX_BYTES,
): { llm: L[]; ocr: O[] } {
  const keptLlm = selectOcrWithinBudget(llm, maxBytes);
  const used = keptLlm.reduce((n, e) => n + overlayEntryBytes(e.lines), 0);
  return { llm: keptLlm, ocr: selectOcrWithinBudget(ocr, Math.max(0, maxBytes - used)) };
}
