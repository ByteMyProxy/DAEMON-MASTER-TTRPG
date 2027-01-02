/**
 * What both sides of an attack roll (#272, #470, #582), before any die: the server rolls it (`CombatService.rollAttack`), the window
 * works out the odds from it (#785). Core Rulebook PDF p.170-178, FAQ p.13. Pure.
 */
import type { CombatantView, DefenseResolution } from '../types/combat.js';
import { sumModifiers, type RollModifier } from '../dice/modifiers.js';
import { chipTerm, type SkillChipView } from '../data/skillChip.js';
import { isAimed, type AttackArea } from './aimedShot.js';
import { attackStatName, defenseMode, evasionLevel, skillLookupFromMap, type SkillLookup } from './combatants.js';
import { effectiveStat, type WeaponQuality } from './derivedStats.js';
import { isHumanShield } from './grapple.js';
import { cannotDodge } from './injuryEffects.js';
import type { ActiveCriticalInjury } from '../types/character.js';
import { rollTerms, type ModifierContext, type RollKind } from './rollTerms.js';
import { WEAK_POINT } from './vehicleTarget.js';
import { usesRange, woundState, type AttackKind, type WoundState } from './rules.js';

export interface AttackerSide {
  /** `runBy`: the row of the character who runs this Defense (#626). */
  view: CombatantView; runBy?: string; stat: number; skill: number; wound: WoundState | null; armorPenalty?: number; quality?: WeaponQuality;
  chip?: RollModifier | null; painless?: boolean; attackGear?: readonly RollModifier[]; grappled?: ModifierContext['grappled'];
  /** #505: Precision Attack of a Solo. */
  role?: RollModifier;
  /** #532: the character's Critical Injuries, also when they run a Defense; an NPC's are on `view`. `hurtHand`: the weapon needs the hurt one. */
  injuries?: readonly ActiveCriticalInjury[]; hurtHand?: boolean;
}

/** `combatNumber`: a drone a Demon runs; `helpless`: a drone nobody runs, or a fixed weapon (#582, #583). */
export interface DefenderSide {
  view: CombatantView;
  /** #595: who drives the bike the target is or is on, and dodges for it: everything below is theirs. */
  steerer?: CombatantView;
  ref: number | null;
  dex: number | null;
  skills: SkillLookup;
  wound: WoundState | null;
  armorPenalty?: number;
  combatNumber?: number;
  helpless?: true;
  /** #550: the Skill Chips and the Pain Editor of the campaign's character; an NPC has none. */
  chips?: readonly SkillChipView[];
  painless?: boolean;
  /** #526: the Grapple of the character who runs a Defense, which has none itself. */
  grappled?: ModifierContext['grappled'];
  /** #532: likewise. */
  injuries?: readonly ActiveCriticalInjury[];
}

/** The wound state of an encounter row (#470): from its HP; null when the row has none. */
export const viewWound = (view: CombatantView): WoundState | null => (view.hp === null ? null : woundState(view.hp.current, view.hp.max));

/** #649: an NPC's STATs after its row's armor penalty (echoed only when it has one). */
export function npcStat(view: CombatantView, name: 'REF' | 'DEX'): number | null {
  const base = view.stats[name];
  return base === undefined ? null : effectiveStat(name, base, { armorPenalty: view.armor_penalty, timed: view.timed_penalties });
}
export const npcPenalty = (view: CombatantView): number | undefined => (view.armor_penalty !== 0 ? view.armor_penalty : undefined);

export const npcSide = (view: CombatantView): DefenderSide => ({
  view, ref: npcStat(view, 'REF'), dex: npcStat(view, 'DEX'), skills: skillLookupFromMap(view.skills), wound: viewWound(view), armorPenalty: npcPenalty(view),
});

/** Null without the STAT (#252). */
export function npcAttackerSide(view: CombatantView, kind: AttackKind, skill: number, quality: WeaponQuality | undefined): AttackerSide | null {
  const stat = npcStat(view, attackStatName(kind));
  return stat === null ? null : { view, stat, skill, quality, wound: viewWound(view), armorPenalty: npcPenalty(view) };
}

/** One side's STAT + Skill + terms, to which its 1d10 is added. */
export interface Pool { stat: number; skill: number; terms: RollModifier[] }
export const poolBonus = ({ stat, skill, terms }: Pool): number => stat + skill + sumModifiers(terms);

export interface AttackRoll {
  attackKind: AttackKind; location: AttackArea; dodge: boolean; interpose?: boolean;
  /** Of a shot: the range table's. */
  dv?: number;
  /** #528: the target does not sense it. */
  unseen?: boolean;
  /** #626: the attacker lost a Facedown to whom this goes at. */
  afraid?: boolean;
  modifiers?: readonly RollModifier[];
}

