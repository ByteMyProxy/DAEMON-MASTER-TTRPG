/** #271: how the Attack form offers Autofire and shotgun shells. Pure; the server decides. */
import { BURST_ROUNDS, FIRE_ERRORS, type AreaMode } from '@shared/combat/fireModes';
import { ammoText, defenseLogText, poolBreakdown, resistText } from '@/pages/combatHelpers';
import type { AreaAttackResult, AreaTargetResult, CombatResult, CombatantView, InventoryWeaponStatus } from '@shared/types/combat';

export type FireMode = 'single' | 'autofire' | AreaMode;

/** The ways this weapon can fire now, the default first. What is loaded in an own shotgun decides (`shell`); where nobody counts the ammunition, the player does. */
export function fireModes(weapon: { autofire?: number; shells?: true; shell?: true } | undefined): FireMode[] {
  if (weapon?.shell) return ['shell'];
  return ['single', ...(weapon?.autofire !== undefined ? ['autofire' as const] : []), ...(weapon?.shells ? ['shell' as const] : [])];
}

export const FIRE_LABELS: Readonly<Record<FireMode, string>> = { single: 'Single shot', autofire: `Autofire (${BURST_ROUNDS} rounds)`, shell: 'Shotgun shell (everybody in front)' };

/** Why a burst cannot be fired from this magazine; '' when it can, or when nobody counts its rounds. */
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
