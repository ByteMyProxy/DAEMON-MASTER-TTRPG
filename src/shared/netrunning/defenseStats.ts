/**
 * What the Defense tables of the player's rulebook say about one Defense (#582, Core PDF p.214-217, p.374-376), read from the
 * catalog row's printed text at use time. What cannot be read is missing, never guessed (#252). Pure: server and UI.
 */
import { readAmmoEffect, weaponEffect, readResist, type AmmoEffect, type ResistedDamage } from '../combat/ammoEffects.js';
import type { MELEE_CLASSES } from '../data/catalogGuards.js';
import { weaponRowFacts } from '../combat/derivedStats.js';
import { isAreaWeapon } from '../combat/aimedShot.js';
import { SHELL } from '../combat/fireModes.js';
import { meaningNameKey, type Ammunition, type NetArchitectureRow, type NetDefenseRow, type Weapon } from '../types/gamedata.js';

export const isDefenseRow = (r: NetArchitectureRow): r is NetDefenseRow => r.kind === 'active' || r.kind === 'emplaced' || r.kind === 'environmental';

export function defenseRow(rows: readonly NetArchitectureRow[], name: string): NetDefenseRow | undefined {
  const key = meaningNameKey(name);
  return rows.filter(isDefenseRow).find((r) => meaningNameKey(r.name) === key);
}

export interface DefenseFacts {
  counter_dv?: number;
  hp?: number;
  move?: number;
  combat_number?: number;
  perception_dv?: number;
  /** How many of `options` it carries (0: the row lists none). */
  choose: number;
  options: string[];
}

const COUNTER_RE = /\bDV ?(\d{1,2}) Electronics\/ ?Security Tech\b/i;
const CHOOSE_RE = /\bequipped with ([1-5]) of the following ?:/i;
const HP_RE = /(?:^|[^\d])(\d{1,3}) ?HP\b/;
const MOVE_RE = /(?:^|[^\d])(\d{1,2}) ?MOVE\b/;
const NUMBER_RE = /\bCombat Number ?(\d{1,2})\b/i;
const PERCEPTION_RE = /\bPerception DV ?(\d{1,2})\b/i;

export function readDefenseRow(row: Pick<NetDefenseRow, 'description' | 'data'>): DefenseFacts {
  const within = (re: RegExp, text: string, max: number): number | undefined => {
    const n = Number(re.exec(text)?.[1]);
    return n >= 1 && n <= max ? n : undefined;
  };
  const counter = COUNTER_RE.exec(row.description);
  const list = CHOOSE_RE.exec(row.description);
  const from = list ? list.index + list[0].length : 0;
  const options = list
    ? [...new Set(row.description.slice(from, counter && counter.index > from ? counter.index : undefined).split('•').map((o) => o.trim()).filter((o) => o !== '' && o.length <= 100))]
    : [];
  return {
    counter_dv: within(COUNTER_RE, row.description, 30),
    hp: within(HP_RE, row.data, 200),
    move: within(MOVE_RE, row.data, 99),
    combat_number: within(NUMBER_RE, row.data, 30),
    perception_dv: within(PERCEPTION_RE, row.data, 30),
    choose: list ? Math.min(Number(list[1]), options.length) : 0,
    options,
  };
}

/** One that attacks everybody of flesh in its area at once (#583, Core PDF p.215): what each of them has to resist, else null. */
export function readArea(row: Pick<NetDefenseRow, 'kind' | 'description' | 'data'>): ResistedDamage | null {
  return row.kind === 'emplaced' && readDefenseRow(row).options.length === 0 ? readResist(row.description) : null;
}

export type MeleeClass = typeof MELEE_CLASSES[number];

/** What a trap does to whoever it catches (#584, Core PDF p.216-217). */
export interface TrapEffect {
  /** Beaten, nothing happens. `ifPerceived`: only somebody who saw it can try. */
  check?: { dv: number; skill: string; ifPerceived?: true };
  dice?: { count: number; sides: 6 | 10 };
  /** Its damage does not wear armor down. */
  spares?: true;
  /** It has what hurts only when the GM says so (the spikes of a pit). */
  maybe?: true;
  /** It hits again at the end of the target's next Turn and of each one after it. */
  again?: true;
  /** It hits like a Melee Weapon of this class. */
  melee?: MeleeClass;
  /** Names of the Critical Injuries it causes for a minute. */
  injuries?: string[];
}

