/** #594: the weapons of a vehicle that whoever acts can fire from where they sit (Core Rulebook PDF p.164-165). Pure; the server decides. */
import { CLOSE_ERRORS, handsFree } from '@shared/combat/closeCombat';
import { seatProblem, workProblem } from '@shared/combat/vehicleGunner';
import type { CombatStatus, CombatantView, InventoryWeaponStatus } from '@shared/types/combat';

/**
 * They belong to the character, so the status lists them as the character would use them. An NPC has their own hands and nobody knows their
 * plugs: no Smartgun Link, and no second chance.
 */
export function rideWeapons(status: Pick<CombatStatus, 'weapons'> | null, actor: CombatantView | undefined, all: readonly CombatantView[]): InventoryWeaponStatus[] {
  const there = actor ? (status?.weapons ?? []).filter((w) => w.vehicle && seatProblem(w.vehicle, actor, all) === null) : [];
  if (actor?.kind !== 'npc') return there;
  const handless = handsFree([], false, actor.critical_injuries) === 0;
  return there.map(({ hands_problem: _hands, hurt_hand: _hurt, connection_problem: _plugs, second: _second, smartgun, attack_bonuses, ...w }) => ({
    ...w,
    ...(attack_bonuses ? { attack_bonuses: smartgun === 'connected' ? attack_bonuses.filter((b) => b.kind !== 'ranged') : attack_bonuses } : {}),
    ...(handless && w.vehicle?.seat === 'passenger' ? { hands_problem: CLOSE_ERRORS.HANDS } : {}),
  }));
}

/** Why it cannot be reloaded now, as a sentence; '' when nothing is in the way. */
export function reloadProblem(w: Pick<InventoryWeaponStatus, 'vehicle'> | undefined, actor: CombatantView | undefined, all: readonly CombatantView[]): string {
  const problem = w?.vehicle && actor ? workProblem(w.vehicle, actor, all, actor.kind === 'npc') : null;
  return problem === null ? '' : `${problem}.`;
}

/** "on the Tin Car, front": where it is. */
export const rideText = ({ vehicle }: Pick<InventoryWeaponStatus, 'vehicle'>): string => (vehicle ? `on the ${vehicle.name}${vehicle.facing ? `, ${vehicle.facing}` : ''}` : '');
