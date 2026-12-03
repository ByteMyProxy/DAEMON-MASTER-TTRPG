// #336 Phase 2: the eval engine. Classifier mode reproduces the research protocol (production computeFeatures +
// classifyRegion with the production findTemplates verdict, no ownership); compose mode runs production `compose()`
// and re-derives the rule word from the report's features. Results hold ids, class words and counts only.
// The appendix §B.3 grep rule applies (no locale comparison, Intl, Date or random).
import { contentWords, findTemplates, textWords } from '../boilerplate.js';
import { COMPOSE_REGION_OPS } from '../caps.js';
import { classifyRegion } from '../classify.js';
import { compose, type ComposeResult } from '../compose.js';
import { buildFragments, cmpStr, compareLines, computeFeatures, type RegionFeatures } from '../features.js';
import { OpsExceeded, reconstructGrid } from '../grid.js';
import { pageMarker, picToken, type RegionRecord, type TextLine } from '../types.js';
import { RECOVERY_VERSION } from '../version.js';
import { coarseOf, fineClassOfRule, nullFeaturesBucket } from './labels.js';
import { confusion, perBook } from './metrics.js';
import type { Confusion, FineClass, HarnessRegion, PredBucket, Prediction } from './types.js';

/** The fixed nonce of harness compose runs (16 hex). */
export const HARNESS_NONCE = 'a336a336a336a336';

const TABLE_OUTCOMES: ReadonlySet<string> = new Set(['table_high', 'table_medium', 'table_llm']);

function visibleSorted(lines: TextLine[]): TextLine[] {
  return lines.filter((l) => l.hidden === 0).sort(compareLines);
}

function isHighGrid(lines: TextLine[]): boolean {
  try {
    return reconstructGrid(buildFragments(lines), { n: 0, max: COMPOSE_REGION_OPS }).gate === 'high';
  } catch (err) {
    if (err instanceof OpsExceeded) return false;
    throw err;
  }
}

/** Classifier mode over one book: `findTemplates` over the raw visible lines, then features + rules per region. */
export function classifyBook(regions: HarnessRegion[]): Prediction[] {
  const lines = regions.map((r) => visibleSorted(r.lines));
  const templates = new Set(findTemplates(regions.map((r, i) => ({ page: r.page, lines: lines[i] })), (i) => isHighGrid(lines[i])).flat());
  return regions.map((r, i) => {
    const c = classifyRegion(computeFeatures(lines[i], r.bbox, r.pageSize), { template: templates.has(i) });
    return { key: r.key, book: r.book, page: r.page, cls: c.cls, rule: c.rule, fine: fineClassOfRule(c.rule), researchId: r.researchId };
  });
}

/** A Docling md stand-in: per page (ascending) its marker, then one `dm:pic` token per region in input order. */
export function syntheticDoclingMd(regions: HarnessRegion[]): string {
  const pages = [...new Set(regions.map((r) => r.page))].sort((a, b) => a - b);
  return pages.flatMap((p) => [pageMarker(p), '', ...regions.filter((r) => r.page === p).flatMap((r) => [picToken(r.key), ''])]).join('\n');
}

export interface ComposeEval {
  result: ComposeResult;
  predictions: Prediction[];
}

/**
 * Compose mode over one book (`doclingMd` null: `syntheticDoclingMd`). Rule re-derivation: `r0 =
 * classifyRegion(features, {template: false})`; the rule is `boilerplate` when the report says furniture and r0
 * does not, else r0's rule. A report without features gets `nullFeaturesBucket(outcome)` and no rule.
 */
export function composeBook(regions: HarnessRegion[], doclingMd: string | null): ComposeEval {
  const byKey = new Map(regions.map((r) => [r.key, r]));
  const records: RegionRecord[] = regions.map((r) => ({
    id: r.key, page: r.page, ordinal: r.ordinal, bbox: r.bbox, pageSize: r.pageSize,
    placement: r.placement ?? 'token', error: r.error ?? null, lines: r.lines,
  }));
  const result = compose(doclingMd ?? syntheticDoclingMd(regions), { regions: records }, RECOVERY_VERSION, HARNESS_NONCE);
  const predictions = result.regions.map((rep): Prediction => {
    const src = byKey.get(rep.id);
    let rule: string | null = null;
    let fine: PredBucket;
    if (rep.features === null) {
      fine = nullFeaturesBucket(rep.outcome);
    } else {
      const r0 = classifyRegion(rep.features as RegionFeatures, { template: false });
      rule = rep.cls === 'furniture' && r0.cls !== 'furniture' ? 'boilerplate' : r0.rule;
      fine = fineClassOfRule(rule);
    }
    return {
      key: rep.id, book: src?.book ?? '', page: rep.page, cls: rep.cls, rule, fine,
      outcome: rep.outcome, placement: rep.placement, researchId: src?.researchId,
    };
  });
  return { result, predictions };
}

export interface HarmReport {
  /** (a) unique content words of suppressed template copies absent from the md (compose's own count). */
  suppressedContentWords: number;
  /** (b) per gold class (`unlabelled` when none): placement-none regions and their content words absent from the md. */
  lostWordsByGold: Record<string, { regions: number; words: number }>;
  /** (c) labelled non-tables rendered with a table outcome (research ids when known, else region keys). */
  nonTablesAsTables: { count: number; ids: string[] };
  /** (c) unlabelled regions with a table outcome. */
  unlabelledTableOutcomes: number;
  /** (d) gold tables without a table outcome. */
  tablesNotAsTables: { count: number; ids: string[] };
}

