/**
 * Server-derived roll inputs (#470), shared by server and renderer. Pure, no I/O; every stored or catalog value is
 * untrusted and read through `asObject`/`ownValue`.
 *
 * - Armor penalty (Core Rulebook PDF p.97, p.98, p.185, p.186, p.351): only the single worst penalty among the worn
 *   armor applies, once; it lowers REF, DEX and MOVE (minimum 0). Shields and cyberware armor carry none.
 * - Mortally Wounded (p.221): MOVE -6, minimum 1.
 * - BODY is raised by installed, working cyberware that says so (#487, p.366, p.368).
 * - INT, REF, DEX and MOVE are lowered for an hour by a Liche or a Scorpion (#570, p.208), before the armor penalty.
 * - EMP is lowered by Humanity (`loweredEmp`, never above the base) when the character has a Humanity value.
 * - Weapon facts of an inventory row: the live catalog row first, then the row's own item_data keys.
 */
import { BIOMETRIC_KEY, exoticRulesOf, shotLimits, type ExoticRules, type ShotLimits } from './exoticRules.js';
import { weaponDamage, type WeaponDamage } from './ammoEffects.js';
import { readAltFire } from './fireModes.js';
import { readRof, type Rof } from './attackAction.js';
import { isShield, shieldRowHp } from '../data/shields.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { loweredEmp } from '../rules/humanity.js';
import { effectiveBody, type BodyEffect } from '../rules/derived.js';
import { shiftStat, type DrugEffects } from '../rules/drugEffects.js';
import { lowerStat, type TimedPenalty } from './timedPenalties.js';
import { injuredMove } from './injuryEffects.js';
import { MORTAL_MOVE_MIN, MORTAL_MOVE_PENALTY } from './rules.js';
import type { AttackKind, WoundState } from './rules.js';
import type { WornRowInput } from './armorSources.js';
import { RANGED_WEAPON_SKILLS, SKILL_NAME_RE } from './combatants.js';
import { MELEE_CLASSES } from '../data/catalogGuards.js';
import { boughtQuality, hasQualities } from '../data/weaponQuality.js';

/** Armor penalties are integers -10..0 (the catalog guard range). */
export const ARMOR_PENALTY_RANGE = Object.freeze([-10, 0] as const);

/** A raw penalty value: a finite number truncated toward zero and clamped -10..0; anything else is 0. */
function readPenalty(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  const t = Math.trunc(v);
  const clamped = Math.min(ARMOR_PENALTY_RANGE[1], Math.max(ARMOR_PENALTY_RANGE[0], t));
  return clamped === 0 ? 0 : clamped; // never -0
}

/**
 * The penalty of one worn armor row. The live catalog row alone decides when present; else the row's own item_data
 * `penalty`. A shield (catalog or stored) has none. SP is irrelevant (a row without readable SP still counts).
 */
export function wornArmorPenalty(r: WornRowInput): number {
  const data = asObject(r.itemData) ?? {};
  const facts: object = r.catalogItem ?? data;
  if (isShield(facts)) return 0;
  return readPenalty(ownValue(facts, 'penalty'));
}

/** The single worst (lowest) penalty, applied once; [] -> 0. */
export function worstArmorPenalty(penalties: readonly number[]): number {
  let worst = 0;
  for (const p of penalties) {
    const v = readPenalty(p);
    if (v < worst) worst = v;
  }
  return worst;
}

/** The inventory row fields the armor penalty reads. */
export interface ArmorPenaltyRow {
  item_key: string;
  item_category: string;
  item_data: string;
  equipped: number;
}

/**
 * The worst worn-armor penalty of an inventory (#470, #653), one rule for the server and the character sheet: the
 * lowest penalty among equipped armor rows, shields skipped. A catalog row counts only when it is an armor row,
 * whatever category the stored key names (#474).
 */
export function inventoryArmorPenalty(
  rows: readonly ArmorPenaltyRow[],
  lookup: (key: string) => { item: Record<string, unknown>; catalogCategory: string } | undefined,
): number {
  const penalties: number[] = [];
  for (const row of rows) {
    if (row.equipped !== 1 || row.item_category !== 'armor' || shieldRowHp(row)) continue;
    const hit = lookup(row.item_key);
    const catalogItem = hit?.catalogCategory === 'armor' ? hit.item : null;
    penalties.push(wornArmorPenalty({ itemData: row.item_data, slot: null, catalogItem }));
  }
  return worstArmorPenalty(penalties);
}

export interface EffectiveStatContext {
  /** The worst worn-armor penalty (-10..0). */
  armorPenalty: number;
  wound?: WoundState | null;
  /** Current Humanity; when valid, EMP is `loweredEmp(base, humanity)` (never above the base). */
  humanity?: number | null;
  /** BODY effects of the installed, working cyberware (#487). */
  body?: readonly BodyEffect[];
  /** STATs lowered for an hour (#570, an NPC's #580). */
  timed?: readonly TimedPenalty[];
  /** What street drugs and addictions do to STATs (#612): before everything else. */
  drugs?: DrugEffects['stats'];
  /** #532: Critical Injuries, for MOVE. */
  injuries?: Parameters<typeof injuredMove>[1];
}

