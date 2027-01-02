// Shared catalog validation (#250). No Node APIs: src/shared is compiled into the renderer too.
// CATALOG_VALIDATORS is the one type-guard set used by GameDataService (expansion items and
// correction upserts) and, from Phase 3, by GameDataLoader, so both sides agree by construction.
//
// Presence rules = the extractor schemas' `required` arrays (GameDataExtractor.ts WEAPON_SCHEMA ...
// VEHICLES_SCHEMA), never stricter, except where noted. Enum allowlists and length caps are kept so
// free-form values can never become prototype-named map keys (SEC-4, F1).
import { isExoticRules } from '../combat/exoticRules.js';
import { FIRE_MAX } from '../combat/ammoEffects.js';
import { SPECIAL_MOVES, SPECIAL_MOVE_IDS } from '../combat/specialMoves.js';
import type { CatalogCategory, CatalogItemMap, EconomyKind, HazardKind } from '../types/gamedata.js';
import { AUDIENCES, AWARENESS_ABILITIES, ENCOUNTER_TABLES, TEAM_MEMBER_STATS, NPC_BLOCK_STATS, NPC_TIERS, HAZARD_INTENSITIES, HAZARD_KINDS, RADIATION_ZONES, DANGER_TIERS, SERVICE_UNITS, INSTALL_VENUES, ECONOMY_KINDS, UPGRADE_CLASSES, RANGE_MODES, SCULPT_TYPES, THERAPY_KINDS, LIFEPATH_SLUG_RE, NET_BODY_ROLL, NET_LOBBY_ROLLS, PRICE_CATEGORIES, VEHICLE_DAMAGE, ROLE_SKILL_COUNT, ROLE_STAT_ROLLS } from '../types/gamedata.js';
import { CYBERPUNK_ROLES } from '../types/character.js';
import { DEFENSE_KINDS, isNetRating } from '../types/netrun.js';
import { validShieldHp } from './shields.js';
import { iceStatInRange } from './iceStats.js';
import { normSkillName } from '../rules/improvement.js';
import { stripInvisible } from '../utils/displayText.js';

/** The 10 Cyberpunk Red stats. Shared with the character-library schema. */
export const CHARACTER_STATS = ['INT', 'REF', 'DEX', 'TECH', 'COOL', 'WILL', 'LUCK', 'MOVE', 'BODY', 'EMP'] as const;

/** Keys that must never be used as object-literal map keys (F1). */
export const KEY_DENY: ReadonlySet<string> = new Set([
  ...Object.getOwnPropertyNames(Object.prototype),
  '__proto__',
  'prototype',
]);

const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** A cost is a finite, non-negative number. */
export function validCost(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

/** Shallow copy of obj's own enumerable keys, without __proto__/constructor/prototype. */
export function stripProtoKeys(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(obj)) {
    if (!PROTO_KEYS.has(k)) out[k] = obj[k];
  }
  return out;
}

const AVAILABILITIES = ['cheap', 'everyday', 'costly', 'premium', 'expensive', 'very_expensive', 'luxury', 'super_luxury'];
const WEAPON_TYPES = ['melee', 'ranged', 'exotic'];
const WEAPON_QUALITIES = ['poor', 'average', 'excellent'];
const COVER_ZONES = ['head', 'body'];
const CYBERWARE_CATEGORIES = ['neuralware', 'cyberoptics', 'cyberaudio', 'internal', 'external', 'fashionware', 'borgware', 'cyberlimbs'];
const INSTALL_TYPES = ['mall', 'clinic', 'hospital'];
const LIMB_TYPES = ['arm', 'leg', 'both', 'covering'];
const GEAR_QUALITIES = ['poor', 'standard', 'excellent'];
export const PROGRAM_TYPES: readonly string[] = ['booster', 'defender', 'attacker', 'black_ice', 'cyberdeck', 'hardware', 'demon', 'utility'];
/** Program types that need `stats` and `slot_cost` (guard, extractor schema and deriveFields share this list). */
export const COMBAT_PROGRAM_TYPES: readonly string[] = ['booster', 'defender', 'attacker', 'black_ice'];
/** Skill categories; shared with the extractor's SKILL_SCHEMA enum. */
export const SKILL_CATEGORIES = ['awareness', 'body', 'control', 'education', 'fighting', 'performance', 'ranged_weapon', 'social', 'technique'] as const;
const SKILL_STATS: readonly string[] = CHARACTER_STATS;
/** Ammunition types; shared with the extractor's AMMUNITION_SCHEMA enum. */
export const AMMO_TYPES = ['bullet', 'slug', 'shell', 'arrow', 'grenade', 'rocket'] as const;
/** #597 (Core PDF p.342, p.345): a bullet is made for one of these weapons. */
export const BULLET_CALIBRES = ['medium_pistol', 'heavy_pistol', 'very_heavy_pistol', 'rifle'] as const;
/** What a weapon fires and what a lot was bought as. A plain `bullet` is one nobody gave a calibre (data from before #597). */
export const WEAPON_AMMO_TYPES = [...BULLET_CALIBRES, ...AMMO_TYPES] as const;
/** Melee weapon weight classes (#475, Core PDF p.92-93); shared with the extractor's WEAPON_SCHEMA enum. */
export const MELEE_CLASSES = ['light', 'medium', 'heavy', 'very_heavy'] as const;
/** Ammunition cost units; shared with the extractor's AMMUNITION_SCHEMA enum. */
export const AMMO_COST_UNITS = ['per_10_units', 'per_unit'] as const;
/**
 * #476 (Core PDF p.191-192): vehicle table numbers. The caps are invented bounds (no rule sets them), shared with the
 * extractor's VEHICLES_SCHEMA (parity). Integers only.
 */
export const VEHICLE_LIMITS = {
  sdp: { min: 1, max: 1000 },
  combat_move: { min: 0, max: 100 },
  narrative_mph: { min: 0, max: 10000 },
  narrative_kph: { min: 0, max: 10000 },
  /** #587: the smallest number of rooms of a craft, and the most anybody can buy. */
  rooms: { min: 1, max: 50 },
} as const;
/**
 * #476 (Core PDF p.373): Demon stat block. The caps are invented bounds, shared with the extractor's
 * DEMON_STATS_SCHEMA (parity). All four keys or none; integers only; only on `type: 'demon'`.
 */
export const DEMON_STAT_LIMITS = {
  rez: { min: 1, max: 100 },
  interface: { min: 0, max: 20 },
  net_actions: { min: 0, max: 10 },
  combat_number: { min: 0, max: 30 },
} as const;
const DEMON_STAT_KEYS = Object.keys(DEMON_STAT_LIMITS) as Array<keyof typeof DEMON_STAT_LIMITS>;

type Rec = Record<string, unknown>;

function isRec(i: unknown): i is Rec {
  return typeof i === 'object' && i !== null && !Array.isArray(i);
}

/** Required string, non-empty, at most max chars. */
function str(v: unknown, max: number): boolean {
  return typeof v === 'string' && v.length > 0 && v.length <= max;
}

/** Optional string (may be empty), at most max chars. */
function optStr(v: unknown, max: number): boolean {
  return v === undefined || (typeof v === 'string' && v.length <= max);
}

/** Required non-empty string, not a prototype-named key (F1). */
function keyStr(v: unknown, max: number): boolean {
  return str(v, max) && !KEY_DENY.has(v as string);
}

function oneOf(v: unknown, allowed: readonly string[]): boolean {
  return typeof v === 'string' && allowed.includes(v) && !KEY_DENY.has(v);
}

function optOneOf(v: unknown, allowed: readonly string[]): boolean {
  return v === undefined || oneOf(v, allowed);
}

function num(v: unknown): boolean {
  return typeof v === 'number' && Number.isFinite(v);
}

// #359: the numeric ranges the extractor schemas (GameDataExtractor.ts Ajv) enforce, so hand-edited and overlay rows
// are bounded like extracted ones.
function nonNeg(v: unknown): boolean {
  return num(v) && (v as number) >= 0;
}

