/**
 * Pure CombatPage helpers (no React), so the page logic is testable without a component harness.
 * Rules come from `@shared/combat/rules` (shared with CombatService).
 */
import type { Driving } from '@shared/combat/driving';
import { drugStatNotes, NO_DRUG_EFFECTS } from '@shared/rules/drugEffects';
import { dosedText } from '@shared/rules/streetDrugs';
import { exposedText } from '@shared/combat/exposure';
import type { ShotLimits } from '@shared/combat/exoticRules';
import type { DeathSaveResult } from '@shared/types/combat';
import { FACEDOWN_LIMITS } from '@shared/combat/facedown';
import { hasWholeLeg, isAimed, type AttackArea } from '@shared/combat/aimedShot';
import { steers, WEAK_POINT } from '@shared/combat/vehicleTarget';
import { NPC_SHIELD_HP } from '@shared/combat/shield';
import { GRAPPLE_PENALTY } from '@shared/combat/grapple';
import { injurySide, injuryTitle } from '@shared/combat/injuredParts';
import { fellText } from '@shared/combat/injuries';
import { cannotDodge, headMultiplier, moveInjuries, withLegsOut } from '@shared/combat/injuryEffects';
import { isUnarmed, unarmedDice } from '@shared/combat/closeCombat';
import {
  hasCyberarm, injuryEffectActive, parseTreatmentOptions,
  stabilizationDv, woundState,
  npcWeaponKind, usesRange, STABILIZATION_LOST,
} from '@shared/combat/rules';
import type { AttackKind, TreatmentKind, TreatmentOption } from '@shared/combat/rules';
import { lostPartFoundation, lostPartHasSide, type InjuredCyberware, type PartReplacement } from '@shared/data/cyberwareCondition';
import { modifierNote } from '@shared/dice/modifiers';
import type { RequestTerm, RollModifier } from '@shared/dice/modifiers';
import { COMBATANT_LIMITS, DODGE_MIN_REF, RANGED_WEAPON_SKILLS, attackStatName } from '@shared/combat/combatants';
import { attackBonusTerms, bonusesFor, type AttackBonusView } from '@shared/data/attackBonus';
import { ARMOR_PENALTY_RANGE, WEAPON_QUALITIES, effectiveStat, weaponRowFacts } from '@shared/combat/derivedStats';
import type { WeaponQuality } from '@shared/combat/derivedStats';
import { rangeNamesOf } from '@shared/combat/rangeTable';
import type { Rof } from '@shared/combat/attackAction';
import type { ActiveCriticalInjury, CharacterWeapon, CyberpunkCharacter } from '@shared/types/character';
import type { CriticalInjuryRecord, Weapon } from '@shared/types/gamedata';
import type { DefenseView } from '@shared/types/netrun';
import { droneDodges } from '@shared/netrunning/defenses';
import type {
  ArmorSpChange, CombatResult, CombatStatus, CombatantView, EncounterView, InventoryWeaponStatus, NpcWeaponKind, NpcWeapons, ShieldInterposeResult,
  StabilizeResult,
} from '@shared/types/combat';

// Moved to the shared combatant rules (#272); re-exported for the page and its tests.
export { attackStatName, RANGED_WEAPON_SKILLS } from '@shared/combat/combatants';

export const ATTACK_KIND_LABELS: Readonly<Record<AttackKind, string>> = {
  ranged: 'Ranged',
  thrown: 'Thrown (Athletics)',
  melee: 'Melee Weapon',
  martial_arts: 'Martial Arts',
  brawling: 'Brawling (unarmed)',
};

/** Attack kind implied by a weapon `skill`; undefined when the skill names none (same rule as the server's kind). */
export function weaponAttackKind(skill: string | undefined): AttackKind | undefined {
  const wanted = skill?.trim().toLowerCase();
  if (wanted === 'melee weapon') return 'melee';
  if (wanted === 'brawling') return 'brawling';
  if (wanted === 'athletics') return 'thrown'; // #497
  return RANGED_WEAPON_SKILLS.some((s) => s.toLowerCase() === wanted) ? 'ranged' : undefined;
}

/**
 * Attack kinds a weapon allows. A weapon skill decides; without one (or with an unrecognised text) the weapon type or
 * derived kind does (RAW: "Melee weapons use the Melee Weapon Skill to attack"; "Exotic Weapons: Melee or Ranged"), and
 * exotic or unknown offers both.
 */
export function weaponAttackKinds(skill: string | undefined, type: CharacterWeapon['type'] | 'thrown' | undefined): AttackKind[] {
  const bySkill = weaponAttackKind(skill);
  if (bySkill !== undefined) return [bySkill];
  if (type === 'melee' || type === 'thrown') return [type];
  if (type === 'ranged') return ['ranged'];
  return ['ranged', 'melee'];
}

/**
 * Skill for a weapon attack: the catalog skill, else Melee Weapon for melee; null when the player must choose, also for
 * a ranged skill text that is not one of the ranged weapon skills (the server refuses it).
 */
export function weaponAttackSkill(kind: AttackKind, catalogSkill: string | undefined): string | null {
  if (kind === 'ranged') {
    const wanted = catalogSkill?.trim().toLowerCase();
    return RANGED_WEAPON_SKILLS.find((s) => s.toLowerCase() === wanted) ?? null;
  }
  if (kind === 'thrown') return 'Athletics'; // also what else is thrown (#497, Core PDF p.177)
  if (catalogSkill !== undefined) return catalogSkill;
  return kind === 'melee' ? 'Melee Weapon' : null;
}

export const WEAPON_SKILL_UNKNOWN_TEXT =
  'This weapon is not in the current catalog, so its skill is unknown. Choose the skill to attack with.';
export const WEAPON_SKILL_UNLISTED_TEXT = "This weapon's catalog entry lists no skill. Choose the skill to attack with.";

/** Fixed text shown when a weapon's skill is unknown: the catalog row lists none, or the weapon is not in the catalog. */
export function weaponSkillNotice(hasCatalogRow: boolean): string {
  return hasCatalogRow ? WEAPON_SKILL_UNLISTED_TEXT : WEAPON_SKILL_UNKNOWN_TEXT;
}

/** Level of the character skill with this name (case-insensitive, trimmed), or undefined. */
export function skillLevel(character: CyberpunkCharacter, name: string): number | undefined {
  const wanted = name.trim().toLowerCase();
  const found = (character.skills ?? []).find(
    (s) => typeof s?.name === 'string' && s.name.trim().toLowerCase() === wanted,
  );
  return typeof found?.level === 'number' ? found.level : undefined;
}

