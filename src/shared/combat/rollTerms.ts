/**
 * Which named terms a roll takes by itself (#468, #470), shared by the server that rolls and the window that shows the odds (#785): the
 * derived terms of the providers registered for the roll kind (registry order), then the request terms, then `combineTerms`.
 *
 * Registration rule: a new modifier source appends a provider to MODIFIER_PROVIDERS for its roll kind and touches no
 * route. Providers are synchronous and pure over already-read state (they run inside the atomic attack unit, where no
 * `await` is allowed); they may read through synchronous readers on the context, never a Promise. The registry covers
 * additive pool terms only: rules that change an input (the worn-armor penalty on REF/DEX/MOVE, Humanity on EMP) stay
 * outside it and go through `effectiveStat` (`derivedStats.ts`, #470). A Skill Chip (#550) is a term: what it
 * gives over the character's own level, so a roll shows both.
 */
import { ROLL_MODIFIER_SOURCES, MODIFIER_LIMITS, cleanModifierLabel, combineTerms } from '../dice/modifiers.js';
import type { RollModifier } from '../dice/modifiers.js';
import { AIMED_SHOT_MODIFIER, EXCELLENT_QUALITY_MODIFIER, WOUND_ACTION_PENALTY } from './rules.js';
import type { AttackKind, WoundState } from './rules.js';
import { fearTerm } from './facedown.js';
import { GRAPPLE_PENALTY } from './grapple.js';
import { injuryTerms, type InjuredRoll } from './injuryEffects.js';
import type { WeaponQuality } from './derivedStats.js';
import type { ActiveCriticalInjury } from '../types/character.js';
import type { CombatantView, GrappleView } from '../types/combat.js';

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
  /** What street drugs and addictions do to this check (#612), read by the caller. */
  drug?: readonly RollModifier[];
  /** A working Pain Editor (#550) or a street drug (#612): Seriously Wounded costs nothing. */
  painless?: boolean;
  /** What a Role Ability of the character adds (#505), read by the caller for this very roll. */
  role?: RollModifier;
  /** #526: the roller's side of a Grapple, where `combatant` is not their own row. */
  grappled?: GrappleView['role'];
  /** #626: the roll is for an Action against somebody the roller lost a Facedown to. Only the caller knows whom it is against. */
  afraid?: boolean;
  /** #532: the roller's Critical Injuries. The character's always come from the caller, since their row has none on the server; an NPC's are on the row. */
  injuries?: readonly ActiveCriticalInjury[];
  /** #532: the Skill that is rolled, and what the roll involves. */
  skill?: string;
  involves?: InjuredRoll['involves'];
}

export type ModifierProvider = (ctx: ModifierContext) => RollModifier[];

export type ModifierRegistry = Readonly<Record<RollKind, readonly ModifierProvider[]>>;

/** Aimed Shot (Core Rulebook PDF p.728): one named term on an aimed attack. */
export const aimedShotProvider: ModifierProvider = (ctx) =>
  ctx.aimed ? [{ source: 'aimed', label: 'Aimed Shot', value: AIMED_SHOT_MODIFIER }] : [];

const IGNORED_LABEL = 'Seriously Wounded (ignored)';

/**
 * Wound state (#470, Core Rulebook PDF p.187, p.221): Seriously Wounded -2, Mortally Wounded -4 to every Action. Per the
 * FAQ (p.2) never on Initiative or Death Saves, so it is not registered for `initiative`. A Pain Editor (#550, p.361) or a street drug (#612, p.228) takes
 * the first away; the term stays with value 0, so the roll says why nothing was lost.
 */
export const woundProvider: ModifierProvider = (ctx) => {
  if (ctx.wound === 'serious' && ctx.painless) return [{ source: 'wound', label: IGNORED_LABEL, value: 0 }];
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

/** Street drugs (#612, Core Rulebook PDF p.228-230): like cyberware on the character's own Skill Checks only. */
export const drugProvider: ModifierProvider = (ctx) => [...(ctx.drug ?? [])];

/** Combat Awareness (#505, Core Rulebook PDF p.147): the character's own Initiative, attacks and Perception Checks. */
export const roleProvider: ModifierProvider = (ctx) => (ctx.role ? [ctx.role] : []);

/** Skill Chip (#550, Core Rulebook PDF p.361): the character's own checks with that Skill, attacks and Evasion included. */
export const chipProvider: ModifierProvider = (ctx) => (ctx.chip ? [ctx.chip] : []);

/** Targeting Scope, TeleOptics (#551, Core Rulebook PDF p.362): the player's own attacks only. */
export const attackGearProvider: ModifierProvider = (ctx) => [...(ctx.attackGear ?? [])];

/** Grapple (#526, Core Rulebook PDF p.178): both sides, on every Action; like the wound penalty never on Initiative or Death Saves. */
export const grappleProvider: ModifierProvider = (ctx) => {
  const role = ctx.combatant?.grapple?.role ?? ctx.grappled;
  return role === undefined ? [] : [{ source: 'grapple', label: role === 'attacker' ? 'Grappling' : 'Grappled', value: GRAPPLE_PENALTY }];
};

/** Facedown (#626, Core Rulebook PDF p.195): the loser's own Actions against that opponent, never a defense. */
export const fearProvider: ModifierProvider = (ctx) => (ctx.afraid ? [fearTerm()] : []);

/**
 * Critical Injuries (#532, Core Rulebook PDF p.187-189, FAQ p.2): on attacks, defenses and checks like the wound penalty, never on Initiative.
 * A Defense (#582) has no body: only the injuries of the character who runs it count, which the caller gives.
 */
const injuryProvider = (kind: InjuredRoll['kind']): ModifierProvider => (ctx) => {
  const row = ctx.combatant?.kind === 'npc' && ctx.combatant.defense_spot === null ? ctx.combatant.critical_injuries : undefined;
  return injuryTerms(ctx.injuries ?? row, { kind, attackKind: ctx.attackKind, skill: ctx.skill, involves: ctx.involves });
};

export const MODIFIER_PROVIDERS: ModifierRegistry = Object.freeze({
  attack: Object.freeze([aimedShotProvider, woundProvider, qualityProvider, chipProvider, attackGearProvider, roleProvider, grappleProvider, fearProvider, injuryProvider('attack')]),
  defense: Object.freeze([woundProvider, chipProvider, grappleProvider, injuryProvider('defense')]),
  skill_check: Object.freeze([woundProvider, cyberwareSkillProvider, drugProvider, chipProvider, roleProvider, grappleProvider, fearProvider, injuryProvider('skill_check')]),
  initiative: Object.freeze([speedwareProvider, roleProvider]),
});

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

/** The terms of one roll. `dropped`: told about a provider term out of bounds, which is left out. */
export function rollTerms(
  kind: RollKind, ctx: ModifierContext, resolvedRequestTerms: readonly RollModifier[],
  registry: ModifierRegistry = MODIFIER_PROVIDERS, dropped?: () => void,
): RollModifier[] {
  const terms: RollModifier[] = [];
  for (const provider of registry[kind]) {
    for (const raw of provider(ctx)) {
      const t = checkedProviderTerm(raw);
      if (t === null) dropped?.();
      else terms.push(t);
    }
  }
  return combineTerms([...terms, ...resolvedRequestTerms]);
}
