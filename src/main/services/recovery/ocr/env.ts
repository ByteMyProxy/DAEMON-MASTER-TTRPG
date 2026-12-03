// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 2, A7): the engine-run cap per book from
// `OCR_MAX_REGIONS_PER_BOOK`. Same grammar as `parseAssistCap` (#332), clamped to `OCR_MAX_RENDERS_PER_BOOK`; `'0'`
// switches OCR off (no render, no engine run). Pure apart from one fixed log line.
import { OCR_DEFAULT_MAX_REGIONS, OCR_MAX_RENDERS_PER_BOOK } from '../caps.js';

const CAP_RE = /^\d{1,9}$/;

/** Unset or empty -> `def`; not 1-9 digits -> `def` (one fixed log); else `min(n, OCR_MAX_RENDERS_PER_BOOK)`. */
export function parseOcrCap(raw: string | undefined, def: number = OCR_DEFAULT_MAX_REGIONS): number {
  if (raw === undefined || raw === '') return def;
  if (!CAP_RE.test(raw)) {
    console.warn('[ocr] invalid cap, using default');
    return def;
  }
  return Math.min(Number(raw), OCR_MAX_RENDERS_PER_BOOK);
}

/** Engine runs per book (per pass) from the environment. */
export function ocrCap(env: NodeJS.ProcessEnv = process.env): number {
  return parseOcrCap(env.OCR_MAX_REGIONS_PER_BOOK, OCR_DEFAULT_MAX_REGIONS);
}

/** False when the cap is 0 (the off switch): no crop is rendered and no child is spawned. */
export function ocrEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return ocrCap(env) > 0;
}