/** What can be done with a weapon: its own kinds, and a melee weapon can be thrown unless it is built in (#497). */
export function weaponWays(skill: string | undefined, type: CharacterWeapon['type'] | 'thrown' | undefined, builtIn = false): AttackKind[] {
  const kinds = weaponAttackKinds(skill, type);
  return kinds.includes('melee') && !builtIn ? [...kinds, 'thrown'] : kinds;
}

/**
 * BODY-based damage for Brawling / Martial Arts, as the server rolls it (#520; null for weapon attacks and without a BODY). BODY with its implants (#487) and the
 * Cyberarm (#317) come from the combat status; the sheet's natural BODY and stored list until it is there.
 */
export function bodyDamageDice(
  kind: AttackKind, character: CyberpunkCharacter, status?: Pick<CombatStatus, 'effective_stats' | 'cyberarm'> | null,
): string | null {
  return unarmedDice(kind, status?.effective_stats?.BODY ?? character.stats?.BODY, status?.cyberarm ?? hasCyberarm(character));
}

// ── Wounds ──────────────────────────────────────────────────────────────────

const WOUND_LABELS = {
  full: 'Full Health',
  light: 'Lightly Wounded',
  serious: 'Seriously Wounded',
  mortal: 'Mortally Wounded',
} as const;

/** #535: what a day of rest would do; null when there is nothing to heal, and for the dead. At full HP `stabilized` is only kept while a lowered maximum hides damage (#487). */
export function restState(status: (Pick<CombatStatus, 'hp' | 'stabilized' | 'dead'> & Partial<Pick<CombatStatus, 'exposed'>>) | null): { label: string; text: string } | null {
  if (!status || status.dead) return null;
  if (status.exposed) return { label: 'Exposed', text: exposedText(status.exposed) }; // #538
  if (status.hp.current >= status.hp.max && !status.stabilized) return null;
  return status.stabilized ? { label: 'Stabilized', text: 'Stabilized: a full day of rest heals.' }
    : { label: 'Not stabilized', text: 'Not stabilized: a day of rest heals nothing until somebody stabilizes your character.' };
}
export const STABILIZATION_LOST_LINE = 'No longer stabilized: a day of rest heals nothing until somebody stabilizes them again.';

export function woundLabel(current: number, max: number): (typeof WOUND_LABELS)[keyof typeof WOUND_LABELS] {
  return WOUND_LABELS[woundState(current, max)];
}

/** Badge for Seriously (less than half HP, rounded up) and Mortally Wounded; null otherwise. */
export function getWoundBadge(current: number, max: number): { label: string; cls: string } | null {
  const ws = woundState(current, max);
  if (ws === 'mortal') return { label: 'MORTALLY WOUNDED', cls: 'border-danger text-danger' };
  if (ws === 'serious') return { label: 'SERIOUSLY WOUNDED', cls: 'border-warning text-warning' };
  return null;
}

/** Stabilization DV for the current wound state; null at full HP (nothing to stabilize). */
export function stabilizeDvFor(current: number, max: number): number | null {
  const ws = woundState(current, max);
  return ws === 'full' ? null : stabilizationDv[ws];
}

/** One line for the log and the last result. */
export const stabilizeText = (skill: string, r: StabilizeResult): string =>
  `Stabilize (${skill}): ${r.success ? 'SUCCESS' : 'FAILED'} (roll ${r.roll} vs DV ${r.dv})${r.unconscious ? `; HP ${r.hp_before} → ${r.hp_after}, unconscious for 1 minute` : ''}`;

// ── Critical injuries ───────────────────────────────────────────────────────

export type InjuryStatus = 'active' | 'quick-fixed' | 'treated';

export function injuryStatus(injury: ActiveCriticalInjury): InjuryStatus {
  if (injury.treated) return 'treated';
  if (!injuryEffectActive(injury)) return 'quick-fixed';
  return 'active';
}

export function injuryKey(injury: Pick<ActiveCriticalInjury, 'name' | 'body_part' | 'until' | 'side'>): string {
  return `${injury.body_part}:${injuryTitle(injury)}${injury.until ? ':minute' : ''}`;
}

/** #521: the treatable injuries once per name and side (#533); several without a side are one entry with a count. */
export function treatableChoices(injuries: readonly ActiveCriticalInjury[]): { key: string; label: string }[] {
  const byKey = new Map<string, ActiveCriticalInjury[]>();
  for (const i of injuries) if (!i.treated && !i.until) byKey.set(injuryKey(i), [...(byKey.get(injuryKey(i)) ?? []), i]);
  return [...byKey].map(([key, list]) => {
    const fixed = list.filter((i) => i.quick_fixed).length;
    const note = fixed === 0 ? '' : fixed === list.length ? ', quick-fixed' : `, ${fixed} quick-fixed`;
    return { key, label: `${injuryTitle(list[0])}${list.length > 1 ? ` x${list.length}` : ''} (${list[0].body_part}${note})` };
  });
}

/** The record a treatment of this kind goes to, as the server picks it: a Quick Fix takes one that has none yet. */
export function treatableInjury<I extends ActiveCriticalInjury>(injuries: readonly I[], key: string, kind: TreatmentKind): I | undefined {
  const open = injuries.filter((i) => !i.treated && !i.until && injuryKey(i) === key);
  return (kind === 'quick_fix' ? open.find((i) => !i.quick_fixed) : undefined) ?? open[0];
}

/** Stored table text for the kind; old saves without it fall back to the catalog row (same location + name). */
export function treatmentText(
  injury: ActiveCriticalInjury,
  kind: TreatmentKind,
  catalog: readonly CriticalInjuryRecord[],
): string | undefined {
  const stored = injury[kind];
  if (typeof stored === 'string') return stored;
  const row = catalog.find((r) => r.location === injury.body_part && r.name === injury.name);
  return typeof row?.[kind] === 'string' ? row[kind] : undefined;
}

/** #316: a cloned part of the hospital visit, what a Treatment uses when nothing else is said. */
export const INCLUDED_CLONE: PartReplacement = { part: 'cloned', bought: false };

/** The `replacement` of a treat-injury request; undefined when no natural part is replaced. */
export function replacementBody(injury: { name: string; side?: unknown; cyber?: InjuredCyberware }, kind: TreatmentKind, cybertech: boolean, value: PartReplacement): PartReplacement | undefined {
  const foundation = lostPartFoundation(injury.name);
  if (kind !== 'treatment' || cybertech || injury.cyber === 'cyber' || foundation === undefined) return undefined;
  const side = injurySide(injury) ?? value.side; // #533: it goes where the part was lost
  return { part: value.part, bought: value.bought, ...(side !== undefined && lostPartHasSide(foundation) && { side }) };
}