/** Why there is no roll. `held`: a Human Shield cannot dodge. */
export type AttackRollProblem = 'held' | 'cannot_dodge' | 'stat_missing' | 'dv_missing';
/** `defense` with the modes `opposed` and `dodge`, `dv` with `dv`; with `none` nothing defends and the attack lands. */
export interface AttackPlan { mode: DefenseResolution['mode']; attack: Pool; defense?: Pool; dv?: number; /** #595: the least a Melee Attack has to beat besides the other side's roll. */ floor?: number }

type Terms = (kind: RollKind, ctx: ModifierContext, requested: readonly RollModifier[]) => RollModifier[];

/** The defender's own roll: DEX + Evasion, or the Combat Number of whoever runs a drone. Null without either. */
export function defensePlan(defender: DefenderSide, attack: { aimed: boolean; attackKind: AttackKind }, terms: Terms = rollTerms): Pool | null {
  const stat = defender.combatNumber ?? defender.dex;
  if (stat === null) return null;
  const skill = defender.combatNumber !== undefined ? 0 : evasionLevel(defender.skills);
  return {
    stat, skill,
    terms: terms('defense', {
      combatant: defender.steerer ?? defender.view, ...attack, wound: defender.wound, chip: chipTerm(defender.chips ?? [], 'Evasion', skill), painless: defender.painless, grappled: defender.grappled,
      injuries: defender.injuries, skill: 'Evasion',
    }, []),
  };
}

/** The attacker's own roll, whatever it has to beat. */
export function attackPool(attacker: AttackerSide, req: Pick<AttackRoll, 'attackKind' | 'location' | 'afraid' | 'modifiers'>, terms: Terms = rollTerms): Pool {
  return {
    stat: attacker.stat, skill: attacker.skill,
    // #468/#470: what the attack takes by itself (Aimed Shot, wound, quality), then the request terms
    terms: terms('attack', {
      combatant: attacker.view, aimed: isAimed(req.location), attackKind: req.attackKind, wound: attacker.wound, weaponQuality: attacker.quality,
      chip: attacker.chip, painless: attacker.painless, attackGear: attacker.attackGear, role: attacker.role, grappled: attacker.grappled, afraid: req.afraid,
      injuries: attacker.injuries, ...(attacker.hurtHand ? { involves: ['hand'] as const } : {}),
    }, req.modifiers ?? []),
  };
}

export function planAttack(attacker: AttackerSide, defender: DefenderSide, req: AttackRoll, terms: Terms = rollTerms): AttackPlan | { problem: AttackRollProblem } {
  const { attackKind } = req;
  const shot = usesRange(attackKind);
  const self = defender.steerer ?? defender.view;
  if (req.dodge && isHumanShield(self)) return { problem: 'held' }; // #526 (p.185)
  // #528: an attack nobody senses is not defended against; #533: nor any with an injury that takes the dodge (a Defense keeps its own)
  // #590: nor does a vehicle do anything against one
  const helpless = defender.helpless || self.vehicle !== undefined || self.unconscious || (req.unseen && !defender.steerer)
    || (self.defense_spot === null && cannotDodge(defender.injuries ?? self.critical_injuries));
  // Nobody runs that drone, so it does nothing to avoid a hit: a Melee Attack lands, a shot only has its DV to beat (#582)
  // #525: whoever puts a shield in the way does nothing else against the attack
  const mode = req.interpose ? (shot ? 'dv' : 'none') : helpless && !shot ? 'none'
    : helpless ? (req.dodge ? 'cannot_dodge' : 'dv')
      : defender.combatNumber !== undefined ? (!shot ? 'opposed' : req.dodge ? 'dodge' : 'dv')
        : defenseMode(attackKind, req.dodge, defender.ref);
  if (mode === 'cannot_dodge' || mode === 'stat_missing') return { problem: mode };
  const aimed = isAimed(req.location);
  // #590 (p.192): whoever goes for the weak point of a moving vehicle with a Melee Attack has a DV to beat
  const weak = !shot && defender.view.vehicle?.moving === true && req.location === 'weak_point';
  if (mode === 'none' && weak) return { mode: 'dv', attack: attackPool(attacker, req, terms), dv: WEAK_POINT.dv };
  const defense = mode === 'opposed' || mode === 'dodge' ? defensePlan(defender, { aimed, attackKind }, terms) : undefined;
  if (defense === null) return { problem: 'stat_missing' };
  if (mode === 'dv' && req.dv === undefined) return { problem: 'dv_missing' };
  return { mode, attack: attackPool(attacker, req, terms), ...(defense ? { defense, ...(weak ? { floor: WEAK_POINT.dv } : {}) } : {}), ...(mode === 'dv' ? { dv: req.dv } : {}) };
}
