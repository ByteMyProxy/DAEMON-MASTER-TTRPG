// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 2-3, D6, E2, E5): which regions an OCR pass reads. Pure.
//
// A region is selectable when its report says class `unknown` and outcome `no_text` (or `text_ocr`, a recompose of
// an already OCR'd region), and at the current engine key it has no mapping, a `capped` mapping, a `failed` mapping
// with attempts below `OCR_MAX_ATTEMPTS`, or a `candidate` mapping whose crop hash has no results row (E2). Outcome
// `no_text` already implies no error (compose sets `error` when the region has one); an `art` region with kept lines
// is never selected (D6).
import { OCR_MAX_ATTEMPTS, OCR_MAX_RENDERS_PER_BOOK } from '../caps.js';

export interface OcrTargetRegion {
  id: string;
  page: number;
  ordinal: number;
  cls: string;
  outcome: string;
}

export interface OcrMappingState {
  verdict: string;
  attempts: number;
  /** A `region_ocr_results` row exists for the mapping's crop hash at the engine key. */
  hasResult: boolean;
}

const SELECTABLE_OUTCOMES: readonly string[] = ['no_text', 'text_ocr'];

/** True for a region report OCR may read (class and outcome only). */
export function ocrSelectableReport(r: { cls: string; outcome: string }): boolean {
  return r.cls === 'unknown' && SELECTABLE_OUTCOMES.includes(r.outcome);
}

function needsWork(m: OcrMappingState | undefined): boolean {
  if (!m) return true;
  if (m.verdict === 'capped') return true;
  if (m.verdict === 'failed') return m.attempts < OCR_MAX_ATTEMPTS;
  if (m.verdict === 'candidate') return !m.hasResult;
  return false;
}

/** The selectable regions in (page, ordinal, id) order. */
export function selectOcrTargets<T extends OcrTargetRegion>(regions: readonly T[], mappings: ReadonlyMap<string, OcrMappingState>): T[] {
  return regions
    .filter((r) => ocrSelectableReport(r) && needsWork(mappings.get(r.id)))
    .sort((a, b) => a.page - b.page || a.ordinal - b.ordinal || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The first `max` targets are read; the rest are mapped `capped`. */
export function applyRenderCap<T>(targets: readonly T[], max: number = OCR_MAX_RENDERS_PER_BOOK): { read: T[]; capped: T[] } {
  return { read: targets.slice(0, max), capped: targets.slice(max) };
}

/** Of the candidate ids, the first `remaining` run the engine and the rest are returned `capped`. */
export function applyEngineCap<T>(candidates: readonly T[], remaining: number): { run: T[]; capped: T[] } {
  const n = Math.max(0, Math.min(remaining, candidates.length));
  return { run: candidates.slice(0, n), capped: candidates.slice(n) };
}
