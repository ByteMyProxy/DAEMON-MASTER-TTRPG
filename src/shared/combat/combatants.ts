/**
 * Encounter combatant rules (#272), shared by server and renderer. Pure, no I/O.
 *
 * Attack STAT/skill selection, the defense mode of an attack (plan Assumption 3: melee kinds are opposed by the
 * defender's DEX + Evasion + 1d10; ranged attacks beat a DV, or the defender's dodge roll when the defender asks to
 * dodge and has REF >= 8), NPC armor as `ArmorSource`s, and the bounds of a stored combatant. The bounds are invented
 * caps (plan Assumption 7), not rules. Every stored or client value is untrusted: read through `ownValue` into
 * `Object.create(null)` maps.
 */
import { AUTOFIRE_SKILL } from './fireModes.js';
import { usesRange, type AttackKind } from './rules.js';
import type { ArmorLocation, ArmorSource } from './armorSources.js';
import type { CombatantArmor } from '../types/combat.js';
import { ownValue } from '../utils/rawObject.js';

export const CPR_STATS = ['INT', 'REF', 'DEX', 'TECH', 'COOL', 'WILL', 'LUCK', 'MOVE', 'BODY', 'EMP'] as const;
export type CprStat = typeof CPR_STATS[number];

export const COMBATANT_LIMITS = {
  stat: [1, 20], skill: [0, 10], hpMax: [1, 200], sp: [0, 50], name: 100, skillName: 50, skills: 40, combatants: 30,
} as const;

/** Defenders with REF 8 or more may dodge ranged attacks. */
export const DODGE_MIN_REF = 8;

/** RAW Weapon Skills of ranged weapons (Core Rulebook weapon tables); Autofire replaces them only for Autofire. */
export const RANGED_WEAPON_SKILLS = ['Archery', 'Handgun', 'Heavy Weapons', 'Shoulder Arms'] as const;

/** Skill names a combatant row may hold (linear pattern, CWE-1333 safe). Prototype names are refused separately. */
export const SKILL_NAME_PATTERN = "^[A-Za-z][A-Za-z0-9 ()'/&-]{0,49}$";
export const SKILL_NAME_RE = new RegExp(SKILL_NAME_PATTERN);
export const PROTO_NAMES: readonly string[] = ['__proto__', 'constructor', 'prototype'];

export const ENCOUNTER_ERRORS = {
  COMBATANT_STAT_MISSING: 'Combatant is missing a STAT this attack needs',
  DEFENDER_CANNOT_DODGE: 'Defender cannot dodge (REF below 8)',
  COMBATANT_DEFEATED: 'Combatant is defeated',
  SAME_COMBATANT: 'Attacker and target must differ',
  IDS_REQUIRED: 'encounter_id, attacker_id and target_id are required',
  ENCOUNTER_FULL: 'Encounter is full',
  PLAYER_LOCKED: 'The player combatant is edited on the character',
  NO_CHARACTER: 'No character in campaign',
  DEFENSE_ATTACKS: 'That Defense attacks with its own weapons, when an attack is due',
  TRAP_INJURY: 'The catalog has no such Critical Injury.',
  DEFENSE_WEAPON: 'That weapon cannot attack',
} as const;

/** #470 inventory weapon refusals (fixed text, never row data). */
export const WEAPON_ERRORS = {
  REQUIRED: 'weapon_inventory_id is required for a weapon attack',
  UNARMED: 'Unarmed attacks take no weapon',
  NPC_ATTACKER: 'Only the player attacks with an inventory weapon',
  NOT_EQUIPPED: 'Weapon is not equipped',
  NOT_WORKING: 'This cyberweapon is not working',
  EMPTY: 'This cyberweapon is empty: load it first',
  AMMO_NEEDS: 'This ammunition does not fire without the cyberware it needs',
  JAMMED: 'Weapon is jammed',
  SHORTED: 'An EMP put this weapon out of order',
  NO_DAMAGE: 'Weapon has no damage dice in the catalog',
  MISMATCH: 'Weapon does not match the attack',
  JAM_TOO_LARGE: 'Weapon data too large to record a jam',
  CHANGED: 'Weapon changed during the attack',
  NOT_THROWN: 'A weapon in an implant or on another weapon cannot be thrown',
  NAME: 'weapon_name must name a weapon of the catalog',
  NAME_AND_ROW: 'An inventory weapon needs no weapon_name',
} as const;

/** #469 turn and Initiative refusals (fixed text). */
export const TURN_ERRORS = {
  TURN_CHANGED: 'The turn has already changed',
  INITIATIVE_NOT_ROLLED: 'Initiative has not been rolled',
  NO_ELIGIBLE_COMBATANT: 'No combatant can take a turn',
  INITIATIVE_REF_MISSING: 'Combatant has no REF for Initiative',
  TURN_LIMIT: 'This encounter has reached its turn limit',
} as const;

/**
 * Bounds of a stored Initiative (#469; invented caps, not rules): the total and every tie-break, the tie-breaks and
 * applied terms of one record, and the record's JSON size (checked before `JSON.parse`).
 */
export const INITIATIVE_LIMITS = {
  value: [-100, 100], tieBreaks: 256, terms: 24, recordBytes: 16384,
} as const;

/** Athletics, Melee Weapon, Brawling and Martial Arts are DEX skills; ranged weapons use REF. */
export function attackStatName(kind: AttackKind): 'DEX' | 'REF' {
  return kind === 'ranged' ? 'REF' : 'DEX';
}

const isSkillLevel = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= COMBATANT_LIMITS.skill[0] && v <= COMBATANT_LIMITS.skill[1];