function optNonNeg(v: unknown): boolean {
  return v === undefined || nonNeg(v);
}

function numIn(v: unknown, min: number, max: number): boolean {
  return num(v) && (v as number) >= min && (v as number) <= max;
}

function optNumIn(v: unknown, min: number, max: number): boolean {
  return v === undefined || numIn(v, min, max);
}

/** Optional integer in [min, max] (#476). */
function optIntIn(v: unknown, min: number, max: number): boolean {
  return v === undefined || (Number.isInteger(v) && (v as number) >= min && (v as number) <= max);
}

/** #476: optional Demon stat block: own keys exactly the four DEMON_STAT_LIMITS keys (proto keys rejected), each an
 *  integer in range. */
function optDemonStats(v: unknown): boolean {
  if (v === undefined) return true;
  if (!isRec(v)) return false;
  const keys = Object.keys(v);
  if (keys.length !== DEMON_STAT_KEYS.length) return false;
  if (!keys.every(k => !PROTO_KEYS.has(k) && Object.hasOwn(DEMON_STAT_LIMITS, k))) return false;
  return DEMON_STAT_KEYS.every(k => {
    const { min, max } = DEMON_STAT_LIMITS[k];
    return Object.hasOwn(v, k) && v[k] !== undefined && optIntIn(v[k], min, max);
  });
}

function optBool(v: unknown): boolean {
  return v === undefined || typeof v === 'boolean';
}

function optStrArray(v: unknown, maxItems: number, maxLen: number): boolean {
  return v === undefined || (Array.isArray(v) && v.length <= maxItems && v.every(s => typeof s === 'string' && s.length <= maxLen));
}

/** Fields every catalog item shares: name and optional source tag. */
function base(i: Rec): boolean {
  return str(i.name, 200) && optStr(i.source, 200);
}

/** alt_fire keys (#475, Core PDF p.95, p.173): `autofire` is the multiplier (integer 2-10), the flags are exactly true. */
const ALT_FIRE_FLAGS: readonly string[] = ['suppressive_fire', 'shotgun_shell', 'explosive'];

/** Optional alt_fire object: own keys from the allowlist only (proto keys rejected), at least one. */
function optAltFire(v: unknown): boolean {
  if (v === undefined) return true;
  if (!isRec(v)) return false;
  const keys = Object.keys(v);
  if (keys.length === 0) return false;
  return keys.every(k => k === 'autofire'
    ? Number.isInteger(v[k]) && (v[k] as number) >= 2 && (v[k] as number) <= 10
    : ALT_FIRE_FLAGS.includes(k) && v[k] === true);
}

function isWeapon(i: unknown): i is CatalogItemMap['weapons'] {
  return isRec(i) && base(i) &&
    oneOf(i.type, WEAPON_TYPES) &&
    // #475: damage/rof are optional for an exotic only (no invented number, #252); WEAPON_SCHEMA if/then/else
    (i.type === 'exotic'
      ? (i.damage === undefined || str(i.damage, 50)) && optNonNeg(i.rof)
      : str(i.damage, 50) && nonNeg(i.rof)) &&
    validCost(i.cost) &&
    oneOf(i.availability, AVAILABILITIES) &&
    // skill/concealable optional: extractor table fallback emits weapons without them
    optStr(i.skill, 100) &&
    optBool(i.concealable) &&
    optNonNeg(i.magazine) &&
    optOneOf(i.quality, WEAPON_QUALITIES) &&
    (i.hands === undefined || i.hands === 1 || i.hands === 2) &&
    optOneOf(i.melee_class, MELEE_CLASSES) &&
    optOneOf(i.ammo_type, WEAPON_AMMO_TYPES) &&
    optAltFire(i.alt_fire) &&
    (i.counterpart === undefined || str(i.counterpart, 200)) &&
    (i.burns === undefined || (Number.isInteger(i.burns) && (i.burns as number) >= 1 && (i.burns as number) <= FIRE_MAX)) &&
    (i.no_critical_injury === undefined || i.no_critical_injury === true) &&
    (i.exotic_rules === undefined || isExoticRules(i.exotic_rules)) &&
    optStr(i.category, 100) &&
    optStr(i.notes, 1000) &&
    optStr(i.description, 2000) &&
    optStr(i.flavorText, 2000);
}

function isArmor(i: unknown): i is CatalogItemMap['armor'] {
  return isRec(i) && base(i) &&
    // covers is crash-critical (StepArmor calls covers.includes()); only head/body zones exist
    Array.isArray(i.covers) && i.covers.length > 0 && i.covers.length <= 2 &&
    i.covers.every(c => oneOf(c, COVER_ZONES)) &&
    // sp XOR hp (ARMOR_SCHEMA `not: { required: ['sp','hp'] }`): standard armor uses sp; a shield (CPR p.195) uses
    // hp with the isShield bound (integer 0-100), so every loaded hp row is a shield the inventory recognises
    // ARMOR_SCHEMA bounds: sp 0-50, penalty -10..0 (#359)
    (i.hp === undefined ? numIn(i.sp, 0, 50) : i.sp === undefined && validShieldHp(i.hp)) &&
    numIn(i.penalty, -10, 0) &&
    validCost(i.cost) &&
    oneOf(i.availability, AVAILABILITIES) &&
    optBool(i.is_set) &&
    optStr(i.category, 100) &&
    optStr(i.notes, 1000) &&
    optStr(i.description, 2000) &&
    optStr(i.flavorText, 2000);
}

function isCyberware(i: unknown): i is CatalogItemMap['cyberware'] {
  return isRec(i) && base(i) &&
    oneOf(i.type, CYBERWARE_CATEGORIES) &&
    // humanity_loss is a dice string ("0", "1d6", "2d6"), not a number (T1-H)
    str(i.humanity_loss, 50) &&
    validCost(i.cost) &&
    oneOf(i.install, INSTALL_TYPES) &&
    // description optional (looser than the extractor's required list)
    optStr(i.description, 2000) &&
    optOneOf(i.availability, AVAILABILITIES) &&
    optBool(i.foundational) &&
    optNonNeg(i.slots_provided) &&
    optStr(i.requires, 200) &&
    optNonNeg(i.slot_cost) &&
    optBool(i.paired) &&
    optBool(i.meat_limb) &&
    optStrArray(i.cross_slots, 10, 200) &&
    optNonNeg(i.max_per_character) &&
    optOneOf(i.limb_type, LIMB_TYPES) &&
    optBool(i.chipware) &&
    optBool(i.chipware_socket) &&
    optStr(i.category, 100) &&
    optStr(i.notes, 1000);
}

function isGear(i: unknown): i is CatalogItemMap['gear'] {
  if (!(isRec(i) && base(i) &&
    keyStr(i.category, 100) &&
    validCost(i.cost) &&
    oneOf(i.availability, AVAILABILITIES) &&
    optStr(i.description, 2000) &&
    optStr(i.special_requirements, 1000) &&
    optStr(i.notes, 1000) &&
    optOneOf(i.quality, GEAR_QUALITIES) &&
    // cross-category optional numerics retained by the extractor's gear schema
    // GEAR_SCHEMA bounds (#359): counts >= 0, penalty -10..0
    optNonNeg(i.sp) && optNumIn(i.penalty, -10, 0) && optNonNeg(i.rof) && optNonNeg(i.magazine) &&
    optNonNeg(i.slot_cost) && optNonNeg(i.seats) &&
    // shield hit points (#282): same integer 0-100 bound as GEAR_SCHEMA.hp and isShield, so an out-of-range value cannot load
    (i.hp === undefined || validShieldHp(i.hp)))) {
    return false;
  }
  if (i.skill_bonus !== undefined) {
    if (!isRec(i.skill_bonus)) return false;
    const sb = i.skill_bonus;
    if (!(Array.isArray(sb.skills) && sb.skills.length <= 50 && sb.skills.every(s => typeof s === 'string' && s.length <= 200))) return false;
    // unbounded, as in GEAR_SCHEMA (a bonus may be negative)
    if (!num(sb.bonus)) return false;
    if (!optStr(sb.notes, 500)) return false;
  }
  return true;
}

