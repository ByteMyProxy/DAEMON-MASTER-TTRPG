/**
 * #785: how likely the attack or Grab on the board is to succeed. Both sides are put together from what the window has, then the
 * server's own plan (`planAttack`) says what they roll. A number nobody knows is named instead of guessed (#252). Pure.
 */
import { drugTerms, NO_DRUG_EFFECTS } from '@shared/rules/drugEffects';
import { isAimed } from '@shared/combat/aimedShot';
import { withLegsOut } from '@shared/combat/injuryEffects';
import { attackStatName, skillLookupFromMap } from '@shared/combat/combatants';
import type { WeaponQuality } from '@shared/combat/derivedStats';
import {
  attackPool, npcAttackerSide, npcSide, planAttack, poolBonus, npcStat, viewWound, type AttackRoll, type AttackerSide, type DefenderSide, type Pool,
} from '@shared/combat/attackRoll';
import { rollTerms } from '@shared/combat/rollTerms';
import { chanceAgainst, chanceOpposed, dieNeeded, type SecondCheck } from '@shared/dice/odds';
import { grabHurtHand, handsFree } from '@shared/combat/closeCombat';
import { attackBonusTerms, type AttackBonusView, type BonusMode } from '@shared/data/attackBonus';
import { skillBonusTerms } from '@shared/data/skillBonus';
import { attackChipTerm, chipTerm } from '@shared/data/skillChip';
import { sumModifiers, type RollModifier } from '@shared/dice/modifiers';
import type { CombatStatus, CombatantView } from '@shared/types/combat';
import { steers } from '@shared/combat/vehicleTarget';
import type { DefenseView } from '@shared/types/netrun';
import type { CampaignCharacter } from '@/lib/campaignCharacter';

/** `sure`: nothing defends, so it lands. `against`: a DV, or the bonus of the other side's own roll. `mods`: the part of `bonus` that is not STAT + Skill. */
export type Odds =
  | { chance: number; bonus: number; mods: number; against: { dv: number } | { bonus: number; /** #595: and this DV at least. */ floor?: number }; /** #599: part of the chance is a second roll. */ second?: true }
  | { sure: true }
  | { missing: string; /** Nobody entered this STAT, so the server refuses. Left out while the window has not read it yet. */ stat?: true };

/** What the window knows of the campaign's character besides their row. */
export interface OwnFacts {
  status: Pick<CombatStatus, 'effective_stats' | 'armor_penalty' | 'wound_state' | 'wound_ignored' | 'critical_injuries' | 'hurt_hand'> & Partial<Pick<CombatStatus, 'legs_out' | 'drug_effects'>> | null;
  own: Pick<CampaignCharacter, 'skillChips' | 'skillBonuses' | 'attackBonuses'> | null;
  /** #505: what Precision Attack of a Solo adds to every attack of the character. */
  precision?: RollModifier;
}

export interface OddsAttack extends AttackRoll {
  /** The Skill rolled and its level, without a Skill Chip. */
  skill: string | undefined;
  level: number;
  quality?: WeaponQuality;
  distance?: number;
  /** How it is fired, and what on the weapon adds to it (#605). */
  mode: BonusMode;
  weaponBonuses?: readonly AttackBonusView[];
  /** #532: the weapon needs the hand a Critical Injury has hurt. */
  hurtHand?: boolean;
  /** #599: what a single shot that barely misses is rolled again with, Luck put aside for it included. */
  second?: SecondCheck;
}

const noStat = (missing: string, view: CombatantView, { status }: OwnFacts): Odds => ({ missing, ...(view.kind === 'npc' || status?.effective_stats ? { stat: true as const } : {}) });

const UNKNOWN = { combatNumber: "The target's Combat Number is not known", defense: "The target's DEX is not known", stat: (name: string) => `The attacker's ${name} is not known` };

