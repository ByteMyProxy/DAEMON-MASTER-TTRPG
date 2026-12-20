// #332 (plan .omc/02_plans/resolved/issue-332.md Phase 1, F1): the one home of the LLM-assist eligibility rules.
// Pure: no DB or fs imports. Every SQL that selects regions with an applicable cached answer builds its WHERE from
// `applicableAnswerWhere`; no other SQL restates the predicate.
import type { Bbox, EncodedLine, RegionClass, RegionOutcome } from '../types.js';

/** Outcomes a region is asked for (and a live patch replaces). */
export const ASK_OUTCOMES: readonly RegionOutcome[] = Object.freeze(['table_medium', 'lines_low'] as const);
/** Outcomes an overlay entry may apply to: the asked ones plus an already applied answer. */
export const OVERLAY_OUTCOMES: readonly RegionOutcome[] = Object.freeze([...ASK_OUTCOMES, 'table_llm' as const]);
/** Classes compose renders as tables, the only ones an answer can replace. */
export const LLM_CLASSES: readonly RegionClass[] = Object.freeze(['table', 'composite', 'unknown'] as const);

export function isAskOutcome(outcome: string): boolean {
  return (ASK_OUTCOMES as readonly string[]).includes(outcome);
}

export function isLlmClass(cls: string): boolean {
  return (LLM_CLASSES as readonly string[]).includes(cls);
}

const ALIAS_RE = /^[a-z_][a-z0-9_]{0,31}$/;

/**
 * The region-has-an-applicable-answer predicate over `document_picture_regions` alias `alias` (a code constant,
 * never input): lines stored, hash known, no note, and an accepted answer for its content hash. `unapplied` adds
 * `outcome <> 'table_llm'`. Class and outcome are deliberately not filtered here (F4): callers gate them where they act.
 */
export function applicableAnswerWhere(alias: string, opts: { unapplied: boolean }): string {
  if (!ALIAS_RE.test(alias)) throw new Error('applicableAnswerWhere: invalid alias');
  const a = alias;
  const base =
    `${a}.lines_json IS NOT NULL AND ${a}.content_hash IS NOT NULL AND ${a}.llm_note IS NULL AND EXISTS ` +
    `(SELECT 1 FROM region_llm_answers x WHERE x.content_hash = ${a}.content_hash AND x.status = 'accepted')`;
  return opts.unapplied ? `${base} AND ${a}.outcome <> 'table_llm'` : base;
}

/** `n` comma-separated `?` placeholders. */
export const IN = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

/**
 * A region the queue asks for (A11, S1), over alias `r`: stored lines, LLM class, asked outcome, kept hash usable, no
 * answer yet. Bind `askableParams(promptVersion, model)` (#311: shared by the queue and the release gate runner).
 */
export const ASKABLE_WHERE =
  `r.lines_json IS NOT NULL AND r.content_hash IS NOT NULL
   AND r.class IN (${IN(LLM_CLASSES.length)}) AND r.outcome IN (${IN(ASK_OUTCOMES.length)})
   AND (r.kept_hash IS NULL OR r.kept_hash = r.content_hash)
   AND NOT EXISTS (SELECT 1 FROM region_llm_answers x WHERE x.content_hash = r.content_hash
                     AND ((x.prompt_version = ? AND x.model = ?) OR x.status = 'accepted'))`;
export const askableParams = (promptVersion: number, model: string): unknown[] =>
  [...LLM_CLASSES, ...ASK_OUTCOMES, promptVersion, model];

/**
 * #397 (A8a): a region the queue never asks because its kept lines differ from its stored lines (A11), over alias
 * `r`: stored lines, LLM class, ask outcome, `kept_hash` set and different, and no accepted answer for its hash (so
 * the release gate's "never asked" note is literally true). Bind `keptMismatchParams()`.
 */
export const KEPT_MISMATCH_WHERE =
  `r.lines_json IS NOT NULL AND r.content_hash IS NOT NULL
   AND r.class IN (${IN(LLM_CLASSES.length)}) AND r.outcome IN (${IN(ASK_OUTCOMES.length)})
   AND r.kept_hash IS NOT NULL AND r.kept_hash <> r.content_hash
   AND NOT EXISTS (SELECT 1 FROM region_llm_answers x WHERE x.content_hash = r.content_hash AND x.status = 'accepted')`;
export const keptMismatchParams = (): unknown[] => [...LLM_CLASSES, ...ASK_OUTCOMES];

/** A region row's stored lines and bbox, or null when either does not parse to the expected shape. */
export function parseRegion(json: { lines_json: string | null; bbox_json: string } | undefined): { lines: EncodedLine[]; bbox: Bbox } | null {
  if (!json || typeof json.lines_json !== 'string') return null;
  try {
    const lines = JSON.parse(json.lines_json) as unknown;
    const bbox = JSON.parse(json.bbox_json) as unknown;
    if (!Array.isArray(lines) || !lines.every((l) => Array.isArray(l))) return null;
    if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every((v) => typeof v === 'number')) return null;
    return { lines: lines as EncodedLine[], bbox: bbox as Bbox };
  } catch {
    return null;
  }
}
