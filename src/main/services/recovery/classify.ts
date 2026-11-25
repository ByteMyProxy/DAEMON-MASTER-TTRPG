// #273 Phase 3: deterministic region classifier (research classifier.md §3, rules in order; thresholds as tuned
// there). The class only picks the formatter: the text is always emitted unless the region is furniture or has no
// text. The appendix §B.3 grep rule applies (no locale comparison, Intl, Date or random).
import type { RegionClass } from './types.js';
import type { RegionFeatures } from './features.js';

export interface Classification {
  cls: RegionClass;
  confidence: number;
  /** Fixed rule word (for the inventory row; never free text). */
  rule: string;
}

/** Classifies one region from its features; `template` is the book-level boilerplate verdict. */
export function classifyRegion(f: RegionFeatures, opts: { template: boolean }): Classification {
  if (opts.template) return { cls: 'furniture', confidence: 0.95, rule: 'boilerplate' };
  if (f.chars === 0) return { cls: 'art', confidence: 1, rule: 'no_text' };
  if (f.statSig >= 3) return { cls: 'stat_block', confidence: f.statSig === 4 ? 0.99 : 0.9, rule: 'stat_sig' };
  if (f.nLines > 0 && f.bareNum + f.letter >= 1) return { cls: 'furniture', confidence: 0.95, rule: 'markers_only' };
  if ((f.spacedShare >= 0.3 && f.nLines <= 6) || (f.shortShare >= 0.5 && f.digitShare < 0.2 && f.h <= 60)) {
    return { cls: 'text', confidence: 0.9, rule: 'shadow_banner' };
  }
  if (f.areaRatio >= 0.45 && f.nLines >= 30 && (f.repeatHeader >= 2 || f.arrowHeads >= 4)) {
    return { cls: 'composite', confidence: 0.8, rule: 'page_composite' };
  }
  if (f.medSize <= 4 && f.nLines >= 10) return { cls: 'text', confidence: 0.7, rule: 'form' };
  const scattered = f.nMarkers >= 5 && f.markerColMax <= 0.35 && f.markerRowMax <= 0.35;
  if ((scattered && f.gridScore < 0.6 && (f.bareNum + f.letter >= 0.3 || f.legend >= 2)) ||
      (f.legend >= 4 && f.nMarkers >= 3 && (f.pageRefs >= 3 || f.gridScore < 0.6))) {
    return { cls: 'map', confidence: scattered && f.legend >= 2 ? 0.9 : 0.75, rule: 'legend_markers' };
  }
  if (f.gridScore >= 0.6 && f.gridCols >= 2 && f.gridRows >= 2 && (f.gridRows >= 3 || f.maxCellsRow >= 4)) {
    return { cls: 'table', confidence: f.gridScore >= 0.8 ? 0.9 : 0.75, rule: 'grid' };
  }
  if (f.dupShare >= 0.5 || (f.nLines <= 4 && f.maxSize >= 18)) return { cls: 'text', confidence: 0.85, rule: 'shadow_large' };
  if (f.leaders >= 2 || f.longShare >= 0.3 || (f.nLines >= 10 && f.multiRowShare < 0.25)) {
    return { cls: 'text', confidence: 0.7, rule: 'long_lines' };
  }
  if (f.chars <= 160 && f.nLines <= 10) return { cls: 'text', confidence: 0.75, rule: 'short' };
  return { cls: 'unknown', confidence: 0.3, rule: 'fallthrough' };
}
