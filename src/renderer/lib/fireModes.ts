/** #271: how the Attack form offers Autofire, shotgun shells, Suppressive Fire and explosives (#524). Pure; the server decides. */
import { STABILIZATION_LOST } from '@shared/combat/rules';
import { COVER_HP_MAX } from '@shared/combat/blast';
import { BURST_ROUNDS, SUPPRESSION, tooFewText, type AreaMode } from '@shared/combat/fireModes';
import { fellText, injuryNames } from '@shared/combat/injuries';
import { shieldUp } from '@shared/combat/shield';
import { windowHitText } from '@shared/data/vehicleState';
import { ammoText, defenseLogText, fireText, poolBreakdown, resistText, shieldText, shooterText } from '@/pages/combatHelpers';
import { KNOCKED_OUT, loweredText, spText, unitOf } from '@/lib/damageText';
import { humanShieldText } from '@/lib/grapple';
import type { ShotLimits } from '@shared/combat/exoticRules';
import type { AreaAttackResult, AreaTargetResult, CombatResult, CombatantView, InventoryWeaponStatus, SuppressionResult } from '@shared/types/combat';

export type FireMode = 'single' | 'autofire' | AreaMode;

/** The ways this weapon can fire now, the default first. What is loaded in an own shotgun decides (`shell`); where nobody counts the ammunition, the player does. */
export function fireModes(weapon: { autofire?: number; shells?: true; shell?: true; shell_only?: true; suppressive?: true; limits?: ShotLimits } | undefined): FireMode[] {
  if (weapon?.limits?.autofire_only && weapon.autofire !== undefined) return ['autofire']; // #602
  if (weapon?.shell || weapon?.shell_only) return ['shell'];
  return ['single', ...(weapon?.autofire !== undefined ? ['autofire' as const] : []), ...(weapon?.suppressive ? ['suppressive' as const] : []), ...(weapon?.shells ? ['shell' as const] : [])];
}

/** Each way to fire as a choice. */
export const FIRE_CHIPS: Readonly<Record<FireMode, { label: string; sub: string }>> = {
  single: { label: 'Single shot', sub: 'one target' }, autofire: { label: 'Autofire', sub: `${BURST_ROUNDS} rounds` },
  suppressive: { label: 'Suppressive Fire', sub: `${BURST_ROUNDS} rounds, hurts nobody` }, shell: { label: 'Shotgun shell', sub: 'everybody in front' }, blast: { label: 'Blast', sub: '' },
};

/** Why a burst (`takes`: an exotic's own number, #602) or Suppressive Fire cannot be fired from this magazine; '' when it can, or when nobody counts its rounds. */
export const burstProblem = (own: Pick<InventoryWeaponStatus, 'rounds' | 'untracked'> | undefined, takes: number = BURST_ROUNDS): string =>
  (own?.rounds && !own.untracked && own.rounds.count < takes ? tooFewText(takes) : '');

/** Who stands in the area, who of them dodges, puts a shield in the way (#525), and the HP of what they are behind, as typed (#524). */
export interface AreaPick { hit: ReadonlySet<string>; dodge: ReadonlySet<string>; shield: ReadonlySet<string>; cover: ReadonlyMap<string, string>; /** #593: whose bulletproof window is open or not in the way. */ open?: ReadonlySet<string> }
export interface AreaTargetBody { id: string; dodge: boolean; cover_hp?: number; interpose?: true; no_glass?: true }
export const NOBODY: AreaPick = { hit: new Set(), dodge: new Set(), shield: new Set(), cover: new Map() };

/** Why these cover HP cannot be sent; '' when they can. An empty field is no cover, and who is no longer there, or behind a shield, has none. */
export const coverProblem = (pick: AreaPick, there: readonly Pick<CombatantView, 'id' | 'shield' | 'unconscious'>[]): string =>
  ([...pick.cover].some(([id, hp]) => pick.hit.has(id) && there.some((c) => c.id === id && !behindShield(pick, c)) && hp !== '' && !(/^\d+$/.test(hp) && Number(hp) >= 1 && Number(hp) <= COVER_HP_MAX)) ? `Cover has 1 to ${COVER_HP_MAX} HP; leave it empty for no cover` : '');

/** #525: whoever puts a shield in the way neither dodges nor is behind other cover; one that is gone is in nobody's way, and nobody Unconscious holds one up. */
export const behindShield = (pick: AreaPick, c: Pick<CombatantView, 'id' | 'shield' | 'unconscious'>): boolean => pick.shield.has(c.id) && !c.unconscious && shieldUp(c.shield);

