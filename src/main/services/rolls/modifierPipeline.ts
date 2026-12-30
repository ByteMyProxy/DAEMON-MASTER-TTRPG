/**
 * Server roll-modifier assembly (#468): `rollTerms` (`src/shared/combat/rollTerms.ts`, where the providers are registered) with what the
 * server does about a term out of bounds, and the pool of `POST /roll`.
 */
import { rollPool, checkAgainstDV } from '../../../shared/dice/index.js';
import type { PoolResult, RngFn } from '../../../shared/dice/index.js';
import { sumModifiers } from '../../../shared/dice/modifiers.js';
import type { RollModifier } from '../../../shared/dice/modifiers.js';
import { MODIFIER_PROVIDERS, rollTerms, type ModifierContext, type ModifierRegistry, type RollKind } from '../../../shared/combat/rollTerms.js';

export * from '../../../shared/combat/rollTerms.js';

const INJURIES_MISSING = '[modifiers] the injuries of the character are missing';
const PROVIDER_TERM_DROPPED = '[modifiers] provider term out of bounds dropped';

/**
 * An out-of-bounds provider term throws under tests and is dropped in production with one fixed log line (no term data), so it can
 * never fail the atomic unit with a 500.
 */
export function buildAppliedModifiers(
  kind: RollKind,
  ctx: ModifierContext,
  resolvedRequestTerms: readonly RollModifier[],
  registry: ModifierRegistry = MODIFIER_PROVIDERS,
): RollModifier[] {
  // #532: the character's row carries no injuries, so a caller that forgets them would drop their penalties without a word
  if (process.env.NODE_ENV === 'test' && kind !== 'initiative' && ctx.combatant?.kind === 'player' && ctx.injuries === undefined) throw new Error(INJURIES_MISSING);
  return rollTerms(kind, ctx, resolvedRequestTerms, registry, () => {
    if (process.env.NODE_ENV === 'test') throw new Error(PROVIDER_TERM_DROPPED);
    console.warn(PROVIDER_TERM_DROPPED);
  });
}

export interface SkillRollResult extends PoolResult {
  /** Present only when a DV was given (#471). */
  success?: boolean;
  stat: number;
  skill: number;
  /** Sum of applied_modifiers (back-compat). */
  modifier: number;
  applied_modifiers: RollModifier[];
}

/**
 * POST /roll body: pool of STAT + skill + d10 + the term sum. With a DV the result carries `success` (a tie fails);
 * without one (#471) `success` is absent.
 */
export function resolveSkillRoll(
  stat: number,
  skill: number,
  applied: readonly RollModifier[],
  dv?: number,
  rng?: RngFn,
): SkillRollResult {
  const modifier = sumModifiers(applied);
  const pool = rollPool(stat, skill, modifier, rng);
  const result: SkillRollResult = { ...pool, stat, skill, modifier, applied_modifiers: [...applied] };
  if (dv !== undefined) result.success = checkAgainstDV(pool.total, dv);
  return result;
}
