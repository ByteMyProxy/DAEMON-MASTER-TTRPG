// #336: types of the dev-only region-classification harness (plan .omc/02_plans/resolved/issue-336.md). Nothing
// here is imported by the server. Coordinates are integer tenths of a point (recovery/types.ts).
// The appendix §B.3 grep rule applies (no locale comparison, Intl, Date or random).
import type { Bbox, Placement, RegionClass, RegionErrorCode, TextLine } from '../types.js';

/** The research labelling vocabulary after `RESEARCH_LABEL_MERGE` (heading/caption -> label). */
export type FineClass =
  | 'prose' | 'label' | 'form' | 'furniture' | 'table' | 'stat_block' | 'map' | 'composite' | 'art' | 'unknown';

/** A predicted bucket: a fine class, or `error` for a compose-mode region in error (always wrong). */
export type PredBucket = FineClass | 'error';

/** One line of a research `regions-<book>.jsonl` region, in points (top-left origin). */
export interface ResearchLine {
  x: number;
  y: number;
  w: number;
  h: number;
  t: string;
  size: number;
  font?: string;
  weight?: string;
  style?: string;
  wmode?: number;
}

/** One region the harness scores: research import or a fresh export, coordinates in tenths. */
export interface HarnessRegion {
  /** 64-hex region id (`regionId`). */
  key: string;
  book: string;
  page: number;
  ordinal: number;
  bbox: Bbox;
  /** `[width, height]` in tenths. */
  pageSize: [number, number];
  lines: TextLine[];
  /** The research id (`book:page:idx`) when imported from the research set. */
  researchId?: string;
  /** Export only: the production record's placement and error (absent: `token`, no error). */
  placement?: Placement;
  error?: RegionErrorCode | null;
}

/** A located region for label matching. */
export interface Located {
  id: string;
  page: number;
  bbox: Bbox;
}

export interface MatchPair {
  labelled: string;
  produced: string;
  /** Max absolute edge difference in tenths. */
  delta: number;
}

export interface MatchReport {
  pairs: MatchPair[];
  unmatchedLabels: string[];
  unmatchedRegions: string[];
}

export interface ClassStats {
  tp: number;
  fp: number;
  fn: number;
  /** Gold count (tp + fn). */
  n: number;
  precision: number;
  recall: number;
}

export interface Confusion {
  /** Every class seen as gold or prediction, ordinal order. */
  classes: string[];
  /** `matrix[gold][pred]` counts (absent cells are 0). */
  matrix: Record<string, Record<string, number>>;
  n: number;
  correct: number;
  accuracy: number;
  perClass: Record<string, ClassStats>;
}

/** One region's prediction in either mode. */
export interface Prediction {
  key: string;
  book: string;
  page: number;
  /** Production class (compose mode: the report's class; `error` regions keep `unknown`). */
  cls: RegionClass;
  /** Rule word, or null when compose reported no features. */
  rule: string | null;
  fine: PredBucket;
  /** Compose mode only. */
  outcome?: string;
  placement?: string;
  researchId?: string;
}

export interface GoldLabel {
  id: string;
  label: FineClass;
}