const TRAP_DICE_RE = /\b(\d{1,2})d(6|10) damage to (?:the target['’]s|their) body\b/i;
const BY_ARMOR_RE = /\breduced by armor\b/i;
const SPARES_RE = /\b(?:doesn['’]t|does not) ablate\b/i;
const AGAIN_RE = /\bagain at the end of their next Turn\b/i;
const MAYBE_RE = /\bmay have\b/i;
const MELEE_RE = /\bhit in the body with an? (light|medium|heavy|very heavy) Melee Weapon\b/i;
const INJURIES_RE = /\bsuffer the ([A-Za-z ,]{1,120}?) Critical Injur(?:y|ies) for the next minute\b/i;
// The word "Check" tells it from the DV to counter the trap
const TRAP_CHECK_RE = /\bDV ?(\d{1,2}) {1,3}([A-Z][A-Za-z/ ]{2,40}?) Check\b/;

/** A trap whose effect the server can apply; null: the GM settles what it does. */
export function readTrap(row: Pick<NetDefenseRow, 'kind' | 'description'>): TrapEffect | null {
  if (row.kind !== 'environmental') return null;
  const text = row.description.slice(0, 2000).replace(/\/ /g, '/'); // the PDF breaks "A/B" after the slash
  const dice = BY_ARMOR_RE.test(text) ? TRAP_DICE_RE.exec(text) : null;
  const count = Number(dice?.[1]);
  const melee = MELEE_RE.exec(text)?.[1].toLowerCase().replace(' ', '_');
  const injuries = INJURIES_RE.exec(text)?.[1].split(/,| and /).map((n) => n.trim()).filter((n) => n !== '');
  const check = TRAP_CHECK_RE.exec(text);
  const effect: TrapEffect = {
    ...(dice && count >= 1 && count <= 20 ? { dice: { count, sides: Number(dice[2]) as 6 | 10 } } : {}),
    ...(melee ? { melee: melee as MeleeClass } : {}),
    ...(injuries?.length ? { injuries } : {}),
  };
  if (Object.keys(effect).length === 0) return null;
  return {
    ...effect,
    ...(check && Number(check[1]) > 0 ? { check: { dv: Number(check[1]), skill: check[2], ...(/\bif perceived\b/i.test(text) ? { ifPerceived: true as const } : {}) } } : {}),
    ...(SPARES_RE.test(text) ? { spares: true } : {}), ...(MAYBE_RE.test(text) ? { maybe: true } : {}), ...(AGAIN_RE.test(text) ? { again: true } : {}),
  };
}

export interface ArmLookup { weapons: readonly Weapon[]; ammunition: readonly Ammunition[] }

/** One weapon of a Defense as it can be used. `problem`: why it cannot attack. */
export interface DefenseArm {
  name: string;
  kind?: 'ranged' | 'melee';
  damage?: string;
  skill?: string;
  /** Rounds it comes with; none for a melee weapon. */
  rounds?: number;
  ammo?: string;
  effect: AmmoEffect;
  /** #602 */
  no_aimed?: true;
  /** #773: it hits everybody in an area, not one target (Core PDF p.175). */
  area?: 'shell' | 'blast';
  problem?: string;
}

export const ARM_PROBLEMS = {
  CAMERA: 'It only watches.',
  UNREADABLE: 'The catalog has no such weapon or ammunition.',
  NO_DAMAGE: 'It deals no damage: the GM says what it does.', // #598
  AUTOFIRE: 'It only fires with Autofire, and a Defense fires single shots: the GM plays it.', // #602
} as const;

const words = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const SHELLS_RE = /\bshells?\b/i;
const LOADED_RE = /^(.{1,60}?) with (\d{1,3}) (.{1,60})$/i;

/** An option as printed (`<weapon> with <n> <ammunition>`, a melee weapon, a camera), from the catalog's weapon and ammunition rows. */
export function readArm(option: string, lookup: ArmLookup): DefenseArm {
  if (/^observation cameras?$/i.test(option)) return { name: option, effect: {}, problem: ARM_PROBLEMS.CAMERA };
  const loaded = LOADED_RE.exec(option);
  const weapon = lookup.weapons.find((w) => w.source !== 'template' && words(w.name) === words(loaded ? loaded[1] : option));
  const facts = weapon ? weaponRowFacts(null, weapon as unknown as Record<string, unknown>) : null;
  const unreadable: DefenseArm = { name: option, effect: {}, problem: ARM_PROBLEMS.UNREADABLE };
  const kind = facts?.kind;
  if (!facts || kind === undefined || kind === 'thrown' || (facts.damage === undefined && !facts.no_damage)) return unreadable;
  if (facts.damage === undefined) return { ...unreadable, problem: ARM_PROBLEMS.NO_DAMAGE };
  if (facts.limits?.autofire_only) return { ...unreadable, problem: ARM_PROBLEMS.AUTOFIRE };
  const base = { name: option, kind, damage: facts.damage, ...(facts.limits?.no_aimed ? { no_aimed: true as const } : {}) };
  if (kind === 'melee') return loaded ? unreadable : { ...base, effect: weaponEffect({}, facts.own) };
  // A ranged weapon needs its rounds: nothing says how many it has otherwise
  if (!loaded || facts.skill === undefined) return unreadable;
  const text = `${words(loaded[3])} `;
  const named = (a: Ammunition): string => `${words(a.name.replace(/ ammunition$/i, ''))} `;
  const ammo = lookup.ammunition.filter((a) => named(a) !== ' ' && text.startsWith(named(a))).sort((a, b) => b.name.length - a.name.length)[0];
  if (!ammo) return unreadable;
  const shell = SHELLS_RE.test(loaded[3]);
  // An exotic fires shells when the weapon it works like does (#773)
  const like = weapon!.type === 'exotic' && weapon!.counterpart ? lookup.weapons.find((w) => w.type !== 'exotic' && words(w.name) === words(weapon!.counterpart!)) : weapon;
  if (shell && like?.alt_fire?.shotgun_shell !== true) return unreadable;
  // #599: it has no cyberware that a second chance needs, so that is the GM's
  const { second, ...effect } = readAmmoEffect(ammo.effect, ammo.name);
  const area = shell ? 'shell' as const : isAreaWeapon(kind, option) ? 'blast' as const : undefined;
  return {
    ...base, skill: facts.skill, rounds: Number(loaded[2]), ammo: ammo.name, effect: weaponEffect(second ? { ...effect, other: true } : effect, facts.own),
    ...(area ? { area } : {}), ...(shell ? { damage: `${SHELL.dice.count}d${SHELL.dice.sides}` } : {}),
  };
}

/**
 * What an import may give a Defense, as its row lists it. Most Ranged Weapons can be a turret (Core PDF p.215), so one whose row has a list
 * can also carry another the catalog can read.
 */
export function carriedOption(row: NetDefenseRow, wanted: string, lookup: ArmLookup): string | undefined {
  const name = wanted.trim();
  const { options } = loadoutOptions(row, lookup);
  const listed = options.find((o) => words(o) === words(name));
  if (listed !== undefined || row.kind !== 'emplaced' || readDefenseRow(row).choose === 0 || name.length > 100) return listed;
  return readArm(name, lookup).kind === 'ranged' ? name : undefined;
}

/** What a Defense can carry: the printed list, else the one catalog weapon its description names (the longest name wins). */
export function loadoutOptions(row: Pick<NetDefenseRow, 'kind' | 'description' | 'data'>, lookup: ArmLookup): { choose: number; options: string[] } {
  if (row.kind === 'environmental' || readArea(row)) return { choose: 0, options: [] };
  const { choose, options } = readDefenseRow(row);
  if (options.length > 0) return { choose, options };
  const text = ` ${words(row.description)} `;
  const only = lookup.weapons.filter((w) => w.source !== 'template' && words(w.name) !== '' && w.name.length <= 100 && text.includes(` ${words(w.name)} `))
    .sort((a, b) => b.name.length - a.name.length)[0];
  return only ? { choose: 1, options: [only.name] } : { choose: 0, options: [] };
}