/**
 * Skill level by name (case-insensitive, trimmed); undefined when absent or not an integer 0-10.
 * `entries` lists every usable skill (lowercased name, level), first occurrence of a name only.
 */
export type SkillLookup = ((name: string) => number | undefined) & {
  readonly entries: ReadonlyArray<readonly [string, number]>;
};

function lookupFrom(pairs: Iterable<readonly [unknown, unknown]>): SkillLookup {
  const levels = new Map<string, number>();
  const seen = new Set<string>();
  for (const [name, level] of pairs) {
    if (typeof name !== 'string') continue;
    const key = name.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (isSkillLevel(level)) levels.set(key, level);
  }
  const fn = ((name: string) => levels.get(name.trim().toLowerCase())) as SkillLookup;
  return Object.assign(fn, { entries: [...levels.entries()] });
}

/** Lookup over a `CharacterSkill[]`-shaped value (a non-array or entries without a string name give no skills). */
export function skillLookupFromList(skills: unknown): SkillLookup {
  if (!Array.isArray(skills)) return lookupFrom([]);
  const pairs: Array<readonly [unknown, unknown]> = [];
  for (const s of skills) {
    if (s === null || typeof s !== 'object' || Array.isArray(s)) continue;
    pairs.push([ownValue(s, 'name'), ownValue(s, 'level')]);
  }
  return lookupFrom(pairs);
}

/** Lookup over a stored `{ name: level }` map (own keys only). */
export function skillLookupFromMap(map: unknown): SkillLookup {
  if (map === null || typeof map !== 'object' || Array.isArray(map)) return lookupFrom([]);
  return lookupFrom(Object.keys(map).map((k) => [k, ownValue(map, k)] as const));
}

/** Highest level among `Martial Arts` and `Martial Arts (<form>)`; 0 when none. */
function martialArts(skills: SkillLookup): number {
  let best = 0;
  for (const [name, level] of skills.entries) {
    if ((name === 'martial arts' || name.startsWith('martial arts (')) && level > best) best = level;
  }
  return best;
}

/**
 * Skill level for an attack: ranged = the weapon skill (one of RANGED_WEAPON_SKILLS, or Autofire for a burst, #271; else 0), melee = Melee Weapon,
 * thrown = Athletics (#497, Core PDF p.132, p.177), brawling = Brawling, martial_arts = the best Martial Arts form. A missing skill is level 0 (RAW: no skill).
 */
export function attackSkillLevel(kind: AttackKind, weaponSkill: string | undefined, skills: SkillLookup): number {
  switch (kind) {
    case 'ranged':
      return weaponSkill !== undefined && [...RANGED_WEAPON_SKILLS, AUTOFIRE_SKILL].includes(weaponSkill)
        ? skills(weaponSkill) ?? 0
        : 0;
    case 'thrown':
      return skills('Athletics') ?? 0;
    case 'melee':
      return skills('Melee Weapon') ?? 0;
    case 'brawling':
      return skills('Brawling') ?? 0;
    case 'martial_arts':
      return martialArts(skills);
  }
}

export function evasionLevel(skills: SkillLookup): number {
  return skills('Evasion') ?? 0;
}

/** `none`: a drone nobody runs does nothing against a Melee Attack (#582). */
export type DefenseMode = 'dv' | 'dodge' | 'opposed' | 'none';

/**
 * How the defender resists: melee kinds are always opposed (`dodge` ignored); a shot or a throw beats the DV unless the
 * defender dodges, which needs REF >= DODGE_MIN_REF (`cannot_dodge`) and a known REF (`stat_missing`).
 */
export function defenseMode(
  kind: AttackKind, dodge: boolean, defenderRef: number | null,
): DefenseMode | 'cannot_dodge' | 'stat_missing' {
  if (!usesRange(kind)) return 'opposed';
  if (!dodge) return 'dv';
  if (defenderRef === null) return 'stat_missing';
  return defenderRef >= DODGE_MIN_REF ? 'dodge' : 'cannot_dodge';
}

const clampSp = (v: number): number =>
  Number.isFinite(v) ? Math.min(COMBATANT_LIMITS.sp[1], Math.max(COMBATANT_LIMITS.sp[0], Math.floor(v))) : 0;

/** One `npc` ArmorSource per location (no inventory row), current/max clamped 0-50 and current <= max. */
export function npcArmorSources(armor: CombatantArmor): ArmorSource[] {
  return (['head', 'body'] as const).map((loc: ArmorLocation) => {
    const max = clampSp(armor[loc].max);
    return { kind: 'npc', inventoryId: null, name: 'Armor', covers: [loc], current: Math.min(max, clampSp(armor[loc].current)), max };
  });
}

const isStatValue = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= COMBATANT_LIMITS.stat[0] && v <= COMBATANT_LIMITS.stat[1];

/** Stored STATs re-checked: CPR_STATS keys with integer 1-20 values only (anything else reads as absent). */
export function cleanCombatantStats(raw: unknown): Partial<Record<CprStat, number>> {
  const out = Object.create(null) as Partial<Record<CprStat, number>>;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const stat of CPR_STATS) {
    const v = ownValue(raw, stat);
    if (isStatValue(v)) out[stat] = v;
  }
  return out;
}

/** Stored skills re-checked: patterned non-prototype names, integer 0-10 levels, at most 40 entries. */
export function cleanCombatantSkills(raw: unknown): Record<string, number> {
  const out = Object.create(null) as Record<string, number>;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let n = 0;
  for (const name of Object.keys(raw)) {
    if (n >= COMBATANT_LIMITS.skills) break;
    const level = ownValue(raw, name);
    if (PROTO_NAMES.includes(name) || !SKILL_NAME_RE.test(name) || !isSkillLevel(level)) continue;
    out[name] = level;
    n++;
  }
  return out;
}