/** "; replaced by a cloned part (left)", or '' for an injury without a replaced part. */
export function replacedText(injury: ActiveCriticalInjury): string {
  if (injury.replaced_by !== 'cloned' && injury.replaced_by !== 'medical_grade') return '';
  const side = injury.side === 'left' || injury.side === 'right' ? ` (${injury.side})` : '';
  return `; replaced by ${injury.replaced_by === 'cloned' ? 'a cloned part' : 'medical-grade cyberware'}${side}`;
}

export type TreatChoice =
  | { ok: true; options: TreatmentOption[] }
  | { ok: false; reason: string; raw?: string };

/** What the Treat form may offer for this injury and kind, or why it is disabled. */
export function treatmentChoice(
  injury: ActiveCriticalInjury,
  kind: TreatmentKind,
  catalog: readonly CriticalInjuryRecord[],
): TreatChoice {
  if (injury.treated) return { ok: false, reason: 'Already treated' };
  if (kind === 'quick_fix' && injury.quick_fixed) {
    return { ok: false, reason: 'Already quick-fixed: the effect returns after a Rest' };
  }
  const text = treatmentText(injury, kind, catalog);
  const parsed = parseTreatmentOptions(text);
  if (parsed === 'N/A') {
    return { ok: false, reason: kind === 'quick_fix' ? 'No Quick Fix for this injury' : 'No Treatment for this injury' };
  }
  if (parsed === 'permanent' && kind === 'treatment') {
    return { ok: false, reason: 'A Quick Fix heals this injury permanently' };
  }
  if (parsed === null || parsed === 'permanent') {
    return { ok: false, reason: 'Treatment text not machine-readable: use a manual roll', raw: text };
  }
  return { ok: true, options: parsed };
}

export function formatTreatmentOptions(options: readonly { skill: string; dv: number }[]): string {
  return options.map((o) => `${o.skill} DV${o.dv}`).join(' / ');
}

/**
 * Text after a location's SP (#270): the source name, "no armor" when the inventory has no armor source and the SP is
 * 0, else null (world-state mode with no source: SP only).
 */
export function armorSourceLabel(
  sp: { current: number; max: number },
  source: CombatStatus['armor']['head_source'],
  sources: CombatStatus['armor']['sources'],
): string | null {
  if (source) return source.name;
  if (Array.isArray(sources) && sources.length === 0 && sp.current === 0 && sp.max === 0) return 'no armor';
  return null;
}

/** The piece, and which part of it when it covers head and body (#613). */
export const armorPart = (c: ArmorSpChange): string => (c.location ? `${c.name} (${c.location})` : c.name);

/** "Name before → after" per row that recovered SP on a rest (#270). */
export function formatArmorRecovered(changes: readonly ArmorSpChange[]): string {
  return changes.map((c) => `${armorPart(c)} ${c.sp_before} → ${c.sp_after}`).join(', ');
}

// ── Encounters (#272) ───────────────────────────────────────────────────────

/** Default target: a player attacker targets the first non-defeated NPC, an NPC attacker the player; null if none. */
export function defaultTarget(view: EncounterView | null, attackerId: string): CombatantView | null {
  if (!view) return null;
  const attacker = view.combatants.find((c) => c.id === attackerId);
  if (!attacker) return null;
  const wanted = attacker.kind === 'player' ? 'npc' : 'player';
  return view.combatants.find((c) => c.kind === wanted && !c.vehicle && !c.defeated && c.id !== attackerId) ?? null;
}

/**
 * Who acts and at whom (#784): the board's choice while both still stand, else the player, and whoever they are in a
 * Grapple with or `defaultTarget` names. A Defense the player's side runs (`defenses`) goes for the others.
 */
export function currentPair(view: EncounterView | null, actorId: string, targetId: string, defenses: readonly Pick<DefenseView, 'combatant_id' | 'controller'>[] = []) {
  const live = (view?.combatants ?? []).filter((c) => !c.defeated);
  const actors = live.filter((c) => !c.vehicle); // #590: a vehicle does nothing by itself
  const attacker = actors.find((c) => c.id === actorId) ?? actors.find((c) => c.kind === 'player') ?? actors[0];
  const targets = live.filter((c) => c.id !== attacker?.id);
  const run = defenses.find((d) => d.combatant_id !== undefined && d.combatant_id === attacker?.id);
  const own = run !== undefined && run.controller !== 'demon' && run.controller !== 'nobody';
  const target = targets.find((c) => c.id === targetId) ?? targets.find((c) => c.id === attacker?.grapple?.other)
    ?? (own ? targets.find((c) => c.kind === 'npc' && !c.vehicle) : attacker ? defaultTarget(view, attacker.id) : null) ?? targets[0];
  return { actors, live, attacker, targets, target } as { actors: CombatantView[]; live: CombatantView[]; attacker?: CombatantView; targets: CombatantView[]; target?: CombatantView };
}

export interface AttackRequestInput {
  campaignId: string;
  encounterId: string;
  attackerId: string;
  targetId: string;
  kind: AttackKind;
  /** Of a weapon; the server works out the dice of an unarmed attack itself (#520). */
  damage: string;
  location: AttackArea;
  /** #521, with `held_item`: the player's inventory row, or `ranged`/`melee` of an NPC. */
  heldItem?: string;
  /** #520: an NPC with a Cyberarm; sent for Brawling only. */
  cyberarm?: boolean;
  /** Ranged only: one of RANGED_WEAPON_SKILLS. */
  weaponSkill?: string;
  /** Ranged and thrown (#519): m/yds to the target; the server reads the DV from the range table. */
  distance?: number;
  /** Ranged only (#519): the row of the range table, for a weapon that does not say it. */
  weaponType?: string;
  /** #519: the catalog weapon of an attacker without an inventory row; its facts are the server's to read. */
  weaponName?: string;
  /** Ranged and thrown: the target dodges instead of the DV. */
  dodge?: boolean;
  /** #525: the target puts a shield in the way instead of any defense of their own. */
  interpose?: boolean;
  /** #593: the bulletproof glass the target sits behind is open or not in the way. */
  noGlass?: boolean;
  /** #468: request terms (validated by buildRequestTerms); sent only when non-empty. */
  modifiers?: RequestTerm[];
  /** #494: the player's Luck for this attack; sent only above 0. */
  luck?: number;
  /** #599: Luck put aside for the second chance; sent only above 0. */
  secondLuck?: number;
  /** #470: the player's inventory weapon row; sent for ranged/melee only (the server refuses it for unarmed kinds). */
  weaponInventoryId?: string;
  /** #522: which arrow a bow shoots. */
  arrowId?: string;
  /** #603: with what the weapon's text says it can be filled with. */
  filled?: boolean;
  /** #271: a burst instead of one shot. */
  autofire?: boolean;
}

