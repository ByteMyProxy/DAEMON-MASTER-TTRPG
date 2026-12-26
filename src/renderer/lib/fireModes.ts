/** #271: how the Attack form offers Autofire, shotgun shells and Suppressive Fire. Pure; the server decides. */
import { BURST_ROUNDS, FIRE_ERRORS, SUPPRESSION, type AreaMode } from '@shared/combat/fireModes';
import { ammoText, defenseLogText, poolBreakdown, resistText } from '@/pages/combatHelpers';
import type { AreaAttackResult, AreaTargetResult, CombatResult, CombatantView, InventoryWeaponStatus, SuppressionResult } from '@shared/types/combat';

export type FireMode = 'single' | 'autofire' | AreaMode;

/** The ways this weapon can fire now, the default first. What is loaded in an own shotgun decides (`shell`); where nobody counts the ammunition, the player does. */
export function fireModes(weapon: { autofire?: number; shells?: true; shell?: true; suppressive?: true } | undefined): FireMode[] {
  if (weapon?.shell) return ['shell'];
  return ['single', ...(weapon?.autofire !== undefined ? ['autofire' as const] : []), ...(weapon?.suppressive ? ['suppressive' as const] : []), ...(weapon?.shells ? ['shell' as const] : [])];
}

export const FIRE_LABELS: Readonly<Record<FireMode, string>> = { single: 'Single shot', autofire: `Autofire (${BURST_ROUNDS} rounds)`, shell: 'Shotgun shell (everybody in front)', suppressive: `Suppressive Fire (${BURST_ROUNDS} rounds, hurts nobody)` };

/** Why a burst or Suppressive Fire cannot be fired from this magazine; '' when it can, or when nobody counts its rounds. */
export const burstProblem = (own: Pick<InventoryWeaponStatus, 'rounds' | 'untracked'> | undefined): string =>
  (own?.rounds && !own.untracked && own.rounds.count < BURST_ROUNDS ? FIRE_ERRORS.TOO_FEW : '');

/** Who stands in the area, and who of them dodges. */
export interface AreaPick { hit: ReadonlySet<string>; dodge: ReadonlySet<string> }
export const NOBODY: AreaPick = { hit: new Set(), dodge: new Set() };

/** The `targets` of an area attack: only who is still there, and a dodge only of who can. */
export const areaTargets = (pick: AreaPick, there: readonly CombatantView[], canDodge: (c: CombatantView) => boolean): { id: string; dodge: boolean }[] =>
  there.filter((c) => pick.hit.has(c.id)).map((c) => ({ id: c.id, dodge: pick.dodge.has(c.id) && canDodge(c) }));

/** What a burst spent, and on a hit what its dice were multiplied by; '' for another attack. */
export function burstText({ autofire }: Pick<CombatResult, 'autofire'>): string {
  if (!autofire) return '';
  return `Autofire: ${autofire.rounds} rounds${autofire.times === undefined ? '' : `; 2d6 x${autofire.times} for beating the DV (at most x${autofire.max})`}`;
}

/** One combatant in the area, as one line. */
export function areaTargetText(t: AreaTargetResult, attack: AreaAttackResult['attack']): string {
  const defense = t.defense ? defenseLogText({ defense: t.defense, attack }) : null;
  if (t.dodged) return `${t.name}: out of the way${defense ? ` (${defense})` : ''}`;
  const resisted = resistText(t);
  const parts = [
    ...(defense ? [`did not dodge (${defense})`] : []),
    ...(resisted ? [resisted] : t.damage ? [`${t.damage.raw_damage} against SP ${t.damage.armor_sp}`] : ['the GM settles what it does']),
    ...(t.hp_before !== t.hp_after || t.damage ? [`HP ${t.hp_before} → ${t.hp_after}`] : []),
    ...(t.critical_injury ? [`Critical Injury: ${t.critical_injury.name}`] : []),
    ...(t.death_save_required ? ['Death Save required'] : []),
  ];
  return `${t.name}: ${parts.join('; ')}`;
}

export const areaRollText = (r: AreaAttackResult): string => `${r.attack.hit ? 'HIT' : 'MISS'} (${poolBreakdown(r.attack, r.attack.rollResult)} vs ${r.attack.dv})`;

/** What a loser of Suppressive Fire has to do (Core PDF p.175). */
export const COVER_TEXT = 'Has to get to cover with the next Move Action, and Run as the Action when that is not enough';
export const SUPPRESSION_LABEL = `On foot, within ${SUPPRESSION.range} m/yds, in sight and out of cover`;
/** Nobody knows this combatant's WILL, so the server cannot roll for them. */
export const willNote = (c: Pick<CombatantView, 'stats'>): string => (c.stats.WILL === undefined ? 'WILL unknown: the GM says whether they take cover' : '');

export const suppressionRollText = ({ suppression }: SuppressionResult): string => `Suppressive Fire: ${poolBreakdown(suppression, suppression.total)}`;
export function suppressedText(t: SuppressionResult['targets'][number]): string {
  if (!t.roll) return `${t.name}: WILL unknown, the GM says whether they take cover`;
  return `${t.name}: ${t.must_take_cover ? 'has to get to cover' : 'holds out'} (${poolBreakdown(t.roll, t.roll.total)})`;
}

/** Suppressive Fire for the log. */
export function suppressionLogText(shooter: string, weapon: string, r: SuppressionResult): string {
  const ammo = ammoText({ ammo: r.ammo });
  return [`${shooter.slice(0, 100)} with ${weapon}: ${suppressionRollText(r)}`, ...r.targets.map(suppressedText), ...(ammo ? [ammo] : [])].join('; ');
}

/** An area attack for the log. */
export function areaLogText(attacker: string, weapon: string, r: AreaAttackResult): string {
  const ammo = ammoText({ ammo: r.ammo }); // each target says itself what is left to the GM
  return [
    `${attacker.slice(0, 100)} fires a shotgun shell with ${weapon}: ${areaRollText(r)}`,
    ...(r.damage_rolls ? [`damage ${r.damage_rolls.join(' + ')}`] : []),
    ...r.targets.map((t) => areaTargetText(t, r.attack)),
    ...(ammo ? [ammo] : []),
    ...(r.weapon_jammed ? ['[WEAPON JAMMED]'] : []),
  ].join('; ');
}