/** The harm report of one compose run (counts and ids only). */
export function harm(regions: HarnessRegion[], result: ComposeResult, gold: Map<string, FineClass>): HarmReport {
  const byKey = new Map(regions.map((r) => [r.key, r]));
  const mdWords = textWords(result.md);
  const lost: Record<string, { regions: number; words: number }> = Object.create(null);
  const nonTables: string[] = [];
  const tablesNot: string[] = [];
  let unlabelledTables = 0;
  for (const rep of result.regions) {
    const g = gold.get(rep.id);
    const asTable = TABLE_OUTCOMES.has(rep.outcome);
    if (rep.placement === 'none') {
      const src = byKey.get(rep.id);
      const words = src ? [...contentWords(src.lines.filter((l) => l.hidden === 0))].filter((w) => !mdWords.has(w)).length : 0;
      const k = g ?? 'unlabelled';
      const cell = lost[k] ?? (lost[k] = { regions: 0, words: 0 });
      cell.regions++;
      cell.words += words;
    }
    const shownId = byKey.get(rep.id)?.researchId ?? rep.id;
    if (g === undefined) {
      if (asTable) unlabelledTables++;
    } else if (g !== 'table' && asTable) {
      nonTables.push(shownId);
    } else if (g === 'table' && !asTable) {
      tablesNot.push(shownId);
    }
  }
  nonTables.sort(cmpStr);
  tablesNot.sort(cmpStr);
  return {
    suppressedContentWords: result.suppressed_content_words,
    lostWordsByGold: lost,
    nonTablesAsTables: { count: nonTables.length, ids: nonTables },
    unlabelledTableOutcomes: unlabelledTables,
    tablesNotAsTables: { count: tablesNot.length, ids: tablesNot },
  };
}

export type EvalMode = 'classifier' | 'compose' | 'both';

export interface BookInput {
  book: string;
  regions: HarnessRegion[];
  /** Gold fine class by region key (empty: unlabelled book). */
  gold: Map<string, FineClass>;
  /** Research predictions by region key (research import only). */
  researchPred: Map<string, FineClass> | null;
  doclingMd: string | null;
}

export interface DriftRow {
  /** The research id when known, else the region key. */
  id: string;
  research: FineClass;
  production: PredBucket;
}

export interface ModeEval {
  regions: number;
  labelled: number;
  predictions: Prediction[];
  fine: Confusion;
  coarse: Confusion;
  perBook: Record<string, { ok: number; n: number }>;
  ruleCalibration: Record<string, { ok: number; n: number }>;
  distribution: { fine: Record<string, number>; rule: Record<string, number>; outcome: Record<string, number> };
  drift: DriftRow[];
  /** Compose mode only, per book. */
  harm?: Record<string, HarmReport>;
}

export interface EvalResult {
  mode: EvalMode;
  books: string[];
  classifier?: ModeEval;
  compose?: ModeEval;
}

function bump(m: Record<string, number>, k: string): void {
  m[k] = (m[k] ?? 0) + 1;
}

function coarseBucket(p: PredBucket): string {
  return p === 'error' ? 'error' : coarseOf(p);
}

function modeEval(books: BookInput[], predsOf: (b: BookInput) => Prediction[], harmOf?: (b: BookInput) => HarmReport): ModeEval {
  const predictions: Prediction[] = [];
  const fineRows: Array<{ book: string; gold: string; pred: string }> = [];
  const coarseRows: Array<{ gold: string; pred: string }> = [];
  const calibration: Record<string, { ok: number; n: number }> = Object.create(null);
  const distribution = { fine: Object.create(null), rule: Object.create(null), outcome: Object.create(null) } as ModeEval['distribution'];
  const drift: DriftRow[] = [];
  const harmByBook: Record<string, HarmReport> = Object.create(null);
  for (const b of books) {
    const preds = predsOf(b);
    for (const p of preds) {
      predictions.push(p);
      bump(distribution.fine, p.fine);
      bump(distribution.rule, p.rule ?? '(none)');
      if (p.outcome !== undefined) bump(distribution.outcome, p.outcome);
      const g = b.gold.get(p.key);
      if (g !== undefined) {
        fineRows.push({ book: b.book, gold: g, pred: p.fine });
        coarseRows.push({ gold: coarseOf(g), pred: coarseBucket(p.fine) });
        const cal = calibration[p.rule ?? '(none)'] ?? (calibration[p.rule ?? '(none)'] = { ok: 0, n: 0 });
        cal.n++;
        if (g === p.fine) cal.ok++;
      }
      const rp = b.researchPred?.get(p.key);
      if (rp !== undefined && rp !== p.fine) drift.push({ id: p.researchId ?? p.key, research: rp, production: p.fine });
    }
    if (harmOf) harmByBook[b.book] = harmOf(b);
  }
  return {
    regions: predictions.length,
    labelled: fineRows.length,
    predictions,
    fine: confusion(fineRows),
    coarse: confusion(coarseRows),
    perBook: perBook(fineRows),
    ruleCalibration: calibration,
    distribution,
    drift,
    ...(harmOf ? { harm: harmByBook } : {}),
  };
}

/** Evaluates the books in the given mode(s). */
export function evaluateBooks(books: BookInput[], mode: EvalMode): EvalResult {
  const out: EvalResult = { mode, books: books.map((b) => b.book) };
  if (mode === 'classifier' || mode === 'both') out.classifier = modeEval(books, (b) => classifyBook(b.regions));
  if (mode === 'compose' || mode === 'both') {
    const runs = new Map<string, ComposeEval>();
    const run = (b: BookInput): ComposeEval => {
      let c = runs.get(b.book);
      if (!c) runs.set(b.book, (c = composeBook(b.regions, b.doclingMd)));
      return c;
    };
    out.compose = modeEval(books, (b) => run(b).predictions, (b) => harm(b.regions, run(b).result, b.gold));
  }
  return out;
}