/**
 * `POST /api/game/attack` body. The server reads the attacker's STAT/skill and the defender's values itself, so none
 * are sent; `weapon_skill`, `distance`, `weapon_type` and `dodge` are sent for ranged attacks and throws only (`weapon_skill` for ranged ones alone).
 */
export function attackBody(i: AttackRequestInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    campaign_id: i.campaignId,
    encounter_id: i.encounterId,
    attacker_id: i.attackerId,
    target_id: i.targetId,
    location: i.location,
    attack_kind: i.kind,
  };
  if (i.location === 'held_item') body.held_item = i.heldItem;
  if (i.kind === 'ranged') {
    body.weapon_skill = i.weaponSkill;
    if (i.weaponType !== undefined) body.weapon_type = i.weaponType;
    if (i.autofire) body.fire_mode = 'autofire';
    if (i.filled) body.filled = true; // #603
  }
  if (usesRange(i.kind)) {
    body.distance = i.distance;
    body.dodge = i.dodge === true && !i.interpose;
  }
  if (i.interpose) body.interpose = true;
  if (i.noGlass) body.no_glass = true;
  if (!usesRange(i.kind)) body.in_reach = true; // the form attacks only a target within reach (#520)
  if (i.kind === 'brawling' && i.cyberarm) body.cyberarm = true;
  if (!isUnarmed(i.kind)) {
    if (i.damage !== '') body.weapon_damage = i.damage; // #598: there are weapons without damage
    if (i.weaponInventoryId !== undefined) body.weapon_inventory_id = i.weaponInventoryId;
    if (i.arrowId !== undefined) body.ammo_inventory_id = i.arrowId;
    if (i.weaponName !== undefined) body.weapon_name = i.weaponName;
  }
  if (i.modifiers && i.modifiers.length > 0) body.modifiers = i.modifiers;
  if (i.luck) body.luck_spent = i.luck;
  if (i.secondLuck) body.second_luck_spent = i.secondLuck;
  return body;
}

/** #524: `POST /api/game/area-attack` for a grenade or rocket: aimed at a place, with everybody in the blast. */
export function blastBody(i: Omit<AttackRequestInput, 'targetId' | 'location'>, targets: readonly { id: string; dodge: boolean; cover_hp?: number; interpose?: true }[]): Record<string, unknown> {
  const { target_id: _target, location: _location, dodge: _dodge, ...body } = attackBody({ ...i, targetId: '', location: 'body' });
  return { ...body, mode: 'blast', targets };
}

export const AREA_LABELS: Readonly<Record<AttackArea, string>> = { body: 'Body', head: 'Head', leg: 'Leg', held_item: 'Held item', weak_point: 'Weak point' };

/** " (Aimed Shot, leg)" for the log; '' for an attack that is not aimed. */
export const aimText = (area: AttackArea): string => (isAimed(area) ? ` (Aimed Shot, ${AREA_LABELS[area].toLowerCase()})` : '');

/** #521: what an Aimed Shot at the target's hands can go for; the server decides. Nothing that is part of an arm. */
export function heldItems(target: CombatantView | undefined, status: Pick<CombatStatus, 'weapons' | 'shields'> | null): { value: string; name: string }[] {
  if (!target || target.defense_spot !== null) return [];
  if (target.kind === 'npc') {
    return [
      ...(['ranged', 'melee'] as const).filter((k) => target.weapons && !target.weapons[k].dropped && !target.weapons[k].none).map((k) => ({ value: k as string, name: k === 'ranged' ? 'Ranged weapon' : 'Melee weapon' })),
      ...(target.shield?.in_hand && !target.shield.kind ? [{ value: 'shield', name: target.shield.name }] : []),
    ];
  }
  return [
    ...(status?.weapons ?? []).filter((w) => w.equipped && !w.cyberweapon && !w.attached && !w.grenade),
    ...(status?.shields ?? []).filter((s) => s.equipped && !s.held_in),
  ].map((i) => ({ value: i.inventory_id, name: i.name }));
}

/** What an Aimed Shot does when damage gets through the armor. */
export function aimEffect(area: AttackArea, target: CombatantView | undefined, attacker?: CombatantView): string {
  const injuries = target?.critical_injuries ?? [];
  if (area === 'head') {
    const times = headMultiplier(injuries);
    return times > 2 ? `Damage through head SP is multiplied by ${times}, because of a Critical Injury.` : 'Damage through head SP is doubled.';
  }
  if (area === 'leg') return hasWholeLeg(injuries) ? 'Any damage through body SP breaks a leg: a Critical Injury with its 5 Bonus Damage.' : 'Both legs are broken or gone already: only the normal damage.';
  if (area === 'weak_point') return `What gets past the SP counts ${WEAK_POINT.times} times.${target?.vehicle?.moving ? ` A Melee Attack has to beat DV ${WEAK_POINT.dv}, because it moves${target.steered_by && steers(target, attacker) ? `, and the roll of ${target.steered_by.name}, who steers it` : ''}.` : ''}`; // #590
  if (area === 'held_item') return 'Any damage through body SP makes the target drop the item. Picking it up takes an Action.';
  return '';
}

/** #773: what a fire does (Core PDF p.180, p.347). */
export const fireText = (damage: number): string => `On fire: ${damage} straight to HP at the end of each Turn until an Action puts it out`;

/** #521, #527: what an Aimed Shot or a strike of Martial Arts did besides its damage. */
export function aimedText(r: Pick<CombatResult, 'aimed_injury' | 'dropped' | 'dropped_by_injury' | 'special_move' | 'prone' | 'ignited'> & Partial<Pick<CombatResult, 'resist'>>): string {
  return [r.ignited && fireText(r.ignited), r.aimed_injury && `Critical Injury: ${injuryTitle(r.aimed_injury)}${r.special_move || r.resist ? '' : ' (Aimed Shot)'}`, r.prone && 'Prone', r.dropped && `Dropped: ${r.dropped.name}. Picking it up takes an Action`, fellText(r.dropped_by_injury)].filter(Boolean).join('; ');
}

