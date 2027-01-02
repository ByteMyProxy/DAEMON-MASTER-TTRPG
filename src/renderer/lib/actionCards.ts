/** #785: what "Your Action" offers, as cards. Pure; the server decides. */
import type { ActionCard } from '@/components/combat/board/Chips';
import { attackRof, attacksLeft, actionNow } from '@shared/combat/attackAction';
import { limitProblem, type ShotLimits } from '@shared/combat/exoticRules';
import type { AttackKind } from '@shared/combat/rules';
import { QUALITY_LABELS, weaponAttackKinds, type LegacyWeaponFacts } from '@/pages/combatHelpers';
import { rideText } from '@/lib/rideWeapons';
import type { CombatantView, InventoryWeaponStatus } from '@shared/types/combat';
import type { Rof } from '@shared/combat/attackAction';

/** Weapon cards carry the row's id or name behind this, so they never meet the key of another card. */
export const weaponKey = (key: string): string => `weapon:${key}`;

const line = (...parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join(' · ');

/** The rounds in a weapon, or what else it shoots; '' when nobody counts them. */
export function roundsText(w: Pick<InventoryWeaponStatus, 'rounds' | 'arrows' | 'loaded' | 'empty' | 'quantity' | 'grenade' | 'battery'>): string {
  if (w.arrows) return `${w.arrows.reduce((n, a) => n + a.rounds, 0)} arrows`;
  if (w.rounds) return `${w.rounds.count}${w.rounds.size === null ? '' : `/${w.rounds.size}`} ${w.battery ? 'shots' : 'rounds'}`;
  if (w.grenade) return `${w.quantity} left`;
  return w.loaded !== undefined ? '1 round' : '';
}

/** Why this weapon cannot attack now. */
export const weaponProblem = (w: InventoryWeaponStatus): string | undefined =>
  (w.shorted ? 'Shorted out' : w.damage_missing ? 'No damage' : w.jammed ? 'Jammed' : w.empty ? 'Empty' : w.arrows?.length === 0 ? 'No arrows' : w.hands_problem ?? (w.connection_problem && 'Smartgun Link not connected'));

/** #602: who fires, for a weapon that takes a minimum BODY; `body` null: not known. */
export interface Shooter { body: number | null; mounted: boolean }
export const tooWeak = (w: { limits?: ShotLimits; /** #594: a vehicle holds it. */ vehicle?: object }, who: Shooter | undefined): string | undefined =>
  (who && w.limits?.min_body !== undefined ? limitProblem({ min_body: w.limits.min_body, mountable: w.limits.mountable }, { mode: 'single', aimed: false, ...who, mounted: who.mounted || w.vehicle !== undefined }) ?? undefined : undefined);

type Actor = Pick<CombatantView, 'turn_action'>;
export const leftOf = (attacker: Actor, round: number | null, attack: { kind: AttackKind; rof?: Rof; aimed?: boolean }): number | null =>
  attacksLeft(actionNow(attacker.turn_action, round), round, { rof: attackRof(attack.kind, attack.rof), aimed: attack.aimed === true });

/** One card per weapon in hand. */
export function weaponCards(weapons: readonly InventoryWeaponStatus[], attacker: Actor, round: number | null, who?: Shooter): ActionCard[] {
  return weapons.map((w) => ({
    key: weaponKey(w.inventory_id), name: w.name,
    info: line(w.damage ?? (w.no_damage ? 'Deals no damage' : 'Damage not known'), w.quality !== 'standard' && QUALITY_LABELS[w.quality], roundsText(w), w.loaded, w.coated_with, rideText(w)),
    left: leftOf(attacker, round, { kind: weaponAttackKinds(w.skill, w.kind)[0], rof: w.rof }), problem: weaponProblem(w) ?? tooWeak(w, who),
  }));
}

/** The same for a campaign without an inventory. */
export const legacyCards = (weapons: readonly { name: string; facts: LegacyWeaponFacts }[], attacker: Actor, round: number | null, who?: Shooter): ActionCard[] =>
  weapons.map(({ name, facts }) => ({
    key: weaponKey(name), name, info: facts.damage ?? (facts.no_damage ? 'Deals no damage' : 'Damage not known'),
    left: leftOf(attacker, round, { kind: weaponAttackKinds(facts.skill, facts.type)[0], rof: facts.rof }), problem: facts.damage_missing ? 'No damage' : tooWeak(facts, who),
  }));