function isFashion(i: unknown): i is CatalogItemMap['fashion'] {
  return isRec(i) && base(i) &&
    keyStr(i.category, 100) &&
    keyStr(i.style, 100) &&
    validCost(i.cost) &&
    oneOf(i.availability, AVAILABILITIES) &&
    optStrArray(i.style_descriptors, 20, 200) &&
    optStr(i.description, 2000);
}

// #261: PROGRAMS_SCHEMA (GameDataExtractor.ts) is as strict as this guard: `type` is required and combat
// programs (booster/defender/attacker/black_ice) require `stats` + `slot_cost`; the extractor also runs this
// guard on every programs row (passesSchema). Do not loosen here.
/**
 * Program slot counts: integers 0-20, and program names at most 100 chars. These are the netrun state schema caps
 * (src/shared/schemas/world-state.ts, programs[].slots 0-20 and programs[].name maxLength 100), which a catalog row
 * reaches through deriveActivePrograms. PROGRAMS_SCHEMA (GameDataExtractor.ts) uses the same bounds (parity).
 */
const PROGRAM_NAME_MAX = 100;
const optProgramSlots = (v: unknown): boolean => v === undefined || (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 20);

function isProgram(i: unknown): i is CatalogItemMap['programs'] {
  if (!(isRec(i) && base(i) &&
    str(i.name, PROGRAM_NAME_MAX) &&
    oneOf(i.type, PROGRAM_TYPES) &&
    validCost(i.cost) &&
    oneOf(i.availability, AVAILABILITIES) &&
    optStr(i.class, 100) &&
    optProgramSlots(i.slot_cost) &&
    optProgramSlots(i.slots) &&
    optStr(i.effect, 2000) &&
    optStr(i.description, 2000) &&
    optStr(i.icon, 1000) &&
    optStr(i.category, 100) &&
    optStr(i.notes, 1000) &&
    optDemonStats(i.demon_stats))) {
    return false;
  }
  // #476: demon_stats only on a Demon row (PROGRAMS_SCHEMA allOf parity).
  if (i.demon_stats !== undefined && i.type !== 'demon') return false;
  if (i.stats !== undefined) {
    if (!isRec(i.stats)) return false;
    const s = i.stats;
    // #261: the iceStats.ts ranges (PER/SPD/ATK/DEF 0-20, REZ 0-100), so hand-edited and overlay rows are bounded too
    // Integers only, matching PROGRAMS_SCHEMA; Black ICE REZ >= 1 (schema parity).
    const stat = (v: unknown) => Number.isInteger(v) && iceStatInRange(v);
    const optStat = (v: unknown) => v === undefined || stat(v);
    const rezMin = i.type === 'black_ice' ? 1 : 0;
    const rezOk = Number.isInteger(s.rez) && (s.rez as number) >= rezMin && (s.rez as number) <= 100;
    if (!(stat(s.atk) && stat(s.def) && rezOk && optStat(s.per) && optStat(s.spd))) return false;
  }
  if (COMBAT_PROGRAM_TYPES.includes(i.type as string)) {
    if (!nonNeg(i.slot_cost) || i.stats === undefined) return false;
  }
  return true;
}

function isVehicle(i: unknown): i is CatalogItemMap['vehicles'] {
  return isRec(i) && base(i) &&
    validCost(i.cost) &&
    oneOf(i.availability, AVAILABILITIES) &&
    optStr(i.category, 100) &&
    optNonNeg(i.seats) &&
    optStr(i.description, 2000) &&
    optStr(i.notes, 1000) &&
    // #476 (Core PDF p.191-192): printed table numbers, invented caps (VEHICLE_LIMITS); per_room exactly true.
    optIntIn(i.sdp, VEHICLE_LIMITS.sdp.min, VEHICLE_LIMITS.sdp.max) &&
    optIntIn(i.combat_move, VEHICLE_LIMITS.combat_move.min, VEHICLE_LIMITS.combat_move.max) &&
    optIntIn(i.narrative_mph, VEHICLE_LIMITS.narrative_mph.min, VEHICLE_LIMITS.narrative_mph.max) &&
    optIntIn(i.narrative_kph, VEHICLE_LIMITS.narrative_kph.min, VEHICLE_LIMITS.narrative_kph.max) &&
    (i.per_room === undefined || i.per_room === true) &&
    optIntIn(i.min_rooms, VEHICLE_LIMITS.rooms.min, VEHICLE_LIMITS.rooms.max);
}