/** #605 (Core PDF p.345): a weapon with a Smartgun Link that fires all the same. */
export const smartgunText = (state: NonNullable<InventoryWeaponStatus['smartgun']>): string => (state === 'connected' ? 'Smartgun Link connected'
  : 'Smartgun Link not connected, so it adds nothing: it takes free Interface Plugs or a Subdermal Grip, and a Neural Link');

/** #551, #605: what cyberoptics and attachments do for the attack as it stands, or what is missing for the bonus at long range; '' = nothing. */
export function attackBonusLine(bonuses: readonly AttackBonusView[], attack: Parameters<typeof attackBonusTerms>[1]): string {
  const terms = attackBonusTerms(bonuses, attack);
  const added = terms.length > 0 ? `Added by gear: ${terms.map((t) => `${t.label} +${t.value}`).join(', ')}` : '';
  const far = attack.kind === 'ranged' && attack.distance === undefined ? bonusesFor(bonuses, attack.mode).find((b) => b.kind === 'range') : undefined;
  const hint = far?.kind === 'range' ? `${far.name}: +${far.value} from ${far.min_range} m/yds. Enter the distance to use it.` : '';
  return [added, hint].filter(Boolean).join('. ');
}

/**
 * #470: the player's attack weapons. `null` only without an inventory character (the legacy world-state list applies);
 * otherwise the equipped inventory weapon rows from combat-status (possibly empty), jam state included.
 */
export function weaponChoices(status: Pick<CombatStatus, 'inventory_character_id' | 'weapons'>): InventoryWeaponStatus[] | null {
  if (status.inventory_character_id === null) return null;
  return (status.weapons ?? []).filter((w) => w.equipped);
}

/** #663: what the Attack form needs of a world-state weapon (a campaign without an inventory character). */
export interface LegacyWeaponFacts {
  damage?: string;
  damage_missing?: true;
  /** #598 */
  no_damage?: true;
  /** #603 */
  filling?: string;
  shell_only?: true;
  skill?: string;
  type?: CharacterWeapon['type'] | 'thrown';
  rof?: Rof;
  autofire?: number;
  shells?: true;
  suppressive?: true;
  /** #602 */
  limits?: ShotLimits;
  burst?: number;
  /** Only when it is not the standard one. */
  quality?: WeaponQuality;
  range_names: string[];
}

/**
 * #663: a world-state weapon read by the rule of an inventory row (`weaponRowFacts`): its catalog row alone decides when
 * one exists, else the stored weapon (its range type is then asked: the server knows no name for it, #519). `type` is the derived kind when there is one (a melee-class exotic is melee).
 */
export function legacyWeaponFacts(weapon: CharacterWeapon, catalogRow: Weapon | undefined): LegacyWeaponFacts {
  const facts = weaponRowFacts(weapon, catalogRow ? { ...catalogRow } : null);
  const out: LegacyWeaponFacts = { type: facts.kind ?? catalogRow?.type ?? weapon.type, range_names: catalogRow ? rangeNamesOf(catalogRow) : [] };
  if (facts.rof !== undefined) out.rof = facts.rof;
  if (facts.autofire !== undefined) out.autofire = facts.autofire;
  if (facts.shells) out.shells = true;
  if (facts.suppressive) out.suppressive = true;
  if (facts.limits) out.limits = facts.limits;
  if (facts.burst !== undefined) out.burst = facts.burst;
  if (facts.quality !== 'standard') out.quality = facts.quality;
  if (facts.damage !== undefined) out.damage = facts.damage;
  if (facts.damage_missing) out.damage_missing = true;
  if (facts.no_damage) out.no_damage = true;
  if (facts.filling !== undefined) out.filling = facts.filling;
  if (facts.shell_only) out.shell_only = true;
  if (facts.skill !== undefined) out.skill = facts.skill;
  return out;
}

export const QUALITY_LABELS: Readonly<Record<InventoryWeaponStatus['quality'], string>> = {
  poor: 'Poor', standard: 'Standard', excellent: 'Excellent',
};

/**
 * #470 preview of the server-derived inputs, e.g. `REF 4 (8, armor -4) · DEX 2 (6, armor -4) · Seriously Wounded -2
 * to Actions`. A STAT equal to its base prints alone; a missing effective STAT is left out.
 */
export function effectiveStatLine(
  status: Pick<CombatStatus, 'effective_stats' | 'armor_penalty' | 'wound_state' | 'wound_penalty'> & Partial<Pick<CombatStatus, 'timed_penalties' | 'drug_effects' | 'wound_ignored' | 'critical_injuries' | 'legs_out'>>,
  base: Readonly<Partial<Record<'INT' | 'REF' | 'DEX' | 'MOVE', number>>>,
  driving?: Pick<Driving, 'name'>,
): string {
  const parts: string[] = [];
  const drugs = status.drug_effects ?? NO_DRUG_EFFECTS;
  for (const name of ['INT', 'REF', 'DEX', 'MOVE'] as const) {
    const eff = status.effective_stats?.[name];
    const byDrugs = drugStatNotes(drugs, name); // #612
    if (eff === null || eff === undefined || (name === 'INT' && byDrugs.length === 0)) continue;
    if (name === 'MOVE' && driving) { parts.push(`MOVE ${eff} (${driving.name})`); continue; } // #589: nothing of the driver's lowers it
    const b = base[name];
    // #570: each STAT names only what lowered it
    const why = (status.timed_penalties ?? []).filter((p) => p.stat === name).map((p) => `${p.label} -${p.value}`);
    why.push(...byDrugs);
    if (status.armor_penalty !== 0 && name !== 'INT') why.push(`armor ${status.armor_penalty}`);
    if (name === 'MOVE' && status.wound_state === 'mortal') why.push('Mortally Wounded');
    if (name === 'MOVE') why.push(...moveInjuries(withLegsOut(status.critical_injuries, status.legs_out))); // #532, #601
    parts.push(b !== undefined && b !== eff ? `${name} ${eff} (${b}, ${why.join(', ')})` : `${name} ${eff}`);
  }
  const label = status.wound_state === 'serious' ? 'Seriously Wounded' : status.wound_state === 'mortal' ? 'Mortally Wounded' : null;
  if (status.wound_ignored) parts.push('Seriously Wounded, no penalty');
  if (label !== null && status.wound_penalty !== 0) parts.push(`${label} ${status.wound_penalty} to Actions`);
  return parts.join(' · ');
}

