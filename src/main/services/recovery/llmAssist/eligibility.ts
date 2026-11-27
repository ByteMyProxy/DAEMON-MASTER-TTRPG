// #332 (plan .omc/02_plans/resolved/issue-332.md Phase 1, F1): the one home of the LLM-assist eligibility rules.
// Pure: no DB or fs imports. Every SQL that selects regions with an applicable cached answer builds its WHERE from
// `applicableAnswerWhere`; no other SQL restates the predicate.
import type { RegionClass, RegionOutcome } from '../types.js';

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
