/**
 * What the Defense tables of the player's rulebook say about one Defense (#582, Core PDF p.214-217, p.374-376), read from the
 * catalog row's printed text at use time. What cannot be read is missing, never guessed (#252). Pure: server and UI.
 */
import { readAmmoEffect, readResist, type AmmoEffect, type ResistedDamage } from '../combat/ammoEffects.js';
import { weaponRowFacts } from '../combat/derivedStats.js';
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
  problem?: string;
}

export const ARM_PROBLEMS = {
  CAMERA: 'It only watches.',
  UNREADABLE: 'The catalog has no such weapon or ammunition.',
} as const;

const words = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const LOADED_RE = /^(.{1,60}?) with (\d{1,3}) (.{1,60})$/i;

/** An option as printed (`<weapon> with <n> <ammunition>`, a melee weapon, a camera), from the catalog's weapon and ammunition rows. */
export function readArm(option: string, lookup: ArmLookup): DefenseArm {
  if (/^observation cameras?$/i.test(option)) return { name: option, effect: {}, problem: ARM_PROBLEMS.CAMERA };
  const loaded = LOADED_RE.exec(option);
  const weapon = lookup.weapons.find((w) => w.source !== 'template' && words(w.name) === words(loaded ? loaded[1] : option));
  const facts = weapon ? weaponRowFacts(null, weapon as unknown as Record<string, unknown>) : null;
  const unreadable: DefenseArm = { name: option, effect: {}, problem: ARM_PROBLEMS.UNREADABLE };
  if (!facts?.kind || facts.damage === undefined) return unreadable;
  const base = { name: option, kind: facts.kind, damage: facts.damage };
  if (facts.kind === 'melee') return loaded ? unreadable : { ...base, effect: {} };
  // A ranged weapon needs its rounds: nothing says how many it has otherwise
  if (!loaded || facts.skill === undefined) return unreadable;
  const text = `${words(loaded[3])} `;
  const named = (a: Ammunition): string => `${words(a.name.replace(/ ammunition$/i, ''))} `;
  const ammo = lookup.ammunition.filter((a) => named(a) !== ' ' && text.startsWith(named(a))).sort((a, b) => b.name.length - a.name.length)[0];
  return ammo ? { ...base, skill: facts.skill, rounds: Number(loaded[2]), ammo: ammo.name, effect: readAmmoEffect(ammo.effect) } : unreadable;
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