/** #649: an NPC attacker's weapon for an attack kind; null for the player and for unarmed attacks. */
export function npcWeaponFor(c: CombatantView | undefined, kind: AttackKind): NpcWeapons[NpcWeaponKind] | null {
  const which = npcWeaponKind(kind);
  return c?.weapons && which !== null ? c.weapons[which] : null;
}

/** #649: what the server will apply to an NPC's attack, e.g. `REF 4 (6, armor -2) · Poor weapon · Jammed`; '' for nothing. */
/** `byRow`: with a weapon of a vehicle (#594), so nothing of their own weapon is said. */
export function npcAttackLine(c: CombatantView, kind: AttackKind, byRow = false): string {
  const parts: string[] = [];
  const stat = attackStatName(kind);
  const base = c.stats[stat];
  const lowered = c.timed_penalties.filter((p) => p.stat === stat).map((p) => `${p.label} -${p.value}`); // #580
  const why = [...lowered, ...(c.armor_penalty === 0 ? [] : [`armor ${c.armor_penalty}`])];
  if (base !== undefined && why.length > 0) {
    parts.push(`${stat} ${effectiveStat(stat, base, { armorPenalty: c.armor_penalty, timed: c.timed_penalties })} (${base}, ${why.join(', ')})`);
  }
  const weapon = byRow ? null : npcWeaponFor(c, kind);
  if (weapon && weapon.quality !== 'standard') parts.push(`${QUALITY_LABELS[weapon.quality]} weapon`);
  if (weapon?.jammed) parts.push('Jammed');
  if (weapon?.dropped) parts.push(weapon.taken_by ? 'Out of their hands' : 'On the ground');
  if (c.grapple) parts.push(`In a Grapple: ${GRAPPLE_PENALTY}`);
  return parts.join(' · ');
}

/**
 * "1d10(7)+crit(4) + 8 + 5 = 24" for a pool roll; `roll <total>` without dice. With `applied_modifiers` (#468) each
 * term prints as `+ Aimed Shot(-8)`; a result without terms keeps the summed modifier. A second chance (#599) says what missed before it.
 */
export function poolBreakdown(p: {
  d10Roll?: number; explodingD10?: number; penaltyD10?: number; stat?: number; skill?: number; modifier?: number;
  applied_modifiers?: readonly RollModifier[]; second_chance?: { first: number; dv: number };
}, total: number | undefined): string {
  if (p.d10Roll === undefined) return `roll ${total ?? '?'}`;
  const terms = p.applied_modifiers && p.applied_modifiers.length > 0
    ? p.applied_modifiers.map(t => ` + ${t.label}(${t.value > 0 ? `+${t.value}` : t.value})`).join('')
    : p.modifier ? ` ${p.modifier}` : '';
  const before = p.second_chance ? `missed with ${p.second_chance.first} vs ${p.second_chance.dv}, second chance: ` : '';
  return `${before}1d10(${p.d10Roll})${p.explodingD10 ? `+crit(${p.explodingD10})` : ''}${p.penaltyD10 ? `-fumble(${p.penaltyD10})` : ''}`
    + ` + ${p.stat ?? '?'}${p.second_chance ? '' : ` + ${p.skill ?? '?'}`}${terms} = ${total ?? '?'}`;
}

/** What an attack had to beat; with the mode `none` there was nothing (#785). */
export const againstText = ({ attack, defense }: Pick<CombatResult, 'attack' | 'defense'>): string => (defense?.mode === 'none' ? 'nothing defends' : `vs ${attack.dv}`);

/** The defender's side of an attack result as one line; null for a result without a defense (pre-#272 shape). */
export function defenseLogText(result: Pick<CombatResult, 'defense' | 'attack'> & Partial<Pick<CombatResult, 'shield' | 'human_shield' | 'unseen'>>, interposed = result.shield !== undefined): string | null {
  const d = result.defense;
  if (!d) return null;
  if (result.unseen && d.mode === 'none') return 'Defense: none, the target does not sense it';
  if (d.mode === 'dv') return `Defense: DV ${d.dv ?? result.attack.dv}`;
  if (d.mode === 'none' && result.human_shield) return 'Defense: none, somebody is held in the way';
  if (d.mode === 'none') return interposed ? 'Defense: none, a shield is in the way' : 'Defense: none, it cannot defend itself';
  const label = d.mode === 'dodge' ? 'Dodge' : 'Defense';
  return `${label}: ${poolBreakdown(d, d.total)} (${d.combat_number ? 'Combat Number' : 'DEX + Evasion'}${d.steered_by ? ` of ${d.steered_by}, who steers the bike` : ''})`;
}

/** #525: what the shield in the way took; '' without one. */
export function shieldText(shield: ShieldInterposeResult | undefined): string {
  if (!shield) return '';
  const { name, absorbed, hp_before, hp_after, destroyed, excess_lost } = shield;
  return `${name} takes ${absorbed} (HP ${hp_before} → ${hp_after})${destroyed ? `, destroyed${excess_lost > 0 ? `; ${excess_lost} lost` : ''}` : ''}`;
}

/** #533: whoever runs a drone does it with their skill, so an injury that keeps their own body from dodging does not count for it. */
const legsAside = (c: CombatantView, own: OwnLegs): boolean => cannotDodge(withLegsOut(c.critical_injuries, own?.legs_out)) && !c.unconscious
  && (own?.effective_stats?.REF ?? (c.stats.REF === undefined ? 0 : effectiveStat('REF', c.stats.REF, { armorPenalty: c.armor_penalty, timed: c.timed_penalties }))) >= DODGE_MIN_REF;
/** The character's own combat status: a leg that is out (#601), and REF as it is now. */
type OwnLegs = Partial<Pick<CombatStatus, 'legs_out' | 'effective_stats'>> | null;

/** #595: whether somebody can dodge it, for themselves or for everybody on their bike, in which case only the driver has to sense it. */
export const canAvoid = (c: CombatantView, attacker: CombatantView | undefined, unseen: boolean, all: readonly CombatantView[], defenses: readonly DefenseView[], own: OwnLegs = null): boolean =>
  steers(c, attacker) || (!unseen && targetDodges(c, all, defenses, own));

/** Whether a target can dodge a shot; a drone without a DEX of its own does it as whoever runs it (#582), an emplaced Defense never (#583). */
export function targetDodges(target: CombatantView, all: readonly CombatantView[], defenses: readonly DefenseView[], own: OwnLegs = null): boolean {
  if (defenses.some((d) => d.combatant_id === target.id && d.kind === 'emplaced')) return false;
  const drone = target.stats.DEX === undefined ? defenses.find((d) => d.combatant_id === target.id && d.kind === 'active') : undefined;
  if (!drone) return target.can_dodge;
  return drone.problem === undefined && droneDodges(drone.controller, all.some((c) => c.kind === 'player' && (c.can_dodge || legsAside(c, own))));
}