/**
 * One STAT after the derived input changes: INT/REF/DEX/MOVE first moved by `drugs`, then lowered by `timed` (minimum 1); REF/DEX `max(0, base + penalty)`; MOVE `max(0, base + penalty)`, then
 * when Mortally Wounded `max(min(v, 1), v - 6)` and the same for each Critical Injury that lowers it; EMP lowered by Humanity when known; BODY raised by cyberware; every other STAT unchanged.
 */
export function effectiveStat(name: string, own: number, ctx: EffectiveStatContext): number {
  const base = shiftStat(name, own, ctx.drugs ?? []);
  const penalty = readPenalty(ctx.armorPenalty);
  switch (name) {
    case 'INT':
      return lowerStat(name, base, ctx.timed ?? []);
    case 'REF':
    case 'DEX':
      return Math.max(0, lowerStat(name, base, ctx.timed ?? []) + penalty);
    case 'MOVE': {
      const v = Math.max(0, lowerStat(name, base, ctx.timed ?? []) + penalty);
      return injuredMove(ctx.wound === 'mortal' ? Math.max(Math.min(v, MORTAL_MOVE_MIN), v + MORTAL_MOVE_PENALTY) : v, ctx.injuries);
    }
    case 'BODY':
      return effectiveBody(base, ctx.body ?? []);
    case 'EMP':
      return loweredEmp(base, ctx.humanity);
    default:
      return base;
  }
}

/** `effectiveStat` over every own numeric STAT of `stats` (a null-prototype map). */
export function effectiveStats(stats: Readonly<Record<string, number>>, ctx: EffectiveStatContext): Record<string, number> {
  const out: Record<string, number> = Object.create(null);
  for (const name of Object.keys(stats)) {
    const base = ownValue(stats, name);
    if (typeof base !== 'number' || !Number.isFinite(base)) continue;
    out[name] = effectiveStat(name, base, ctx);
  }
  return out;
}

/** Weapon quality as the app uses it; the catalog's `average` is `standard`. */
export type WeaponQuality = 'poor' | 'standard' | 'excellent';
export const WEAPON_QUALITIES: readonly WeaponQuality[] = Object.freeze(['poor', 'standard', 'excellent']);

export interface WeaponRowFacts {
  quality: WeaponQuality;
  damage?: string;
  /** #662: the catalog lists the weapon without damage dice, so it cannot attack. Never set without a catalog row. */
  damage_missing?: true;
  skill?: string;
  kind?: Extract<AttackKind, 'ranged' | 'thrown' | 'melee'>;
  /** #519: Rate of Fire, 2 at most; absent when nothing says it. */
  rof?: Rof;
  /** #520: hands it takes; absent when nothing says it. */
  hands?: 1 | 2;
  /** #271: its Autofire number, and whether it also fires shotgun shells; from the live catalog row only. */
  autofire?: number;
  shells?: true;
  /** #523 */
  suppressive?: true;
  /** #598: it fires nothing but shotgun shells, so it always hits an area. */
  shell_only?: true;
  /** #598, exotics only: what its own text says of its damage. */
  own?: WeaponDamage;
  /** #598: it deals no damage; what a hit does is said another way. */
  no_damage?: true;
  /** #603: what its paintballs can be filled with, which takes SP off the armor they hit. */
  filling?: string;
  /** #602, exotics only: what firing it asks for, the rounds of a burst when they are its own, and the biometric key that is set. */
  limits?: ShotLimits;
  burst?: number;
  keyed?: true;
}

const DAMAGE_RE = /^(\d{1,2})d(\d{1,2})$/;
const MELEE_WEAPON_SKILL = 'melee weapon';
const THROWN_SKILL = 'athletics';

function readQuality(v: unknown): WeaponQuality | undefined {
  if (typeof v !== 'string') return undefined;
  const q = v.trim().toLowerCase();
  if (q === 'poor') return 'poor';
  if (q === 'excellent') return 'excellent';
  if (q === 'average' || q === 'standard') return 'standard';
  return undefined;
}

/** `NdM` lowercased, dice 1-20, sides 2-12 (the /attack bounds); else undefined. */
function readDamage(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 16) return undefined;
  const d = v.trim().toLowerCase();
  const m = DAMAGE_RE.exec(d);
  if (!m) return undefined;
  const n = Number(m[1]);
  const sides = Number(m[2]);
  return n >= 1 && n <= 20 && sides >= 2 && sides <= 12 ? d : undefined;
}

/** #475: true when `v` is weapon damage dice by the readDamage rule (`NdM`, dice 1-20, sides 2-12). */
export function isWeaponDamageDice(v: unknown): boolean {
  return readDamage(v) !== undefined;
}

function readSkill(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 100) return undefined;
  const s = v.trim();
  return SKILL_NAME_RE.test(s) ? s : undefined;
}