/** The `targets` of an area attack: only who is still there, a dodge only of who can, and cover where it was asked for. */
export const areaTargets = (pick: AreaPick, there: readonly CombatantView[], canDodge: (c: CombatantView) => boolean): AreaTargetBody[] =>
  there.filter((c) => pick.hit.has(c.id)).map((c) => ({
    ...(behindShield(pick, c) ? { id: c.id, dodge: false, interpose: true as const }
      : { id: c.id, dodge: pick.dodge.has(c.id) && canDodge(c), ...(pick.cover.get(c.id) ? { cover_hp: Number(pick.cover.get(c.id)) } : {}) }),
    ...(c.glass && pick.open?.has(c.id) ? { no_glass: true as const } : {}),
  }));

/** What a burst spent, and on a hit what its dice were multiplied by; '' for another attack. */
export function burstText({ autofire }: Pick<CombatResult, 'autofire'>): string {
  if (!autofire) return '';
  return `Autofire: ${autofire.rounds} rounds${autofire.times === undefined ? '' : `; 2d6 x${autofire.times} for beating the DV (at most x${autofire.max})`}`;
}

/** One combatant in the area, as one line. */
export function areaTargetText(t: AreaTargetResult, { attack, area }: Pick<AreaAttackResult, 'attack' | 'area'>): string {
  const blast = area === 'blast';
  const defense = t.defense ? defenseLogText({ defense: t.defense, attack }) : null;
  if (t.dodged) return `${t.name}: out of the way${defense ? ` (${defense})` : ''}`;
  if (t.open) return `${t.name}: ${t.cover || t.shield ? 'in cover' : 'behind something or somebody'}; the GM says whether it reaches them`;
  if (t.window && !(blast && t.window.hp_after === 0)) return `${t.name}: unhurt, ${windowHitText(t.window)}`; // #593
  if (t.human_shield) return `${t.name}: unhurt; ${humanShieldText(t.human_shield)}`;
  if (t.cover && t.cover.left > 0) return `${t.name}: unhurt, the cover holds (${t.cover.left} of ${t.cover.hp} HP left)`;
  if (t.shield && !t.damage && !t.resist && !(t.shield.destroyed && blast)) return `${t.name}: unhurt, ${shieldText(t.shield)}`;
  const resisted = resistText(t);
  const parts = [
    ...(t.window ? [windowHitText(t.window)] : []),
    ...(t.shield ? [shieldText(t.shield)] : []),
    ...(defense ? [`did not dodge (${defense})`] : []),
    ...(t.cover ? ['the cover is destroyed'] : []),
    ...(resisted ? [resisted] : t.damage?.armor_lowered ? [loweredText(t.damage)] : t.damage ? [`${t.damage.raw_damage} against ${spText(t.damage)}`] : ['the GM settles what it does']),
    ...(t.hp_before !== t.hp_after || t.damage ? [`${unitOf(t)} ${t.hp_before} → ${t.hp_after}`] : []),
    ...(t.vehicle?.destroyed ? ['Destroyed'] : []), // #590
    ...(t.critical_injuries ? [`Critical Injury: ${injuryNames(t.critical_injuries)}`] : []),
    ...(t.aimed_injury ? [`Critical Injury: ${injuryNames([t.aimed_injury])}`] : []), // #601
    ...(t.dropped_by_injury ? [fellText(t.dropped_by_injury)] : []),
    ...(t.unconscious ? [KNOCKED_OUT] : []),
    ...(t.ignited ? [fireText(t.ignited)] : []),
    ...(t.death_save_required ? ['Death Save required'] : []),
    ...(t.stabilization_lost ? [STABILIZATION_LOST] : []),
  ];
  return `${t.name}: ${parts.join('; ')}`;
}

/** A blast that missed goes off all the same; where is the GM's to say (Core PDF p.175). */
export function areaRollText(r: AreaAttackResult): string {
  const empty = (r.placed || (r.area === 'blast' && r.attack.hit)) && r.targets.length === 0 ? '. Nobody is in it' : '';
  const roll = `${poolBreakdown(r.attack, r.attack.rollResult)} vs ${r.attack.dv}`;
  if (r.placed) return `The blast goes off where the GM said, after a miss (${roll})${empty}`;
  return `${r.attack.hit ? 'HIT' : 'MISS'} (${roll})${r.waiting ? '. It still goes off: the GM says where' : ''}${empty}`;
}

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
  const ammo = ammoText({ ammo: r.ammo, thrown: r.ammo && r.thrown }); // each target says itself what is left to the GM
  return [
    `${attacker.slice(0, 100)}${r.area === 'shell' ? ' fires a shotgun shell' : ''} with ${weapon}: ${areaRollText(r)}`,
    ...(r.damage_rolls ? [`damage ${r.damage_rolls.join(' + ')}`] : []),
    ...r.targets.map((t) => areaTargetText(t, r)),
    ...(ammo ? [ammo] : []),
    ...(r.shooter ? [shooterText(r.shooter)!] : []),
    ...(r.weapon_jammed ? ['[WEAPON JAMMED]'] : []),
  ].join('; ');
}