/** #582: the check against what a hit carries, or null. #552: poison on a cyberweapon says so also without a check. */
export function resistText({ resist, coated_with, no_effect, attack, target_kind, dosed, dose_wasted }: Pick<CombatResult, 'resist' | 'coated_with' | 'no_effect' | 'target_kind' | 'dosed' | 'dose_wasted'> & Partial<Pick<CombatResult, 'attack'>>): string | null {
  if (dosed) return dosedText(dosed).replace(/\.$/, ''); // #611
  if (dose_wasted !== undefined) return `${dose_wasted} is used up and does nothing`;
  if (no_effect) return 'It does nothing to a Defense'; // #601
  if (!resist) return coated_with !== undefined && attack?.hit ? `${coated_with} instead of weapon damage: it does nothing to a machine, else the GM settles it` : null;
  const { dv, skill, dice, injuries, eyes, flash, immune, machine, sleep, disables, injury, out_already, total, passed, damage } = resist;
  const suffers = `${injuries?.join(', ')} for a minute${eyes && target_kind !== 'player' ? ' (not with two cybereyes)' : flash && target_kind !== 'player' ? ' (not a sense that is protected)' : ''}`; // #773: the app knows only the player's cyberware
  const fails = injury !== undefined ? injury : disables !== undefined ? `${disables} ${disables === 1 ? 'piece' : 'pieces'} of cyberware or carried electronics out of order for a minute, the GM picks` : sleep ? (out_already ? 'Prone, and Unconscious already' : `Prone and asleep for ${sleep.minutes === 1 ? 'a minute' : `${sleep.minutes} minutes`}, until damage or a touch wakes them`) : suffers;
  if (machine) return 'A machine: it does nothing'; // #600
  if (immune) return injury !== undefined ? `Protected against it: no ${injury}` : flash ? 'Protected against its light and noise: it does nothing' : 'Both eyes are cyberware: it does nothing';
  if (total === undefined) return `${skill} DV ${dv}, or ${dice ? `${dice.count}d${dice.sides} straight to HP` : fails}: the GM settles it`;
  return `${skill}: ${total}${modifierNote(resist.applied_modifiers)} vs DV ${dv} — ${passed ? 'resisted' : dice ? `${damage} straight to HP` : fails}`;
}

/** #601: what such a weapon did to whoever fired it, hit or miss. */
export function shooterText(shooter: CombatResult['shooter']): string | null {
  if (!shooter) return null;
  const { injury, open, suffered, hp_after } = shooter;
  if (shooter.protected) return `The shooter is protected: no ${injury}`;
  if (open) return `The shooter suffers a ${injury} unless they are protected: the GM settles it`;
  return suffered ? `The shooter is not protected: ${suffered}, HP ${hp_after}${shooter.stabilization_lost ? `; ${STABILIZATION_LOST}` : ''}` : `The shooter has a ${injury} on both sides already`;
}

/** #553: the round a built-in gun fired, hit or miss, or null; #497: what was thrown. What the server does not work out is the GM's, also on a miss (a second chance to hit). */
export function ammoText({ gm_effect, ...r }: Parameters<typeof roundText>[0] & Pick<CombatResult, 'gm_effect'>): string | null {
  // #598: what a weapon without damage does when it hits
  const open = gm_effect && r.attack?.hit && !r.shield && !r.human_shield && !r.window && !r.resist ? 'This weapon deals no damage: the GM says what the hit does' : null;
  return [roundText(open ? { ...r, attack: undefined, ammo: r.ammo && { ...r.ammo, gm: undefined } } : r), open].filter((t) => t !== null).join('. ') || null;
}

function roundText({ ammo, thrown, attack, shield, human_shield, window, ...own }: Pick<CombatResult, 'ammo' | 'thrown' | 'resist' | 'damage'> & Partial<Pick<CombatResult, 'attack' | 'shield' | 'human_shield' | 'window'>>): string | null {
  const { resist, damage } = human_shield ?? own; // #526: the person in the way took it
  if (!ammo) return thrown ? 'The weapon is no longer in hand until somebody picks it up' : null;
  const rest = (ammo.gm && !shield && !window) || (attack?.hit && !resist && !damage && !shield && !window); // #525, #593: a shield and glass stop all of it
  const left = ammo.left === undefined ? '' : ammo.left > 0 ? `; ${ammo.left} left` : '; the weapon is empty now';
  return `${thrown ? 'Thrown' : 'Fired'}: ${ammo.name}${left}${rest ? '. The GM settles what else this ammunition does' : ''}`;
}

/** Skills the Add NPC dialog offers (one weapon skill per NPC; Evasion has its own field). */
export const NPC_DIALOG_SKILLS = [...RANGED_WEAPON_SKILLS, 'Athletics', 'Melee Weapon', 'Brawling',
  'Martial Arts (Aikido)', 'Martial Arts (Karate)', 'Martial Arts (Judo)', 'Martial Arts (Taekwondo)'] as const;

export interface NpcDialogFields {
  name: string;
  hp: string;
  headSp: string;
  bodySp: string;
  ref: string;
  dex: string;
  body: string;
  evasion: string;
  /** #626: for a Facedown; the Reputation is negative for cowardice, '' = none. */
  cool: string;
  reputation: string;
  /** #523: against Suppressive Fire, and to lay it down. */
  will: string;
  /** #527: a Flying Kick asks for it. */
  move: string;
  concentration: string;
  autofire: string;
  /** '' = no weapon skill. */
  weaponSkill: string;
  weaponSkillLevel: string;
  /** #649: '' = none; a signed whole number -10..0. */
  armorPenalty: string;
  /** #649: '' = standard. */
  rangedQuality: string;
  meleeQuality: string;
  /** #525: '' = no shield. */
  shieldHp: string;
}

export interface NpcDialogInput {
  name: string;
  hp_max: number;
  stats: Record<string, number>;
  skills: Record<string, number>;
  armor: { head: { current: number; max: number }; body: { current: number; max: number } };
  armor_penalty?: number;
  weapon_quality?: Partial<Record<NpcWeaponKind, WeaponQuality>>;
  shield?: { current: number; max: number };
  reputation?: number;
}

export type NpcDialogResult = { ok: true; input: NpcDialogInput } | { ok: false; error: string };