/** #475 (A9/S5): the skill's kind first; else melee for an exotic (or untyped) row with a melee class; else the type. */
function kindFrom(skill: string | undefined, type: unknown, meleeClass: unknown): WeaponRowFacts['kind'] {
  if (skill !== undefined) {
    const lower = skill.toLowerCase();
    const ranged = RANGED_WEAPON_SKILLS.find(s => s.toLowerCase() === lower);
    if (ranged !== undefined) return 'ranged';
    if (lower === MELEE_WEAPON_SKILL) return 'melee';
    if (lower === THROWN_SKILL) return 'thrown'; // #497
  }
  if ((type === 'exotic' || type === undefined) && (MELEE_CLASSES as readonly unknown[]).includes(meleeClass)) return 'melee';
  if (type === 'melee' || type === 'ranged') return type;
  return undefined;
}

/**
 * Facts of a weapon inventory row. Quality: the live catalog row wins, then the row's own item_data key, else standard.
 * Damage (#662), skill, type and melee_class (#475): the catalog row alone when one exists, else item_data; a catalog
 * row without damage dice gives `damage_missing`. A ranged skill is returned in its canonical spelling. `kind` comes from the skill (a ranged
 * Weapon Skill -> ranged, Melee Weapon -> melee, Athletics -> thrown), else melee for an exotic or untyped row with a `melee_class` (#475;
 * read from the catalog row when one exists, so item_data cannot change a catalog row's kind), else from `type`
 * melee/ranged; an exotic row without a skill or class has none.
 */
export function weaponRowFacts(itemData: unknown, catalogItem: Record<string, unknown> | null): WeaponRowFacts {
  const data = asObject(itemData) ?? {};
  const cat: object | null = catalogItem;
  // quality: the catalog row wins, then item_data (#470).
  const pick = <T>(key: string, read: (v: unknown) => T | undefined): T | undefined =>
    (cat ? read(ownValue(cat, key)) : undefined) ?? read(ownValue(data, key));
  // damage, skill, type and melee_class: a live catalog row alone decides them (#475 security review, #662), so a stale
  // purchase-time item_data copy cannot change a catalog row's kind or damage; item_data only without a catalog row.
  const src: object = cat ?? data;
  const pickOwn = <T>(key: string, read: (v: unknown) => T | undefined): T | undefined => read(ownValue(src, key));

  // A weapon bought in another quality (#607) keeps it, unless the catalog row is itself Poor or Excellent or an exotic.
  const bought = cat && hasQualities(cat) ? boughtQuality(data) : undefined;
  const quality = bought ?? pick('quality', readQuality) ?? 'standard';
  const damage = pickOwn('damage', readDamage);
  const rawSkill = pickOwn('skill', readSkill);
  const canonRanged = rawSkill === undefined
    ? undefined
    : RANGED_WEAPON_SKILLS.find(s => s.toLowerCase() === rawSkill.toLowerCase());
  const skill = canonRanged ?? rawSkill;
  const type = pickOwn('type', (v) => (v === 'melee' || v === 'ranged' || v === 'exotic' ? v : undefined));
  const meleeClass = ownValue(src, 'melee_class');
  const kind = kindFrom(skill, type, meleeClass);

  const out: WeaponRowFacts = { quality };
  const own = cat && type === 'exotic' ? weaponDamage(cat) : undefined;
  if (own) out.own = own;
  if (own?.noDamage) out.no_damage = true; // no gap: it has no dice
  else if (damage !== undefined) out.damage = damage;
  else if (cat) out.damage_missing = true;
  if (own?.lowersSp?.with !== undefined) out.filling = own.lowersSp.with;
  if (skill !== undefined) out.skill = skill;
  if (kind !== undefined) out.kind = kind;
  const rof = readRof(ownValue(src, 'rof'), kind === 'melee' ? MELEE_CLASSES.find((c) => c === meleeClass) : undefined);
  if (rof !== undefined) out.rof = rof;
  const hands = ownValue(src, 'hands');
  if (hands === 1 || hands === 2) out.hands = hands;
  if (ownValue(data, BIOMETRIC_KEY) === true) out.keyed = true; // written by the server only
  return kind === 'ranged' && cat ? { ...out, ...fireOf(cat, exoticRulesOf(cat)) } : out;
}

/** How a ranged weapon of the catalog can be fired; an exotic's own text goes before `alt_fire` (#598, #602). */
function fireOf(cat: object, rules: ExoticRules | undefined): Partial<WeaponRowFacts> {
  const limits = shotLimits(rules);
  const { autofire, suppressive, shells } = readAltFire(ownValue(cat, 'alt_fire'));
  if (rules?.autofire_only) { // without a readable maximum it has no Autofire at all (#252)
    return { limits, ...(rules.autofire_max === undefined ? {} : { autofire: rules.autofire_max }), ...(rules.autofire_rounds === undefined ? {} : { burst: rules.autofire_rounds }) };
  }
  return {
    ...(limits ? { limits } : {}),
    ...(rules?.no_autofire ? {} : { ...(autofire === undefined ? {} : { autofire }), ...(suppressive ? { suppressive } : {}) }),
    ...(shells ? { shells } : {}),
    ...(rules?.loads?.type === 'shell' ? { shells: true as const, shell_only: true as const } : {}),
  };
}
