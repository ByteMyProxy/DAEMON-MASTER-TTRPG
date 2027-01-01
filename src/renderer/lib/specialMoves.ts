/** #527: how the Combat window offers and shows the Special Moves of Martial Arts. Pure; the server decides with the same rule. */
import { hitDamageText } from '@/lib/combatLog';
import { againstText, aimText, defenseLogText, poolBreakdown, resistText, shieldText, aimedText, armorPart } from '@/pages/combatHelpers';
import { SPECIAL_MOVES, SPECIAL_MOVE_IDS, formSkill, moveProblem, type SpecialMoveId } from '@shared/combat/specialMoves';
import { fellText, injuryNames } from '@shared/combat/injuries';
import { effectiveStat } from '@shared/combat/derivedStats';
import { skillLookupFromList, skillLookupFromMap } from '@shared/combat/combatants';
import { woundState, STABILIZATION_LOST } from '@shared/combat/rules';
import { chipTerm, type SkillChipView } from '@shared/data/skillChip';
import type { SpecialMoveRow } from '@shared/types/gamedata';
import type { CombatStatus, CombatantView, SpecialMoveResult } from '@shared/types/combat';
import type { CyberpunkCharacter } from '@shared/types/character';

/** What the window knows of the character's sheet; an NPC's numbers are on its row. */
export interface OwnSheet { character: Pick<CyberpunkCharacter, 'skills' | 'stats'> | null; chips: readonly SkillChipView[]; status: Pick<CombatStatus, 'effective_stats'> & Partial<Pick<CombatStatus, 'own_move'>> | null }

/** The level of a move's own form, a Skill Chip included. */
export function formLevel(move: SpecialMoveId, actor: CombatantView, sheet: OwnSheet): number {
  const form = formSkill(move);
  const level = (actor.kind === 'player' ? skillLookupFromList(sheet.character?.skills) : skillLookupFromMap(actor.skills))(form) ?? 0;
  return level + (actor.kind === 'player' ? chipTerm(sheet.chips, form, level)?.value ?? 0 : 0);
}

/** The moves whose form somebody has. */
export const knownMoves = (actor: CombatantView, sheet: OwnSheet): SpecialMoveId[] => SPECIAL_MOVE_IDS.filter((m) => formLevel(m, actor, sheet) > 0);

function statNow(stat: 'WILL' | 'MOVE', actor: CombatantView, sheet: OwnSheet): number | null {
  if (actor.kind === 'player') return (stat === 'MOVE' ? sheet.status?.own_move ?? sheet.status?.effective_stats.MOVE : sheet.character?.stats?.WILL) ?? null;
  const base = actor.stats[stat];
  if (base === undefined) return null;
  return effectiveStat(stat, base, { armorPenalty: actor.armor_penalty, timed: actor.timed_penalties, injuries: actor.critical_injuries, wound: actor.hp ? woundState(actor.hp.current, actor.hp.max) : null });
}

/** Why the move cannot be tried on this target now; null: it can. */
export function problemOf(move: SpecialMoveId, row: SpecialMoveRow | undefined, actor: CombatantView, target: CombatantView, sheet: OwnSheet, moved: boolean): string | null {
  return moveProblem(move, {
    row, moved, level: formLevel(move, actor, sheet), stat: row?.requires && statNow(row.requires.stat, actor, sheet), log: actor.turn_log ?? null, canMove: actor.can_move,
    target: { id: target.id, defense: target.defense_spot !== null, vehicle: target.vehicle !== undefined }, heldBy: actor.grapple?.role === 'defender' ? actor.grapple.other : null,
  });
}

const COST = { strike: 'the whole Attack Action', action: 'an Action', combo: 'no Action, once per Turn' } as const;

/** What the move does, with the numbers of the player's own book. */
export function moveText(move: SpecialMoveId, row: SpecialMoveRow, head: boolean): string {
  const { form, kind } = SPECIAL_MOVES[move];
  const injury = (name: string | undefined) => `a hit also gives the Critical Injury ${name ?? '?'} with its Bonus Damage, once`;
  const does: Record<SpecialMoveId, string> = {
    armor_breaking: `all worn armor of the target loses ${row.ablate} SP`,
    bone_breaking: injury(head ? row.head_injury : row.injury),
    counter_throw: 'throws somebody whose Melee Attack was dodged: BODY straight to HP, and Prone',
    grab_escape: `out of the Grapple, and the target suffers ${row.injury ?? '?'} with its Bonus Damage unless they have it`,
    pressure_point: injury(head ? row.head_injury : row.injury),
    flying_kick: `after moving ${row.moved} m/yds, at somebody up to ${row.reach} m/yds away; a hit leaves them Prone and off any vehicle without a closed cabin (the GM's to say)`,
  };
  const needs = row.requires ? `needs ${row.requires.stat} ${row.requires.min}; ` : '';
  return `DEX + ${form} + 1d10 ${row.dv === undefined ? "against the target's DEX + Evasion + 1d10" : `has to beat DV${row.dv}`}, ${COST[kind]}: ${needs}${does[move]}.`;
}

const cut = (name: string) => name.slice(0, 100);

/** One line for the log and the panel. */
export function moveResultText(r: SpecialMoveResult, head: boolean, attacker: string, target: string): string {
  const title = `${cut(attacker)} → ${cut(target)}, ${SPECIAL_MOVES[r.move].name}`;
  if (r.strike) {
    const s = r.strike;
    return [
      `${title}${aimText(head ? 'head' : 'body')}: ${s.attack.hit ? 'HIT' : 'MISS'} (${poolBreakdown(s.attack, s.attack.rollResult)} ${againstText(s)})`,
      defenseLogText(s), hitDamageText(s), s.shield && shieldText(s.shield), resistText(s), aimedText(s), s.stabilization_lost && STABILIZATION_LOST, s.death_save_failed && 'the Death Save fails at once',
    ].filter(Boolean).join('; ');
  }
  const roll = `${poolBreakdown(r.roll!, r.roll!.total)} vs DV${r.dv}`;
  if (!r.success) return `${title}: fails (${roll})`;
  const t = r.target;
  return [
    `${title}: works (${roll})`,
    r.ablated && (r.ablated.length > 0 ? r.ablated.map((a) => `${armorPart(a)} SP ${a.sp_before} → ${a.sp_after}`).join(', ') : 'no worn armor to wear down'),
    r.move === 'grab_escape' && 'out of the Grapple', r.injury && `Critical Injury: ${injuryNames([r.injury])}`, fellText(t?.dropped_by_injury),
    t && t.damage > 0 && `${t.damage} straight to HP (${t.hp_before} → ${t.hp_after})`, r.move === 'counter_throw' && 'Prone',
    t?.death_save_required && 'Death Save required', t?.stabilization_lost && STABILIZATION_LOST,
  ].filter(Boolean).join('; ');
}