function intIn(v: unknown, min: number, max: number): boolean {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

function isSkill(i: unknown): i is CatalogItemMap['skills'] {
  return isRec(i) && base(i) &&
    // Skill names become lookup keys (cost multiplier map, dedup): never prototype-named (F1)
    keyStr(i.name, 200) &&
    // Full 10-stat enum (T1-A5), not derived from base skills.json
    oneOf(i.stat, SKILL_STATS) &&
    oneOf(i.category, SKILL_CATEGORIES) &&
    typeof i.description === 'string' && i.description.length <= 2000 &&
    (i.cost_multiplier === undefined || i.cost_multiplier === 1 || i.cost_multiplier === 2);
}

// Core Rulebook Critical Injury tables: 2d6 (rolls 2-12), Quick Fix / Treatment text columns.
function isCriticalInjury(i: unknown): i is CatalogItemMap['critical-injuries'] {
  return isRec(i) && base(i) &&
    (i.location === 'body' || i.location === 'head') &&
    intIn(i.roll, 2, 12) &&
    str(i.effect, 2000) &&
    str(i.quick_fix, 500) &&
    str(i.treatment, 500) &&
    intIn(i.death_save_penalty, 0, 10);
}

function isAmmunition(i: unknown): i is CatalogItemMap['ammunition'] {
  return isRec(i) && base(i) &&
    validCost(i.cost) &&
    oneOf(i.cost_unit, AMMO_COST_UNITS) &&
    oneOf(i.availability, AVAILABILITIES) &&
    Array.isArray(i.compatible_ammo_types) && i.compatible_ammo_types.length <= 6 &&
    i.compatible_ammo_types.every(t => oneOf(t, AMMO_TYPES)) &&
    typeof i.effect === 'string' && i.effect.length <= 2000 &&
    optStr(i.requirements, 1000) &&
    optStr(i.restrictions, 1000) &&
    optStr(i.description, 2000);
}

/** #604: one column of the Clip Chart (Core PDF p.345); invented bounds, shared with the Ajv schema. */
export const CLIP_SIZE_LIMITS = { entries: 40, name: 100, size: 200 } as const;
const isClipSize = (v: unknown): boolean => isRec(v) && Object.keys(v).every((k) => k === 'weapon' || k === 'size') && str(v.weapon, CLIP_SIZE_LIMITS.name)
  && Number.isInteger(v.size) && (v.size as number) >= 1 && (v.size as number) <= CLIP_SIZE_LIMITS.size;

function isWeaponAttachment(i: unknown): i is CatalogItemMap['weapon-attachments'] {
  return isRec(i) && base(i) &&
    validCost(i.cost) &&
    oneOf(i.availability, AVAILABILITIES) &&
    nonNeg(i.slot_cost) &&
    Array.isArray(i.eligible_weapons) && i.eligible_weapons.length <= 50 &&
    i.eligible_weapons.every(s => typeof s === 'string' && s.length <= 200) &&
    typeof i.prevents_concealment === 'boolean' &&
    typeof i.effect === 'string' && i.effect.length <= 2000 &&
    optStr(i.special_requirements, 1000) &&
    optStr(i.restrictions, 1000) &&
    optStrArray(i.does_not_stack_with, 50, 200) &&
    (i.clip_sizes === undefined || (Array.isArray(i.clip_sizes) && i.clip_sizes.length >= 1 && i.clip_sizes.length <= CLIP_SIZE_LIMITS.entries && i.clip_sizes.every(isClipSize))) &&
    optStr(i.description, 2000);
}

const LIFEPATH_KEYS: ReadonlySet<string> = new Set(['table', 'table_label', 'role', 'die', 'roll_min', 'roll_max', 'result', 'detail', 'source']);

// #260 lifepath rows (no name): d6/d10 tables, 1 <= roll_min <= roll_max <= die. Own keys are an allowlist, so a
// JSON-parsed own `__proto__` key is rejected; `table` becomes a Map key in the roller, never a plain-object key.
function isLifepathEntry(i: unknown): i is CatalogItemMap['lifepath'] {
  if (!isRec(i)) return false;
  if (!Object.keys(i).every(k => LIFEPATH_KEYS.has(k))) return false;
  return typeof i.table === 'string' && LIFEPATH_SLUG_RE.test(i.table) && !KEY_DENY.has(i.table) &&
    str(i.table_label, 120) &&
    str(i.result, 500) &&
    optStr(i.detail, 500) &&
    // `source` is set by GameDataService at load (the expansion file name), never by the book: no length cap, so a
    // long source_name can never drop a book's lifepath rows
    (i.source === undefined || typeof i.source === 'string') &&
    (i.die === 6 || i.die === 10) &&
    intIn(i.roll_min, 1, i.die) &&
    intIn(i.roll_max, i.roll_min as number, i.die) &&
    optOneOf(i.role, CYBERPUNK_ROLES);
}

const SITUATIONAL_KEYS: ReadonlySet<string> = new Set(['name', 'value', 'description', 'source']);

// #468 situational roll modifiers (Core Rulebook PDF p.131): own keys are an allowlist (a JSON-parsed own `__proto__`
// key is rejected); the name is a lookup key and becomes a roll label, so it must stay non-blank after the label
// cleaning (stripInvisible, trim; S3). Same bounds as SITUATIONAL_MODIFIER_SCHEMA in GameDataExtractor.ts.
function isSituationalModifier(i: unknown): i is CatalogItemMap['situational-modifiers'] {
  if (!isRec(i)) return false;
  if (!Object.keys(i).every(k => SITUATIONAL_KEYS.has(k))) return false;
  return keyStr(i.name, 200) && stripInvisible(i.name as string).trim() !== '' &&
    intIn(i.value, -10, 10) &&
    optStr(i.description, 2000) &&
    // `source` is set by GameDataService at load (as for lifepath): no length cap
    (i.source === undefined || typeof i.source === 'string');
}

const ROLE_TEMPLATE_KEYS: ReadonlyMap<unknown, ReadonlySet<string>> = new Map([
  ['stats', new Set(['name', 'role', 'kind', 'source', 'rows'])],
  ['skills', new Set(['name', 'role', 'kind', 'source', 'skills'])],
  ['kit-weapons', new Set(['name', 'role', 'kind', 'source', 'text'])],
  ['kit-outfit', new Set(['name', 'role', 'kind', 'source', 'text'])],
  ['kit-cyberware', new Set(['name', 'role', 'kind', 'source', 'text', 'humanity_loss'])],
]);
/** #486: caps of a printed kit cell and of its Humanity Loss (invented; the book's cells stay well inside them). */
export const ROLE_TEMPLATE_KIT = { textMax: 1500, lossMax: 100 } as const;
/** #484 bounds of one STAT in a role template (invented; the book's tables stay inside them). */
export const ROLE_TEMPLATE_STAT = { min: 1, max: 10 } as const;
/** #485: the levels a new character's listed skill may have (Core Rulebook PDF p.89), and a cap on its name. */
export const ROLE_TEMPLATE_SKILL = { min: 2, max: 6, nameMax: 100 } as const;

const isStatRow = (r: unknown): boolean => isRec(r) && Object.keys(r).length === CHARACTER_STATS.length &&
  CHARACTER_STATS.every(st => Object.hasOwn(r, st) && intIn(r[st], ROLE_TEMPLATE_STAT.min, ROLE_TEMPLATE_STAT.max));

const isTemplateSkill = (s: unknown): boolean => isRec(s) && Object.keys(s).length === 2 &&
  keyStr(s.name, ROLE_TEMPLATE_SKILL.nameMax) && intIn(s.level, ROLE_TEMPLATE_SKILL.min, ROLE_TEMPLATE_SKILL.max);

function isRoleTemplateBody(i: Record<string, unknown>): boolean {
  if (i.kind === 'stats') return Array.isArray(i.rows) && i.rows.length === ROLE_STAT_ROLLS && i.rows.every(isStatRow);
  if (i.kind === 'skills') {
    return Array.isArray(i.skills) && i.skills.length === ROLE_SKILL_COUNT && i.skills.every(isTemplateSkill) &&
      new Set(i.skills.map((s: { name: string }) => normSkillName(s.name))).size === ROLE_SKILL_COUNT;
  }
  return keyStr(i.text, ROLE_TEMPLATE_KIT.textMax) &&
    (i.kind !== 'kit-cyberware' || intIn(i.humanity_loss, 0, ROLE_TEMPLATE_KIT.lossMax));
}

// #484 role templates: own keys are an allowlist at both levels. A STAT table has all ten rolls with all ten STATs, a
// skill list (#485) has all its skills, none twice.
function isRoleTemplate(i: unknown): i is CatalogItemMap['role-templates'] {
  if (!isRec(i)) return false;
  const keys = ROLE_TEMPLATE_KEYS.get(i.kind);
  if (!keys || !Object.keys(i).every(k => keys.has(k))) return false;
  return keyStr(i.name, 200) &&
    (CYBERPUNK_ROLES as readonly unknown[]).includes(i.role) &&
    isRoleTemplateBody(i) &&
    // `source` is set by GameDataService at load (as for lifepath): no length cap
    (i.source === undefined || typeof i.source === 'string');
}

const NET_ARCHITECTURE_KEYS: ReadonlyMap<unknown, ReadonlySet<string>> = new Map([
  ['difficulty', new Set(['name', 'kind', 'source', 'rating', 'dv', 'rank', 'risky_rank'])],
  ['lobby', new Set(['name', 'kind', 'source', 'roll', 'text'])],
  ['body', new Set(['name', 'kind', 'source', 'rating', 'roll', 'text'])],
  ...DEFENSE_KINDS.map((kind) => [kind, new Set(['name', 'kind', 'source', 'description', 'trigger', 'data'])] as const),
  ['price-floors', new Set(['name', 'kind', 'source', 'min_floors', 'max_floors', 'portable', 'cost', 'max_control_nodes'])],
  ['price-feature', new Set(['name', 'kind', 'source', 'dv', 'cost'])],
  ['price-defense', new Set(['name', 'kind', 'source', 'dv', 'cost'])],
]);
/** #573: caps of a NET Architecture row (invented; the book's values stay well inside them). */
export const NET_ARCHITECTURE_LIMITS = { dvMin: 1, dvMax: 30, rankMax: 10, textMax: 100, descriptionMax: 2000, cellMax: 500, floorsMax: 30, costMax: 1_000_000 } as const;

// #573: own keys are an allowlist per kind, as for role templates.
function isNetArchitectureRow(i: unknown): i is CatalogItemMap['net-architecture'] {
  if (!isRec(i)) return false;
  const keys = NET_ARCHITECTURE_KEYS.get(i.kind);
  const L = NET_ARCHITECTURE_LIMITS;
  if (!keys || !Object.keys(i).every(k => keys.has(k))) return false;
  if (!keyStr(i.name, 200) || (i.source !== undefined && typeof i.source !== 'string')) return false;
  if ((DEFENSE_KINDS as readonly unknown[]).includes(i.kind)) {
    return keyStr(i.description, L.descriptionMax) && keyStr(i.data, L.cellMax) && (i.trigger === undefined || keyStr(i.trigger, L.cellMax));
  }
  if (i.kind === 'price-floors') {
    return intIn(i.min_floors, 1, L.floorsMax) && intIn(i.max_floors, i.min_floors as number, L.floorsMax) && typeof i.portable === 'boolean' &&
      intIn(i.cost, 1, L.costMax) && (i.max_control_nodes === undefined || intIn(i.max_control_nodes, 0, L.floorsMax));
  }
  if (i.kind === 'price-feature' || i.kind === 'price-defense') return intIn(i.dv, L.dvMin, L.dvMax) && intIn(i.cost, 1, L.costMax);
  if (i.kind !== 'lobby' && !isNetRating(i.rating)) return false;
  if (i.kind === 'difficulty') {
    return intIn(i.dv, L.dvMin, L.dvMax) && intIn(i.rank, 1, L.rankMax) &&
      (i.risky_rank === undefined || intIn(i.risky_rank, 1, L.rankMax));
  }
  return keyStr(i.text, L.textMax) &&
    (i.kind === 'lobby' ? intIn(i.roll, 1, NET_LOBBY_ROLLS) : intIn(i.roll, NET_BODY_ROLL.min, NET_BODY_ROLL.max));
}

/** #495: caps of an Item Repair row (invented; the book's values stay well inside them). */
export const ITEM_REPAIR_LIMITS = { dvMax: 40, hoursMax: 10_000, perEbMax: 1_000_000 } as const;
const ITEM_REPAIR_KEYS: ReadonlySet<string> = new Set(['name', 'category', 'dv', 'hours', 'per_eb', 'source']);
const VEHICLE_REPAIR_KEYS: ReadonlySet<string> = new Set(['name', 'damage', 'dv', 'hours', 'source']); // #588

function isItemRepairRow(i: unknown): i is CatalogItemMap['item-repair'] {
  if (!isRec(i)) return false;
  const ofVehicle = Object.hasOwn(i, 'damage');
  if (!Object.keys(i).every(k => (ofVehicle ? VEHICLE_REPAIR_KEYS : ITEM_REPAIR_KEYS).has(k))) return false;
  const L = ITEM_REPAIR_LIMITS;
  return keyStr(i.name, 200) && (i.source === undefined || typeof i.source === 'string') &&
    (ofVehicle ? (VEHICLE_DAMAGE as readonly unknown[]).includes(i.damage) : (PRICE_CATEGORIES as readonly unknown[]).includes(i.category)) && intIn(i.dv, 1, L.dvMax) && intIn(i.hours, 1, L.hoursMax) &&
    (i.per_eb === undefined || intIn(i.per_eb, 1, L.perEbMax));
}

/** #556: caps of a medical procedure row (invented; the book's values stay well inside them). */
export const MEDICAL_LIMITS = { dvMax: 40, costMax: 1_000_000, textMax: 2000, team: { count: 5, combat_number: 30, sp: 50, hp: 200, move: 20, body: 20 }, listMax: 10, wordMax: 60, sidesMax: 20 } as const;
const D6_RE = /^(?:[1-9]|1\d|20)d6$/;
const MEDICAL_KEYS: ReadonlyMap<unknown, ReadonlySet<string>> = new Map([
  ['therapy', new Set(['therapy', 'cost', 'dv', 'materials', 'dice'])],
  ['install', new Set(['venue', 'cost', 'dv'])],
  ['bodysculpt', new Set(['sculpt', 'venue', 'cost', 'dv', 'materials', 'humanity_loss'])],
  ['trauma', new Set(['description', 'humanity_loss'])],
  ['team', new Set([...Object.keys(MEDICAL_LIMITS.team), 'medtech', 'carries', 'skills'])],
  ['team-call', new Set(['sides'])],
]);

function isMedicalServiceRow(i: unknown): i is CatalogItemMap['medical-services'] {
  if (!isRec(i)) return false;
  const own = MEDICAL_KEYS.get(i.kind);
  if (!own || !Object.keys(i).every((k) => own.has(k) || k === 'name' || k === 'kind' || k === 'source')) return false;
  if (!keyStr(i.name, 200) || (i.source !== undefined && typeof i.source !== 'string')) return false;
  const L = MEDICAL_LIMITS;
  const d6 = (v: unknown): boolean => typeof v === 'string' && D6_RE.test(v);
  const oneOf = (list: readonly string[], v: unknown): boolean => (list as readonly unknown[]).includes(v);
  if (i.kind === 'trauma') return keyStr(i.description, L.textMax) && d6(i.humanity_loss);
  if (i.kind === 'team-call') return intIn(i.sides, 2, L.sidesMax);
  if (i.kind === 'team') {
    const words = (v: unknown): boolean => Array.isArray(v) && v.length <= L.listMax && v.every((w) => keyStr(w, L.wordMax));
    return Object.entries(L.team).every(([k, max]) => intIn(i[k], k === 'sp' ? 0 : 1, max)) && (i.medtech === undefined || i.medtech === true) && words(i.carries) && words(i.skills);
  }
  if (!intIn(i.cost, 1, L.costMax) || !intIn(i.dv, 1, L.dvMax)) return false;
  if (i.kind === 'install') return oneOf(INSTALL_VENUES, i.venue);
  if (!intIn(i.materials, 1, L.costMax)) return false;
  if (i.kind === 'therapy') return oneOf(THERAPY_KINDS, i.therapy) && (i.therapy === 'addiction' ? i.dice === undefined : d6(i.dice));
  return oneOf(SCULPT_TYPES, i.sculpt) && oneOf(INSTALL_VENUES, i.venue) && (i.humanity_loss === undefined || d6(i.humanity_loss));
}

/** #519: caps of a range table row (invented; the book's values stay well inside them). */
export const RANGE_LIMITS = { weaponMax: 60, bandsMax: 24, distanceMax: 10_000, dvMax: 50 } as const;
const RANGE_KEYS: ReadonlySet<string> = new Set(['name', 'mode', 'weapon', 'bands', 'source']);

/** The bands start at 0 and join up; `dv: null` is a range the weapon cannot reach. */
function isRangeTableRow(i: unknown): i is CatalogItemMap['range-table'] {
  if (!isRec(i) || !Object.keys(i).every((k) => RANGE_KEYS.has(k))) return false;
  const L = RANGE_LIMITS;
  if (!keyStr(i.name, 200) || !keyStr(i.weapon, L.weaponMax) || (i.source !== undefined && typeof i.source !== 'string')) return false;
  if (!(RANGE_MODES as readonly unknown[]).includes(i.mode) || !Array.isArray(i.bands) || i.bands.length < 1 || i.bands.length > L.bandsMax) return false;
  let next = 0;
  for (const band of i.bands as unknown[]) {
    if (!isRec(band) || Object.keys(band).length !== 3 || band.from !== next || !intIn(band.to, next, L.distanceMax)) return false;
    if (band.dv !== null && !intIn(band.dv, 1, L.dvMax)) return false;
    next = (band.to as number) + 1;
  }
  return true;
}

/** #616: caps of an economy row (invented; the book's values stay well inside them). */
export const ECONOMY_LIMITS = { costMax: 100_000_000, textMax: 2000, homesMax: 3, percentMax: 90, entriesMax: 100, entryMax: 200, vehiclesMax: 12, nameMax: 100, /** An owned upgrade keeps its text within the item-data cap. */ upgradeTextMax: 1100 } as const;
const ECONOMY_KEYS: { readonly [K in EconomyKind]: ReadonlySet<string> } = {
  lifestyle: new Set(['name', 'kind', 'source', 'description', 'cost']),
  housing: new Set(['name', 'kind', 'source', 'rent', 'price', 'corporate']),
  start: new Set(['name', 'kind', 'source', 'who', 'housing', 'lifestyle']),
  'corporate-home': new Set(['name', 'kind', 'source', 'rank', 'homes']),
  operator: new Set(['name', 'kind', 'source', 'from', 'to', 'reach', 'night_market', 'haggle_percent']),
  'market-type': new Set(['name', 'kind', 'source', 'roll', 'description']),
  'market-stock': new Set(['name', 'kind', 'source', 'goods', 'entries']),
  'job-pay': new Set(['name', 'kind', 'source', 'danger', 'description', 'pay']),
  hustle: new Set(['name', 'kind', 'source', 'role', 'bands', 'results']),
  service: new Set(['name', 'kind', 'source', 'cost', 'per', 'treatment_dv', 'bed']),
  'weapon-quality': new Set(['name', 'kind', 'source', 'cost', 'poor', 'excellent']),
  motorpool: new Set(['name', 'kind', 'source', 'from', 'to', 'vehicles']),
  'vehicle-upgrade': new Set(['name', 'kind', 'source', 'rank', 'fits', 'except', 'requires', 'repeat', 'cost', 'availability', 'description']),
};

/** #620: every d100 result has its one entry. */
function isStock(entries: unknown): boolean {
  if (!Array.isArray(entries) || entries.length > ECONOMY_LIMITS.entriesMax) return false;
  let next = 1;
  for (const e of entries) {
    if (!isRec(e) || Object.keys(e).length !== 3 || e.from !== next || !intIn(e.to, next, 100) || !keyStr(e.text, ECONOMY_LIMITS.entryMax)) return false;
    next = (e.to as number) + 1;
  }
  return next === 101;
}

/** #622: every rank from 1 to 10 has its one band, and every d6 result a pay for each band. */
function isHustle(bands: unknown, results: unknown): boolean {
  if (!Array.isArray(bands) || !Array.isArray(results) || results.length !== 6) return false;
  let next = 1;
  for (const b of bands) {
    if (!isRec(b) || Object.keys(b).length !== 2 || b.from !== next || !intIn(b.to, next, 10)) return false;
    next = (b.to as number) + 1;
  }
  return next === 11 && results.every((r) => isRec(r) && Object.keys(r).length === 2 && keyStr(r.text, ECONOMY_LIMITS.entryMax)
    && Array.isArray(r.pay) && r.pay.length === bands.length && r.pay.every((p) => intIn(p, 0, ECONOMY_LIMITS.costMax)));
}

/** #592: a non-empty list of names, or of classes of vehicles. */
const isNames = (v: unknown): boolean => Array.isArray(v) && v.length >= 1 && v.length <= ECONOMY_LIMITS.vehiclesMax && v.every((n) => keyStr(n, ECONOMY_LIMITS.nameMax));
const isClasses = (v: unknown): boolean => isNames(v) && (v as string[]).every((c) => (UPGRADE_CLASSES as readonly string[]).includes(c));
const keysIn = (v: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(v).every((k) => keys.includes(k));
const isRequirement = (v: unknown): boolean => isRec(v) && keysIn(v, ['upgrade', 'on']) && keyStr(v.upgrade, ECONOMY_LIMITS.nameMax) && (v.on === undefined || isNames(v.on));
const isRepeat = (v: unknown): boolean => isRec(v) && keysIn(v, ['max', 'except', 'only']) && Object.keys(v).length <= 1
  && (v.max === undefined || intIn(v.max, 2, 10)) && (v.except === undefined || isClasses(v.except))
  && (v.only === undefined || (Array.isArray(v.only) && v.only.length >= 1 && v.only.length <= ECONOMY_LIMITS.vehiclesMax
    && v.only.every((o) => isRec(o) && keysIn(o, ['class', 'with']) && isClasses([o.class]) && (o.with === undefined || keyStr(o.with, ECONOMY_LIMITS.nameMax)))));

/** One kind's fields only. A home a Corporation gives has no rent. */
function isEconomyRow(i: unknown): i is CatalogItemMap['economy'] {
  if (!isRec(i) || !keyStr(i.name, 200) || (i.source !== undefined && typeof i.source !== 'string')) return false;
  const kind = ECONOMY_KINDS.find((k) => k === i.kind);
  if (kind === undefined || !Object.keys(i).every((k) => ECONOMY_KEYS[kind].has(k))) return false;
  const eb = (v: unknown): boolean => intIn(v, 1, ECONOMY_LIMITS.costMax);
  if (kind === 'lifestyle') return eb(i.cost) && keyStr(i.description, ECONOMY_LIMITS.textMax);
  if (kind === 'start') return (i.who === 'exec' || i.who === 'everyone') && keyStr(i.housing, 200) && keyStr(i.lifestyle, 200);
  if (kind === 'market-type') return intIn(i.roll, 1, 6) && keyStr(i.description, ECONOMY_LIMITS.textMax);
  if (kind === 'market-stock') return keyStr(i.goods, 200) && isStock(i.entries);
  if (kind === 'job-pay') return DANGER_TIERS.some((t) => t === i.danger) && eb(i.pay) && keyStr(i.description, ECONOMY_LIMITS.textMax);
  if (kind === 'service') {
    return eb(i.cost) && (i.per === undefined || SERVICE_UNITS.some((u) => u === i.per)) && (i.treatment_dv === undefined || intIn(i.treatment_dv, 1, 30))
      && (i.bed === undefined || (i.bed === true && i.treatment_dv === undefined));
  }
  if (kind === 'weapon-quality') return eb(i.cost) && eb(i.poor) && eb(i.excellent) && (i.poor as number) < (i.cost as number) && (i.cost as number) < (i.excellent as number);
  if (kind === 'motorpool') return intIn(i.from, 1, 10) && intIn(i.to, i.from as number, 10) && isNames(i.vehicles);
  if (kind === 'vehicle-upgrade') {
    return intIn(i.rank, 1, 10) && isClasses(i.fits) && (i.except === undefined || isClasses(i.except)) && (i.requires === undefined || isRequirement(i.requires))
      && (i.repeat === undefined || isRepeat(i.repeat)) && eb(i.cost) && PRICE_CATEGORIES.some((c) => c === i.availability) && keyStr(i.description, ECONOMY_LIMITS.upgradeTextMax);
  }
  if (kind === 'hustle') return CYBERPUNK_ROLES.some((r) => r === i.role) && isHustle(i.bands, i.results);
  if (kind === 'corporate-home') {
    return intIn(i.rank, 1, 10) && Array.isArray(i.homes) && i.homes.length >= 1 && i.homes.length <= ECONOMY_LIMITS.homesMax && i.homes.every((h) => keyStr(h, 200));
  }
  if (kind === 'operator') {
    return intIn(i.from, 1, 10) && intIn(i.to, i.from as number, 10) && (i.reach !== undefined || i.night_market !== undefined)
      && (i.reach === undefined || PRICE_CATEGORIES.some((c) => c === i.reach)) && (i.night_market === undefined || i.night_market === true)
      && (i.haggle_percent === undefined || intIn(i.haggle_percent, 1, ECONOMY_LIMITS.percentMax));
  }
  if (i.corporate !== undefined && (i.corporate !== true || i.rent !== null)) return false;
  return (i.rent === null || eb(i.rent)) && (i.price === undefined || i.price === null || eb(i.price));
}

/** #527: caps of a Special Move row (invented; the book's values stay well inside them). */
export const SPECIAL_MOVE_LIMITS = { dvMax: 50, statMax: 20, ablateMax: 20, distanceMax: 100, injuryMax: 100 } as const;
const MOVE_BASE_KEYS = ['name', 'move', 'form', 'source'];

/** Exactly what the rule for this move needs, no more and no less. */
function isSpecialMoveRow(i: unknown): i is CatalogItemMap['special-moves'] {
  if (!isRec(i) || !keyStr(i.name, 200) || (i.source !== undefined && typeof i.source !== 'string')) return false;
  const id = SPECIAL_MOVE_IDS.find((m) => m === i.move);
  if (id === undefined || i.form !== SPECIAL_MOVES[id].form) return false;
  const { needs } = SPECIAL_MOVES[id];
  if (!Object.keys(i).every((k) => MOVE_BASE_KEYS.includes(k) || (needs as readonly string[]).includes(k))) return false;
  const L = SPECIAL_MOVE_LIMITS;
  return needs.every((need) => {
    const v = i[need];
    if (need === 'dv') return intIn(v, 1, L.dvMax);
    if (need === 'ablate') return intIn(v, 1, L.ablateMax);
    if (need === 'moved' || need === 'reach') return intIn(v, 1, L.distanceMax);
    if (need === 'injury' || need === 'head_injury') return keyStr(v, L.injuryMax);
    return isRec(v) && Object.keys(v).length === 2 && (v.stat === 'WILL' || v.stat === 'MOVE') && intIn(v.min, 1, L.statMax);
  });
}

/** #537: caps of a hazard row (invented; the book's values stay well inside them). */
export const HAZARD_LIMITS = { damageMax: 20, dvMax: 50, distanceMax: 1000, textMax: 200 } as const;
/** At most 20 dice of at most 12 sides. */
export const HAZARD_DICE_RE = /^(?:1\d|20|[1-9])d(?:1[0-2]|[2-9])$/;
const HAZARD_FIELDS: Readonly<Record<HazardKind, readonly string[]>> = {
  fire: ['intensity', 'damage'], vacuum: ['dice'], electrocution: ['dice'], exposure: ['dice'], radiation: ['zone', 'as'],
  fall: ['edge_dv', 'from', 'per', 'dice', 'landing_dv', 'cyberleg_limit'], poison: ['intensity', 'dv', 'dice'], drug: ['intensity', 'dv', 'effect'],
  ram: ['dice', 'dodge_dv', 'injury'],
};

/** Exactly the fields of its kind. */
function isHazardRow(i: unknown): i is CatalogItemMap['hazards'] {
  if (!isRec(i) || !keyStr(i.name, 200) || (i.source !== undefined && typeof i.source !== 'string')) return false;
  const kind = HAZARD_KINDS.find((k) => k === i.kind);
  if (kind === undefined || !Object.keys(i).every((k) => k === 'name' || k === 'kind' || k === 'source' || HAZARD_FIELDS[kind].includes(k))) return false;
  const intensity = (v: unknown): boolean => HAZARD_INTENSITIES.some((x) => x === v);
  return HAZARD_FIELDS[kind].every((field) => {
    const v = i[field];
    if (field === 'intensity' || field === 'as') return intensity(v);
    if (field === 'zone') return RADIATION_ZONES.some((z) => z === v);
    if (field === 'dice') return typeof v === 'string' && HAZARD_DICE_RE.test(v);
    if (field === 'effect' || field === 'injury') return keyStr(v, HAZARD_LIMITS.textMax);
    return intIn(v, 1, field === 'damage' ? HAZARD_LIMITS.damageMax : field.endsWith('dv') ? HAZARD_LIMITS.dvMax : HAZARD_LIMITS.distanceMax);
  });
}

/** #634: caps of a stat block (invented). HP, SP and shield are what a combatant can hold, so every block fits into a fight. */
export const NPC_BLOCK_LIMITS = {
  name: 100, gear: 600, armorName: 100, weaponName: 100, weapons: 8, skillBases: 40, skillName: 60, programs: 20, programName: 60,
  stat: 20, base: 40, hp: 200, sp: 50, shield: 100, penalty: -10, rank: 10,
} as const;
export const NPC_BLOCK_DICE_RE = /^\d{1,2}d\d{1,2}$/;
const NPC_BLOCK_KEYS: readonly string[] = ['name', 'tier', 'stats', 'armor_penalty', 'skill_bases', 'hp', 'armor', 'weapons', 'shield_hp', 'gear', 'programs', 'role', 'role_ability_rank', 'source'];
const onlyKeys = (v: Record<string, unknown>, keys: readonly string[]): boolean => { const own = Object.keys(v); return own.length === keys.length && own.every((k) => keys.includes(k)); };

function isNpcStatBlock(i: unknown): i is CatalogItemMap['npc-stat-blocks'] {
  if (!isRec(i) || !Object.keys(i).every((k) => NPC_BLOCK_KEYS.includes(k)) || (i.source !== undefined && typeof i.source !== 'string')) return false;
  const L = NPC_BLOCK_LIMITS;
  const { stats, armor, skill_bases: bases, weapons, programs } = i;
  const list = (v: unknown, max: number): v is unknown[] => Array.isArray(v) && v.length > 0 && v.length <= max;
  return keyStr(i.name, L.name) && (i.tier === undefined || NPC_TIERS.some((t) => t === i.tier))
    && isRec(stats) && onlyKeys(stats, NPC_BLOCK_STATS) && NPC_BLOCK_STATS.every((s) => intIn(stats[s], 0, L.stat))
    && (i.armor_penalty === undefined || intIn(i.armor_penalty, L.penalty, -1))
    && list(bases, L.skillBases) && bases.every((b) => isRec(b) && onlyKeys(b, ['name', 'base']) && keyStr(b.name, L.skillName) && intIn(b.base, 0, L.base))
    && intIn(i.hp, 1, L.hp)
    && isRec(armor) && onlyKeys(armor, ['name', 'head', 'body']) && keyStr(armor.name, L.armorName) && intIn(armor.head, 0, L.sp) && intIn(armor.body, 0, L.sp)
    && list(weapons, L.weapons) && weapons.every((w) => isRec(w) && onlyKeys(w, ['name', 'damage']) && keyStr(w.name, L.weaponName) && typeof w.damage === 'string' && NPC_BLOCK_DICE_RE.test(w.damage))
    && (i.shield_hp === undefined || intIn(i.shield_hp, 1, L.shield)) && (i.gear === undefined || keyStr(i.gear, L.gear))
    && (programs === undefined || (list(programs, L.programs) && programs.every((p) => keyStr(p, L.programName))))
    && (i.role === undefined || CYBERPUNK_ROLES.some((r) => r === i.role))
    && (i.role_ability_rank === undefined || (i.role !== undefined && intIn(i.role_ability_rank, 1, L.rank)));
}

/** #637: caps of an encounter row (invented). A size is one a fight can hold. */
export const ENCOUNTER_LIMITS = { title: 100, text: 4000, groups: 12, changes: 20, item: 200, outcomes: 10, outcomeText: 2000, count: 30, plus: 10, base: 40, die: 10 } as const;
/** The fields of each change besides `kind`; which block to use is the group's own `block`. */
export const ENCOUNTER_CHANGES = { replace: ['item', 'with'], remove: ['item'], add: ['item'], skill: ['skill', 'base'], swap_skill: ['skill', 'with'], note: ['text'] } as const;
const ownKeys = (v: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(v).every((k) => keys.includes(k));

export function isEncounterSize(v: unknown): boolean {
  const L = ENCOUNTER_LIMITS;
  if (!isRec(v)) return false;
  if (v.count !== undefined) return ownKeys(v, ['count']) && intIn(v.count, 1, L.count);
  return ownKeys(v, ['per_player', 'plus', 'at_least']) && (v.per_player === 1 || v.per_player === 0.5)
    && (v.plus === undefined || (intIn(v.plus, -L.plus, L.plus) && v.plus !== 0)) && (v.at_least === undefined || intIn(v.at_least, 1, L.count));
}

export function isEncounterChange(v: unknown): boolean {
  if (!isRec(v) || typeof v.kind !== 'string' || !Object.hasOwn(ENCOUNTER_CHANGES, v.kind)) return false;
  const fields: readonly string[] = ENCOUNTER_CHANGES[v.kind as keyof typeof ENCOUNTER_CHANGES];
  return onlyKeys(v, ['kind', ...fields]) && fields.every((f) => (f === 'base' ? intIn(v.base, 0, ENCOUNTER_LIMITS.base) : keyStr(v[f], ENCOUNTER_LIMITS.item)));
}

function isEncounterRow(i: unknown): i is CatalogItemMap['encounters'] {
  const L = ENCOUNTER_LIMITS;
  if (!isRec(i) || !ownKeys(i, ['name', 'table', 'from', 'to', 'title', 'text', 'sides', 'groups', 'follow_up', 'source']) || (i.source !== undefined && typeof i.source !== 'string')) return false;
  if (!keyStr(i.name, 200) || !ENCOUNTER_TABLES.some((t) => t === i.table) || !intIn(i.from, 1, 100) || !intIn(i.to, i.from as number, 100) || !keyStr(i.title, L.title) || !keyStr(i.text, L.text)) return false;
  const starts = new Set<unknown>();
  if (i.follow_up !== undefined) {
    const f = i.follow_up;
    if (!isRec(f) || !ownKeys(f, ['each_side', 'outcomes']) || (f.each_side !== undefined && f.each_side !== true) || !Array.isArray(f.outcomes) || f.outcomes.length === 0 || f.outcomes.length > L.outcomes) return false;
    let last = 0;
    for (const o of f.outcomes) {
      if (!isRec(o) || !onlyKeys(o, ['from', 'to', 'text']) || !intIn(o.from, last + 1, L.die) || !intIn(o.to, o.from as number, L.die) || !keyStr(o.text, L.outcomeText)) return false;
      starts.add(o.from);
      last = o.to as number;
    }
    if (f.each_side === true && i.sides !== undefined) return false;
  }
  if (i.sides !== undefined && i.sides !== 2) return false;
  return i.groups === undefined || (Array.isArray(i.groups) && i.groups.length > 0 && i.groups.length <= L.groups && i.groups.every((g) => {
    if (!isRec(g) || (g.on !== undefined && !starts.has(g.on)) || (g.name !== undefined && !keyStr(g.name, L.title))) return false;
    if (g.reroll !== undefined) return g.reroll === true && ownKeys(g, ['reroll', 'name', 'on']);
    return ownKeys(g, ['block', 'name', 'changes', 'size', 'on']) && keyStr(g.block, L.title) && (g.size === undefined || isEncounterSize(g.size))
      && (g.changes === undefined || (Array.isArray(g.changes) && g.changes.length > 0 && g.changes.length <= L.changes && g.changes.every(isEncounterChange)));
  }));
}

/** #502: caps of the Role Ability rows (invented; HP, SP, MOVE and BODY are what a combatant can have). */
export const ROLE_ABILITY_LIMITS = {
  name: 100, line: 600, text: 2000, list: 40, entry: 100, rolls: 6, stat: 10, level: 10, rank: 10, count: 10,
  combatNumber: 30, sp: 50, hp: 200, body: 20, percent: 100, per: 100, months: 12, dv: 99, people: 100,
} as const;

function isOperatorDeal(d: unknown): boolean {
  const L = ROLE_ABILITY_LIMITS;
  if (!isRec(d)) return false;
  if (d.type === 'percent') return onlyKeys(d, ['type', 'percent']) && intIn(d.percent, 1, L.percent);
  if (d.type === 'extra_item') return onlyKeys(d, ['type', 'per']) && intIn(d.per, 1, L.per);
  if (d.type === 'job_pay') return ownKeys(d, ['type', 'percent', 'dangerous']) && intIn(d.percent, 1, L.percent) && (d.dangerous === undefined || d.dangerous === true);
  return d.type === 'half_later' && onlyKeys(d, ['type', 'categories', 'months']) && intIn(d.months, 1, L.months)
    && Array.isArray(d.categories) && d.categories.length > 0 && d.categories.length <= PRICE_CATEGORIES.length && d.categories.every((c) => oneOf(c, PRICE_CATEGORIES));
}

function isRoleAbilityRow(i: unknown): i is CatalogItemMap['role-abilities'] {
  const L = ROLE_ABILITY_LIMITS;
  if (!isRec(i) || !keyStr(i.name, L.name) || (i.source !== undefined && typeof i.source !== 'string')) return false;
  const names = (v: unknown): boolean => Array.isArray(v) && v.length > 0 && v.length <= L.list && v.every((e) => keyStr(e, L.entry));
  if (i.kind === 'team-member') {
    return ownKeys(i, ['name', 'kind', 'job', 'cover', 'stats', 'skills', 'cyberware', 'gear', 'role', 'role_ability_rank', 'source'])
      && keyStr(i.job, L.line) && (i.cover === undefined || keyStr(i.cover, L.line))
      && Array.isArray(i.stats) && i.stats.length === L.rolls && i.stats.every((r) => isRec(r) && onlyKeys(r, TEAM_MEMBER_STATS) && TEAM_MEMBER_STATS.every((s) => intIn(r[s], 1, L.stat)))
      && Array.isArray(i.skills) && i.skills.length > 0 && i.skills.length <= L.list && i.skills.every((s) => isRec(s) && onlyKeys(s, ['name', 'level']) && keyStr(s.name, L.entry) && intIn(s.level, 1, L.level))
      && names(i.cyberware) && names(i.gear)
      && (i.role === undefined ? i.role_ability_rank === undefined : CYBERPUNK_ROLES.some((r) => r === i.role) && intIn(i.role_ability_rank, 1, L.rank));
  }
  if (i.kind === 'impact') {
    return ownKeys(i, ['name', 'kind', 'audience', 'dv', 'up_to', 'source']) && oneOf(i.audience, AUDIENCES) && intIn(i.dv, 1, L.dv)
      && (i.audience === 'small' ? intIn(i.up_to, 1, L.people) : i.up_to === undefined);
  }
  if (i.kind === 'awareness') {
    return ownKeys(i, ['name', 'kind', 'ability', 'cost', 'max', 'source']) && oneOf(i.ability, AWARENESS_ABILITIES) && intIn(i.cost, 1, L.rank)
      && (i.max === undefined || intIn(i.max, 1, Math.floor(L.rank / (i.cost as number))));
  }
  if (!intIn(i.from, 1, L.rank) || !intIn(i.to, i.from as number, L.rank)) return false;
  if (i.kind === 'backup') {
    return ownKeys(i, ['name', 'kind', 'from', 'to', 'count', 'combat_number', 'sp', 'hp', 'move', 'body', 'text', 'skills', 'source'])
      && intIn(i.count, 1, L.count) && intIn(i.combat_number, 1, L.combatNumber) && intIn(i.sp, 0, L.sp) && intIn(i.hp, 1, L.hp)
      && intIn(i.move, 1, L.body) && intIn(i.body, 1, L.body) && keyStr(i.text, L.text) && (i.skills === undefined || names(i.skills));
  }
  const gain = i.grease_gain;
  return i.kind === 'operator' && ownKeys(i, ['name', 'kind', 'from', 'to', 'contacts', 'haggle', 'deal', 'grease', 'grease_gain', 'source'])
    && keyStr(i.contacts, L.line) && keyStr(i.haggle, L.line) && keyStr(i.grease, L.line) && isOperatorDeal(i.deal)
    && (gain === undefined || (isRec(gain) && onlyKeys(gain, ['cultures', 'language_level']) && intIn(gain.cultures, 1, L.count) && intIn(gain.language_level, 1, L.level)));
}

export const CATALOG_VALIDATORS: { [K in CatalogCategory]: (i: unknown) => i is CatalogItemMap[K] } = {
  weapons: isWeapon,
  armor: isArmor,
  cyberware: isCyberware,
  gear: isGear,
  fashion: isFashion,
  programs: isProgram,
  vehicles: isVehicle,
  skills: isSkill,
  'critical-injuries': isCriticalInjury,
  ammunition: isAmmunition,
  'weapon-attachments': isWeaponAttachment,
  lifepath: isLifepathEntry,
  'situational-modifiers': isSituationalModifier,
  'role-templates': isRoleTemplate,
  'net-architecture': isNetArchitectureRow,
  'item-repair': isItemRepairRow,
  'medical-services': isMedicalServiceRow,
  'range-table': isRangeTableRow,
  'special-moves': isSpecialMoveRow,
  economy: isEconomyRow,
  hazards: isHazardRow,
  'npc-stat-blocks': isNpcStatBlock,
  encounters: isEncounterRow,
  'role-abilities': isRoleAbilityRow,
};