function attackerSide(view: CombatantView, a: OddsAttack, { status, own, precision }: OwnFacts): AttackerSide | null {
  if (view.kind === 'npc') {
    const npc = npcAttackerSide(view, a.attackKind, a.level, a.quality);
    return npc && { ...npc, hurtHand: a.hurtHand, attackGear: attackBonusTerms(a.weaponBonuses ?? [], { kind: a.attackKind, aimed: isAimed(a.location), distance: a.distance, mode: a.mode }) }; // #594
  }
  const stat = status?.effective_stats?.[attackStatName(a.attackKind)];
  if (stat === null || stat === undefined) return null;
  return {
    view, stat, skill: a.level, quality: a.quality, wound: status!.wound_state, painless: status!.wound_ignored, injuries: status!.critical_injuries, hurtHand: a.hurtHand,
    chip: attackChipTerm(own?.skillChips ?? [], a.attackKind, a.skill, a.level), role: precision,
    attackGear: attackBonusTerms([...(own?.attackBonuses ?? []), ...(a.weaponBonuses ?? [])], { kind: a.attackKind, aimed: isAimed(a.location), distance: a.distance, mode: a.mode }),
  };
}

function characterSide(view: CombatantView, player: CombatantView | undefined, { status, own }: OwnFacts): DefenderSide {
  return {
    view, ref: status?.effective_stats?.REF ?? null, dex: status?.effective_stats?.DEX ?? null, skills: skillLookupFromMap(player?.skills ?? {}),
    wound: status?.wound_state ?? null, painless: status?.wound_ignored, chips: own?.skillChips ?? [], grappled: player?.grapple?.role, injuries: withLegsOut(status?.critical_injuries, status?.legs_out),
  };
}

/** `unknown`: a drone a Demon runs, whose Combat Number the player is not told. */
function defenderSide(view: CombatantView, all: readonly CombatantView[], defenses: readonly DefenseView[], facts: OwnFacts): DefenderSide & { unknown?: true } {
  const player = all.find((c) => c.kind === 'player');
  if (view.kind === 'player') return characterSide(view, player, facts);
  const d = defenses.find((x) => x.combatant_id === view.id);
  const side = npcSide(view);
  if (!d) return side;
  if (d.kind === 'emplaced') return { ...side, helpless: true };
  if (view.stats.DEX !== undefined) return side;
  if (d.problem !== undefined || d.controller === 'nobody') return { ...side, helpless: true };
  if (d.controller === 'demon') return { ...side, unknown: true };
  return player?.unconscious ? { ...side, helpless: true } : characterSide(view, player, facts);
}

const against = (mine: Pool, dv: number, second?: SecondCheck): Odds =>
  ({ chance: chanceAgainst(poolBonus(mine), dv, second), bonus: poolBonus(mine), mods: sumModifiers(mine.terms), against: { dv }, ...(second ? { second: true } : {}) });
const opposed = (mine: Pool, theirs: Pool, second?: SecondCheck, floor?: number): Odds =>
  ({ chance: chanceOpposed(poolBonus(mine), poolBonus(theirs), second, floor), bonus: poolBonus(mine), mods: sumModifiers(mine.terms), against: { bonus: poolBonus(theirs), ...(floor === undefined ? {} : { floor }) }, ...(second ? { second: true } : {}) });

/** One attack at one target. */
export function attackOdds(attacker: CombatantView, target: CombatantView, a: OddsAttack, all: readonly CombatantView[], defenses: readonly DefenseView[], facts: OwnFacts): Odds {
  const mine = attackerSide(attacker, a, facts);
  if (mine === null) return noStat(UNKNOWN.stat(attackStatName(a.attackKind)), attacker, facts);
  // #595: whoever drives the bike dodges for it
  const steerer = steers(target, attacker) ? all.find((c) => c.id === target.steered_by!.id) : undefined;
  const theirs = steerer ? { ...defenderSide(steerer, all, defenses, facts), view: target, steerer } : defenderSide(target, all, defenses, facts);
  // Any number would do to ask the plan whether it is rolled at all
  const plan = planAttack(mine, theirs.unknown ? { ...theirs, combatNumber: 0 } : theirs, a);
  if ('problem' in plan) {
    if (plan.problem === 'stat_missing') return noStat(UNKNOWN.defense, target, facts);
    return { missing: plan.problem === 'dv_missing' ? 'Choose the distance' : 'The target cannot dodge this' };
  }
  if (plan.mode === 'none') return { sure: true };
  if (plan.defense) return theirs.unknown ? { missing: UNKNOWN.combatNumber } : opposed(plan.attack, plan.defense, a.second, plan.floor);
  return against(plan.attack, plan.dv!, a.second);
}