/** Integer in [min, max] from a text field (digits only, at most 3); null otherwise. */
function strictInt(text: string, min: number, max: number): number | null {
  const t = text.trim();
  if (!/^\d{1,3}$/.test(t)) return null;
  const n = Number(t);
  return n >= min && n <= max ? n : null;
}

const rangeError = (label: string, [min, max]: readonly [number, number]) =>
  `${label} must be a whole number between ${min} and ${max}`;

/** #626: what the dialogs ask for an NPC's Reputation, and how it is read; null: not one. */
export const REPUTATION_LABEL = `Reputation (${FACEDOWN_LIMITS.reputation[0]} to ${FACEDOWN_LIMITS.reputation[1]}, negative for cowardice)`;
export const REPUTATION_RANGE = rangeError('Reputation', FACEDOWN_LIMITS.reputation);
export function readNpcReputation(text: string): number | null {
  const n = /^-?\d{1,2}$/.test(text.trim()) ? Number(text) : NaN;
  return n >= FACEDOWN_LIMITS.reputation[0] && n <= FACEDOWN_LIMITS.reputation[1] ? n || 0 : null;
}

/**
 * Add NPC dialog fields -> the combatant request body (Initiative is rolled on the server, #469). STATs and Evasion are optional
 * (blank = absent; the server refuses an attack that needs a missing STAT); bounds come from COMBATANT_LIMITS. Every
 * error is fixed text.
 */
export function parseNpcDialog(f: NpcDialogFields): NpcDialogResult {
  const name = f.name.trim();
  if (!name) return { ok: false, error: 'Name is required' };
  if ([...name].length > COMBATANT_LIMITS.name) {
    return { ok: false, error: `Name must be ${COMBATANT_LIMITS.name} characters or fewer` };
  }
  const hp = strictInt(f.hp, ...COMBATANT_LIMITS.hpMax);
  if (hp === null) return { ok: false, error: rangeError('Max HP', COMBATANT_LIMITS.hpMax) };
  const headSp = strictInt(f.headSp, ...COMBATANT_LIMITS.sp);
  if (headSp === null) return { ok: false, error: rangeError('Head SP', COMBATANT_LIMITS.sp) };
  const bodySp = strictInt(f.bodySp, ...COMBATANT_LIMITS.sp);
  if (bodySp === null) return { ok: false, error: rangeError('Body SP', COMBATANT_LIMITS.sp) };

  const stats: Record<string, number> = {};
  for (const [stat, text] of [['REF', f.ref], ['DEX', f.dex], ['BODY', f.body], ['WILL', f.will], ['MOVE', f.move], ['COOL', f.cool]] as const) {
    if (text.trim() === '') continue;
    const v = strictInt(text, ...COMBATANT_LIMITS.stat);
    if (v === null) return { ok: false, error: rangeError(stat, COMBATANT_LIMITS.stat) };
    stats[stat] = v;
  }
  const skills: Record<string, number> = {};
  for (const [skill, text] of [['Evasion', f.evasion], ['Concentration', f.concentration], ['Autofire', f.autofire]] as const) {
    if (text.trim() === '') continue;
    const v = strictInt(text, ...COMBATANT_LIMITS.skill);
    if (v === null) return { ok: false, error: rangeError(skill, COMBATANT_LIMITS.skill) };
    skills[skill] = v;
  }
  if (f.weaponSkill !== '') {
    if (!(NPC_DIALOG_SKILLS as readonly string[]).includes(f.weaponSkill)) {
      return { ok: false, error: 'Choose a weapon skill from the list' };
    }
    const v = strictInt(f.weaponSkillLevel, ...COMBATANT_LIMITS.skill);
    if (v === null) return { ok: false, error: rangeError('Weapon skill level', COMBATANT_LIMITS.skill) };
    skills[f.weaponSkill] = v;
  }
  const input: NpcDialogInput = {
    name, hp_max: hp, stats, skills,
    armor: { head: { current: headSp, max: headSp }, body: { current: bodySp, max: bodySp } },
  };

  // #649: only what differs from the defaults (0, standard) is sent
  const penaltyText = f.armorPenalty.trim();
  if (penaltyText !== '') {
    const penalty = /^-?\d{1,2}$/.test(penaltyText) ? Number(penaltyText) : NaN;
    if (!(penalty >= ARMOR_PENALTY_RANGE[0] && penalty <= ARMOR_PENALTY_RANGE[1])) {
      return { ok: false, error: rangeError('Armor penalty', ARMOR_PENALTY_RANGE) };
    }
    if (penalty !== 0) input.armor_penalty = penalty;
  }
  for (const [kind, text] of [['ranged', f.rangedQuality], ['melee', f.meleeQuality]] as const) {
    if (text === '') continue;
    const quality = WEAPON_QUALITIES.find((q) => q === text);
    if (quality === undefined) return { ok: false, error: 'Choose a weapon quality from the list' };
    if (quality !== 'standard') input.weapon_quality = { ...input.weapon_quality, [kind]: quality };
  }
  if (f.reputation.trim() !== '') {
    const reputation = readNpcReputation(f.reputation);
    if (reputation === null) return { ok: false, error: REPUTATION_RANGE };
    if (reputation !== 0) input.reputation = reputation;
  }
  if (f.shieldHp.trim() !== '') {
    const shield = strictInt(f.shieldHp, ...NPC_SHIELD_HP);
    if (shield === null) return { ok: false, error: rangeError('Shield HP', NPC_SHIELD_HP) };
    input.shield = { current: shield, max: shield };
  }
  return { ok: true, input };
}

/** Why Roll Initiative is disabled (fixed text), or null when it can be pressed (#469, A12). */
export function rollInitiativeBlocker(
  hasEncounter: boolean,
  rows: ReadonlyArray<{ initiative: number | null; refMissing: boolean; defense?: boolean }>,
): string | null {
  if (!hasEncounter) return 'Start a combat first';
  const unrolled = rows.filter((r) => r.initiative === null && !r.defense);
  if (unrolled.length === 0) return 'Everyone has rolled Initiative';
  if (unrolled.some((r) => r.refMissing)) return 'REF needed: give every combatant a REF first';
  return null;
}

/** #531 */
export const deathSaveText = (r: DeathSaveResult): string => (
  `${r.name ? `${r.name.slice(0, 100)}, ` : ''}Death Save: rolled ${r.roll}, must roll under ${r.target} — ${r.survived ? 'SURVIVED' : r.name ? 'DEAD' : 'FAILED: dead'}`);
