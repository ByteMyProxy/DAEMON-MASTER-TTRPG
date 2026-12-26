/**
 * Server roll-modifier assembly (#468). Every app-made pool roll on the server gets its term list here: the derived
 * terms of the providers registered for its roll kind (registry order), then the request terms the route already
 * validated and resolved (`validateRequestModifiers` + `resolveSituational`), then `combineTerms`.
 *
 * Registration rule: a new modifier source appends a provider to MODIFIER_PROVIDERS for its roll kind and touches no
 * route. Providers are synchronous and pure over already-read state (they run inside the atomic attack unit, where no
 * `await` is allowed); they may read through synchronous readers on the context, never a Promise. The registry covers
 * additive pool terms only: rules that change an input (the worn-armor penalty on REF/DEX/MOVE, Humanity on EMP) stay
 * outside it and go through `effectiveStat` (`src/shared/combat/derivedStats.ts`, #470). A Skill Chip (#550) is a term: what it
 * gives over the character's own level, so a roll shows both.
 */
import { rollPool, checkAgainstDV } from '../../../shared/dice/index.js';
import type { PoolResult, RngFn } from '../../../shared/dice/index.js';
import {
  ROLL_MODIFIER_SOURCES,
  MODIFIER_LIMITS,
  cleanModifierLabel,
  combineTerms,
  sumModifiers,
} from '../../../shared/dice/modifiers.js';
import type { RollModifier } from '../../../shared/dice/modifiers.js';
import { AIMED_SHOT_MODIFIER, EXCELLENT_QUALITY_MODIFIER, WOUND_ACTION_PENALTY } from '../../../shared/combat/rules.js';
import type { AttackKind, WoundState } from '../../../shared/combat/rules.js';
import { GRAPPLE_PENALTY } from '../../../shared/combat/grapple.js';
import type { WeaponQuality } from '../../../shared/combat/derivedStats.js';
import type { CombatantView, GrappleView } from '../../../shared/types/combat.js';

export type RollKind = 'attack' | 'defense' | 'skill_check' | 'initiative';

/** What a provider may read (#470 extends it). Synchronous values and readers only. */
export interface ModifierContext {
  combatant?: CombatantView;
  aimed?: boolean;
  attackKind?: AttackKind;
  /** The roller's wound state (#470), already read by the caller. */
  wound?: WoundState | null;
  /** The attacking weapon's quality: the player's inventory row (#470) or the NPC row (#649). */
  weaponQuality?: WeaponQuality;
  /** The Initiative term of the character's Speedware (#548), read by the caller. */
  speedware?: RollModifier;
  /** The Skill bonuses of the character's cyberware on this check (#549), read by the caller. */
  cyberware?: readonly RollModifier[];
  /** What a Skill Chip adds to the character's own level in this Skill (#550), read by the caller. */
  chip?: RollModifier | null;
  /** What the character's cyberoptics add to this attack (#551), its conditions already checked by the caller. */
  attackGear?: readonly RollModifier[];
  /** A working Pain Editor (#550): Seriously Wounded costs nothing. */
  painless?: boolean;
  /** #526: the roller's side of a Grapple, where `combatant` is not their own row. */
  grappled?: GrappleView['role'];
}

export type ModifierProvider = (ctx: ModifierContext) => RollModifier[];

export type ModifierRegistry = Readonly<Record<RollKind, readonly ModifierProvider[]>>;

/** Aimed Shot (Core Rulebook PDF p.728): one named term on an aimed attack. */
export const aimedShotProvider: ModifierProvider = (ctx) =>
  ctx.aimed ? [{ source: 'aimed', label: 'Aimed Shot', value: AIMED_SHOT_MODIFIER }] : [];

const PAIN_EDITOR_LABEL = 'Seriously Wounded (Pain Editor)';

/**
 * Wound state (#470, Core Rulebook PDF p.187, p.221): Seriously Wounded -2, Mortally Wounded -4 to every Action. Per the
 * FAQ (p.2) never on Initiative or Death Saves, so it is not registered for `initiative`. A Pain Editor (#550, p.361) takes
 * the first away; the term stays with value 0, so the roll says why nothing was lost.
 */
export const woundProvider: ModifierProvider = (ctx) => {
  if (ctx.wound === 'serious' && ctx.painless) return [{ source: 'wound', label: PAIN_EDITOR_LABEL, value: 0 }];
  if (ctx.wound === 'serious') return [{ source: 'wound', label: 'Seriously Wounded', value: WOUND_ACTION_PENALTY.serious }];
  if (ctx.wound === 'mortal') return [{ source: 'wound', label: 'Mortally Wounded', value: WOUND_ACTION_PENALTY.mortal }];
  return [];
};