/** An area attack: aimed at a place, so only its DV counts; who dodges rolls against it afterwards. */
export function areaOdds(attacker: CombatantView, a: OddsAttack & { dv: number }, facts: OwnFacts): Odds {
  const mine = attackerSide(attacker, a, facts);
  return mine === null ? noStat(UNKNOWN.stat(attackStatName(a.attackKind)), attacker, facts) : against(attackPool(mine, a), a.dv, a.second);
}

/** #526: a Grab, DEX + Brawling of both. */
export function grabOdds(attacker: CombatantView, target: CombatantView, req: { unseen: boolean; afraid?: boolean; modifiers: readonly RollModifier[] }, facts: OwnFacts): Odds {
  const pool = (view: CombatantView, modifiers: readonly RollModifier[], hurt = false, afraid = false): Pool | null => {
    const you = view.kind === 'player';
    const stat = you ? facts.status?.effective_stats?.DEX ?? null : npcStat(view, 'DEX');
    if (stat === null) return null;
    const skill = skillLookupFromMap(view.skills)('Brawling') ?? 0;
    return {
      stat, skill, terms: rollTerms('skill_check', {
        combatant: view, wound: you ? facts.status!.wound_state : viewWound(view), afraid, skill: 'Brawling', involves: hurt ? ['hand'] : [],
        ...(you ? { injuries: facts.status!.critical_injuries, painless: facts.status!.wound_ignored, cyberware: skillBonusTerms(facts.own?.skillBonuses ?? [], 'Brawling'), drug: drugTerms(facts.status!.drug_effects ?? NO_DRUG_EFFECTS, 'Brawling'), chip: chipTerm(facts.own?.skillChips ?? [], 'Brawling', skill) } : {}),
      }, modifiers),
    };
  };
  const hurt = attacker.kind === 'player' ? facts.status?.hurt_hand : grabHurtHand(handsFree([], false, attacker.critical_injuries), attacker.critical_injuries);
  const mine = pool(attacker, req.modifiers, hurt, req.afraid);
  if (mine === null) return noStat(UNKNOWN.stat('DEX'), attacker, facts);
  if (target.unconscious || req.unseen) return { sure: true };
  const theirs = pool(target, []);
  return theirs === null ? noStat(UNKNOWN.defense, target, facts) : opposed(mine, theirs);
}

/** A STAT nobody entered: no roll without it (#252). */
export const statProblem = (odds: Odds | null): string => (odds && 'missing' in odds && odds.stat ? `${odds.missing}.` : '');

const signed = (n: number): string => (n < 0 ? String(n) : `+${n}`);

/** What has to be beaten, with every modifier of the attacker moved to that side: their own STAT + Skill stays the same number to go by. */
const toBeat = (number: number, mods: number, show: (n: number) => string = String): string =>
  (mods === 0 ? show(number) : `${show(number - mods)} (${number} ${mods < 0 ? '+' : '-'} ${Math.abs(mods)})`);

/** What the bar says: the chance in whole per cent (never 0 or 100 while the dice can still decide), what the die needs, and the numbers. */
export function oddsText(odds: Odds): { chance: string; need: string; numbers: string } {
  if ('missing' in odds) return { chance: '—', need: odds.missing, numbers: 'No chance shown' };
  if ('sure' in odds) return { chance: '100%', need: 'It lands', numbers: 'Nothing defends' };
  const { chance, bonus, mods, second } = odds;
  const or = second ? ', or the second chance' : '';
  const own = `1d10 ${signed(bonus - mods)}`;
  const percent = chance === 0 || chance === 1 ? chance * 100 : Math.min(99, Math.max(1, Math.round(chance * 100)));
  if ('bonus' in odds.against) return { chance: `${percent}%`, need: `Beat their roll${or}`, numbers: `${own} against 1d10 ${toBeat(odds.against.bonus, mods, signed)}${odds.against.floor === undefined ? '' : `, at least DV ${toBeat(odds.against.floor, mods)}`}` };
  const die = dieNeeded(bonus, odds.against.dv);
  const need = chance === 0 ? 'Out of reach of the dice' : chance === 1 ? 'Cannot fail' : die > 20 ? 'Only the second chance can hit'
    : die <= 2 ? 'Only a natural 1 can fail' : (die > 11 ? `A natural 10, then ${die - 10}+` : die === 11 ? 'A natural 10' : `${die}+ on the die`) + or;
  return { chance: `${percent}%`, need, numbers: `${own} against DV ${toBeat(odds.against.dv, mods)}` };
}