/** Excellent Quality weapon (#470, Core Rulebook PDF p.343): +1 to the attack check. Poor quality jams, no term. */
export const qualityProvider: ModifierProvider = (ctx) =>
  ctx.weaponQuality === 'excellent' ? [{ source: 'quality', label: 'Excellent Quality', value: EXCELLENT_QUALITY_MODIFIER }] : [];

/** Speedware (#548, Core Rulebook PDF p.360): Initiative only. */
export const speedwareProvider: ModifierProvider = (ctx) => (ctx.speedware ? [ctx.speedware] : []);

/** Skill bonuses of cyberware (#549, Core Rulebook PDF p.359-368): the player's own Skill Checks only. */
export const cyberwareSkillProvider: ModifierProvider = (ctx) => [...(ctx.cyberware ?? [])];

/** Skill Chip (#550, Core Rulebook PDF p.361): the character's own checks with that Skill, attacks and Evasion included. */
export const chipProvider: ModifierProvider = (ctx) => (ctx.chip ? [ctx.chip] : []);

/** Targeting Scope, TeleOptics (#551, Core Rulebook PDF p.362): the player's own attacks only. */
export const attackGearProvider: ModifierProvider = (ctx) => [...(ctx.attackGear ?? [])];

/** Grapple (#526, Core Rulebook PDF p.178): both sides, on every Action; like the wound penalty never on Initiative or Death Saves. */
export const grappleProvider: ModifierProvider = (ctx) => {
  const role = ctx.combatant?.grapple?.role ?? ctx.grappled;
  return role === undefined ? [] : [{ source: 'grapple', label: role === 'attacker' ? 'Grappling' : 'Grappled', value: GRAPPLE_PENALTY }];
};

export const MODIFIER_PROVIDERS: ModifierRegistry = Object.freeze({
  attack: Object.freeze([aimedShotProvider, woundProvider, qualityProvider, chipProvider, attackGearProvider, grappleProvider]),
  defense: Object.freeze([woundProvider, chipProvider, grappleProvider]),
  skill_check: Object.freeze([woundProvider, cyberwareSkillProvider, chipProvider, grappleProvider]),
  initiative: Object.freeze([speedwareProvider]),
});

const PROVIDER_TERM_DROPPED = '[modifiers] provider term out of bounds dropped';

/**
 * A provider term rebuilt from exactly `{source, label, value[, stack_group]}`, or null when it fails the term bounds
 * (integer -10..10, a source of the fixed set, a non-blank label capped at 60 code points).
 */
export function checkedProviderTerm(t: RollModifier): RollModifier | null {
  if (typeof t !== 'object' || t === null) return null;
  const source = ROLL_MODIFIER_SOURCES.find(s => s === t.source);
  const label = cleanModifierLabel(t.label);
  const v = t.value;
  if (source === undefined || label === null || typeof v !== 'number' || !Number.isInteger(v)
    || v < MODIFIER_LIMITS.value[0] || v > MODIFIER_LIMITS.value[1]) return null;
  const out: RollModifier = { source, label, value: v };
  if (typeof t.stack_group === 'string' && t.stack_group !== '') out.stack_group = t.stack_group;
  return out;
}

/**
 * Provider terms (registry order), then the resolved request terms, through combineTerms. An out-of-bounds provider
 * term throws under tests and is dropped in production with one fixed log line (no term data), so it can never fail
 * the atomic unit with a 500.
 */
export function buildAppliedModifiers(
  kind: RollKind,
  ctx: ModifierContext,
  resolvedRequestTerms: readonly RollModifier[],
  registry: ModifierRegistry = MODIFIER_PROVIDERS,
): RollModifier[] {
  const terms: RollModifier[] = [];
  for (const provider of registry[kind]) {
    for (const raw of provider(ctx)) {
      const t = checkedProviderTerm(raw);
      if (t === null) {
        if (process.env.NODE_ENV === 'test') throw new Error(PROVIDER_TERM_DROPPED);
        console.warn(PROVIDER_TERM_DROPPED);
        continue;
      }
      terms.push(t);
    }
  }
  for (const t of resolvedRequestTerms) terms.push(t);
  return combineTerms(terms);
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
