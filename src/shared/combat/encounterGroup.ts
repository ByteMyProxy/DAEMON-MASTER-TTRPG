/**
 * #635: the groups of an encounter entry (Core Rulebook PDF p.418-426). An entry names a stat block, lists what is different about these people,
 * and says how many come. Pure, server and UI. A change names printed items; what an item is, is decided here from the block and the catalog when
 * the group is built. A change counts as made only when the fight uses it; everything else is told to the GM, never guessed (#252).
 */
import { NPC_BLOCK_LIMITS } from '../data/catalogGuards.js';
import { isShield } from '../data/shields.js';
import { meaningNameKey, type NpcStatBlockRow } from '../types/gamedata.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { asObject, ownValue, parseJsonObject } from '../utils/rawObject.js';
import { COMBATANT_LIMITS, cleanCombatantSkills } from './combatants.js';
import { byName, findWeapon, fromBlock, levelsOf, npcTemplates, readItemName, templateNamed, type BlockCatalog, type NpcTemplate } from './statBlocks.js';
import { fitsPrompt } from '../utils/promptBytes.js';

export type BlockChange =
  | { kind: 'replace'; item: string; with: string }
  | { kind: 'remove' | 'add'; item: string }
  | { kind: 'skill'; skill: string; base: number }
  | { kind: 'swap_skill'; skill: string; with: string }
  /** Another block in its place; the other changes go to that one. */
  | { kind: 'block'; block: string }
  /** What the entry says about them that no number holds: always the GM's. */
  | { kind: 'note'; text: string };

/** `per_player`: a share of the number of players, more or less by `plus`, never below `at_least` where the entry says so. */
export type GroupSize = { count: number } | { per_player: 1 | 0.5; plus?: number; at_least?: number };
export interface GroupSpec { block: string; name?: string; changes?: readonly BlockChange[]; size: GroupSize }

/** Invented caps. `bytes`: all groups together in the GM's prompt. */
export const GROUP_LIMITS = { groups: COMBATANT_LIMITS.combatants, changes: 20, texts: 40, text: 240, members: COMBATANT_LIMITS.combatants, bytes: 6144 } as const;

/** Owner ruling (F-S15-072): one player is one player. Nobody is added for solo play. */
export const PLAYERS = 1;
/** As the entry says it; a number that is no size of a group (`{count: 0}`) comes out as it is and is refused by whoever uses it. */
export const groupSize = (s: GroupSize): number => ('count' in s ? s.count : Math.max(1, s.at_least ?? 1, Math.floor(s.per_player * PLAYERS) + (s.plus ?? 0)));

export interface BuiltGroup {
  /** The name of the block that was used. */
  block: string;
  /** What the entry calls them, else the block. */
  name: string;
  size: number;
  template: NpcTemplate;
  /** In the numbers of the rows. */
  changes: string[];
  /** Nothing in the app follows from these. */
  left_to_gm: string[];
}

const clean = (s: string, max: number): string => capCodePoints(stripInvisible(s).replace(/\s+/g, ' ').trim(), max).trim();

function changeText(c: BlockChange): string {
  switch (c.kind) {
    case 'replace': return `Replace ${c.item} with ${c.with}`;
    case 'remove': return `Remove ${c.item}`;
    case 'add': return `Add ${c.item}`;
    case 'skill': return `Skill Base of ${c.skill} is ${c.base}`;
    case 'swap_skill': return `Swap ${c.skill} for ${c.with}`;
    case 'block': return `Use ${c.block}`;
    case 'note': return c.text;
  }
}

type Copy = NpcStatBlockRow;
/** The changed copy; `used` asks the finished row whether the change is in it, `extra` is the part of a made change that is the GM's. */
interface Made { row: Copy; used: (t: NpcTemplate) => boolean; extra?: string[] }
const always = (): boolean => true;

/** The weapon an entry gives somebody: the whole name, else without its Smartgun link and its ammunition. Only one the app attacks with by itself. */
function weaponNamed(printed: string, c: BlockCatalog): { name: string; damage: string; found: NonNullable<ReturnType<typeof findWeapon>>; extra: string[] } | null {
  const usable = (name: string, extra: string[]) => {
    const found = name.length <= NPC_BLOCK_LIMITS.weaponName ? findWeapon(name, c) : null;
    if (!found || found.special || found.damage === undefined) return null;
    const dice = byName(c.weapons).get(meaningNameKey(found.name))?.damage; // what the fight rolls for them
    return { name, damage: found.damage, found, extra: [...extra, ...(dice === found.damage ? [] : [`${name}: ${found.damage} damage`])] };
  };
  const at = printed.indexOf(' with ');
  const short = at === -1 ? printed : printed.slice(0, at);
  const name = short.replace(/^((?:Poor|Excellent) Quality )?Smartgun Linked /i, '$1');
  return usable(printed, []) ?? usable(name, [...(name === short ? [] : [`${name}: Smartgun Linked`]), ...(at === -1 ? [] : [`${name}: ${printed.slice(at + 1)}`])]);
}

/** Armor names stand with and without the word itself. */
const armorKey = (printed: string): string => readItemName(printed.replace(/ armou?r$/i, '')).key;

function placeOf(item: string, row: Copy, c: BlockCatalog): 'weapon' | 'armor' | 'shield' | null {
  if (row.weapons.some((w) => isNamed(w.name, item))) return 'weapon';
  if (armorKey(row.armor.name) === armorKey(item)) return 'armor';
  const shield = row.shield_hp === undefined ? undefined : byName(c.armor).get(meaningNameKey(item));
  return shield && isShield(shield) ? 'shield' : null;
}

/** Without a quality in the change any quality is meant. */
function isNamed(printed: string, item: string): boolean {
  const [a, b] = [readItemName(printed), readItemName(item)];
  return a.key === b.key && (b.quality === undefined || b.quality === a.quality);
}

/** Whether the tracker's weapon of that kind is this one in the end. */
const carries = (w: NonNullable<ReturnType<typeof weaponNamed>>) => (t: NpcTemplate): boolean => t.weapons[w.found.kind].name === w.found.name && t.weapons[w.found.kind].quality === w.found.quality;

function withWeapon(row: Copy, printed: string, c: BlockCatalog, item?: string): Made | null {
  const weapon = weaponNamed(printed, c);
  if (!weapon) return null;
  const entry = { name: weapon.name, damage: weapon.damage };
  const at = item === undefined ? -1 : row.weapons.findIndex((w) => isNamed(w.name, item));
  const others = row.weapons.filter((_, i) => i !== at);
  if (others.length >= NPC_BLOCK_LIMITS.weapons) return null;
  // The tracker takes the first of each kind, and the entry says what they carry: only one of the same kind takes the place of the old one
  const inPlace = at !== -1 && findWeapon(row.weapons[at].name, c)?.kind === weapon.found.kind;
  return { row: { ...row, weapons: inPlace ? row.weapons.map((w, i) => (i === at ? entry : w)) : [entry, ...others] }, used: carries(weapon), extra: weapon.extra };
}

function withArmor(row: Copy, printed: string, c: BlockCatalog): Made | null {
  const armor = byName(c.armor).get(readItemName(printed).key) ?? byName(c.armor).get(armorKey(printed));
  const sp = armor?.sp;
  if (!armor || typeof sp !== 'number' || isShield(armor)) return null;
  const [head, body] = (['head', 'body'] as const).map((at) => armor.covers?.includes(at) === true);
  if (!head && !body) return null;
  const { armor_penalty: old = 0, ...rest } = row;
  const penalty = head && body ? armor.penalty ?? 0 : Math.min(old, armor.penalty ?? 0); // what stays on is worn too: the worse one counts
  return { row: { ...rest, armor: { name: armor.name, head: head ? sp : row.armor.head, body: body ? sp : row.armor.body }, ...(penalty < 0 ? { armor_penalty: penalty } : {}) }, used: (t) => t.keep.armor.name === armor.name };
}

function without(row: Copy, item: string, c: BlockCatalog): Made | null {
  const place = placeOf(item, row, c);
  if (place === 'weapon') return { row: { ...row, weapons: row.weapons.filter((w) => !isNamed(w.name, item)) }, used: always };
  if (place === 'armor') {
    const { armor_penalty: _none, ...rest } = row;
    return { row: { ...rest, armor: { name: 'None', head: 0, body: 0 } }, used: always };
  }
  if (place !== 'shield') return null;
  const { shield_hp: _gone, ...rest } = row;
  return { row: rest, used: always };
}

function withSkill(row: Copy, skill: string, base: number, c: BlockCatalog, gone?: string): Made | null {
  const same = (a: string, b: string) => meaningNameKey(a) === meaningNameKey(b);
  const { levels, unread } = levelsOf({ stats: row.stats, skill_bases: [{ name: skill, base }] }, c.skills);
  const kept = row.skill_bases.filter((s) => !same(s.name, skill) && (gone === undefined || !same(s.name, gone)));
  // The tracker's row has rules of its own for names: one it would drop must not cost them the Skill they have
  const held = Object.keys(cleanCombatantSkills(levels)).length === Object.keys(levels).length;
  if (!Number.isInteger(base) || unread.length > 0 || !held || kept.length >= NPC_BLOCK_LIMITS.skillBases) return null;
  return { row: { ...row, skill_bases: [...kept, { name: skill, base }] }, used: (t) => Object.entries(levels).every(([name, level]) => ownValue(asObject(t.row.skills), name) === level) };
}

function change(row: Copy, ch: BlockChange, c: BlockCatalog): Made | null {
  switch (ch.kind) {
    case 'replace': {
      const place = placeOf(ch.item, row, c);
      return place === 'weapon' ? withWeapon(row, ch.with, c, ch.item) : place === 'armor' ? withArmor(row, ch.with, c) : null;
    }
    case 'remove': return without(row, ch.item, c);
    case 'add': return withWeapon(row, ch.item, c);
    case 'skill': return withSkill(row, ch.skill, ch.base, c);
    case 'swap_skill': {
      const base = (name: string) => row.skill_bases.find((s) => meaningNameKey(s.name) === meaningNameKey(name))?.base;
      const old = base(ch.skill);
      return old === undefined ? null : withSkill(row, ch.with, Math.max(old, base(ch.with) ?? 0), c, ch.skill);
    }
    default: return null;
  }
}

/** The group of an entry; null when the catalog has no such block. Works on copies: no catalog row is ever written to. */
export function buildGroup(spec: GroupSpec, c: BlockCatalog): BuiltGroup | null {
  const swaps = spec.changes?.filter((ch) => ch.kind === 'block') ?? [];
  const swap = swaps.at(-1);
  const wanted = swap?.block ?? spec.block;
  const changes = (spec.changes ?? []).filter((ch) => ch.kind !== 'block');
  const block = byName(c.blocks).get(meaningNameKey(wanted));
  const team = block ? undefined : templateNamed(npcTemplates(c), wanted); // Trauma Team has no block that could be changed
  if (!block && !team) return null;

  let row = block;
  const steps = changes.map((ch) => {
    const made = row ? change(row, ch, c) : null;
    if (made) row = made.row;
    return { text: clean(changeText(ch), GROUP_LIMITS.text), made };
  });
  const template = row ? fromBlock(row, c) : team!;
  const out: Pick<BuiltGroup, 'changes' | 'left_to_gm'> = { changes: swap ? [clean(changeText(swap), GROUP_LIMITS.text)] : [], left_to_gm: swaps.slice(0, -1).map((s) => clean(changeText(s), GROUP_LIMITS.text)) };
  for (const { text, made } of steps) {
    if (!made?.used(template)) { if (text) out.left_to_gm.push(text); continue; }
    out.changes.push(text);
    out.left_to_gm.push(...(made.extra ?? []).map((t) => clean(t, GROUP_LIMITS.text)));
  }
  out.left_to_gm.push(...template.unread);
  return { block: template.name, name: (spec.name && clean(spec.name, COMBATANT_LIMITS.name)) || template.name, size: groupSize(spec.size), template, ...out };
}

/** A group of the running fight, in `encounters.npc_groups` (server-only). `members`: the ids of its rows, those who are gone included. */
export interface StoredGroup { name: string; block: string; changes: string[]; left_to_gm: string[]; members: string[] }

function readGroup(raw: unknown): StoredGroup | null {
  const o = asObject(raw);
  const text = (v: unknown, max: number): string[] => (typeof v === 'string' && v !== '' ? [clean(v, max)].filter(Boolean) : []);
  const list = (key: string, count: number, max: number): string[] => { const v = ownValue(o, key); return Array.isArray(v) ? v.slice(0, count).flatMap((x) => text(x, max)) : []; };
  const [[name], [block]] = [text(ownValue(o, 'name'), COMBATANT_LIMITS.name), text(ownValue(o, 'block'), NPC_BLOCK_LIMITS.name)];
  const members = list('members', GROUP_LIMITS.members, 64);
  if (!name || !block || members.length === 0) return null;
  return { name, block, changes: list('changes', GROUP_LIMITS.changes, GROUP_LIMITS.text), left_to_gm: list('left_to_gm', GROUP_LIMITS.texts, GROUP_LIMITS.text), members };
}

/** The newest ones, everything within `GROUP_LIMITS`. Never throws: what cannot be read is no group. */
export function readGroups(json: unknown): StoredGroup[] {
  const groups = ownValue(parseJsonObject(json), 'groups');
  return Array.isArray(groups) ? groups.slice(-GROUP_LIMITS.groups).flatMap((g) => readGroup(g) ?? []) : [];
}
export const storedGroups = (groups: readonly StoredGroup[]): string => JSON.stringify({ groups: groups.slice(-GROUP_LIMITS.groups).flatMap((g) => readGroup(g) ?? []) });

export interface GMGroup { name: string; stat_block: string; count: number; members?: string[]; changes?: string[]; left_to_gm?: string[]; /** Not everything had room. */ more?: true }

/**
 * `[WORLD STATE].combat.groups`, the newest first. `nameOf`: the shown name of a row, undefined when it is gone. All of it stays within
 * `GROUP_LIMITS.bytes`, since the world state cannot shrink later: first who is there, then their names, then what is different about them.
 */
export function groupsForGM(groups: readonly StoredGroup[], nameOf: (id: string) => string | undefined): GMGroup[] {
  const out: GMGroup[] = [];
  const rest: Pick<GMGroup, 'members' | 'changes' | 'left_to_gm'>[] = [];
  for (const g of [...groups].reverse()) {
    const members = g.members.flatMap((id) => nameOf(id) ?? []);
    if (members.length === 0) continue;
    const next: GMGroup = { name: g.name, stat_block: g.block, count: members.length, more: true }; // its room is kept; it goes when everything is in
    if (!fitsPrompt([...out, next], GROUP_LIMITS.bytes)) break;
    out.push(next);
    rest.push({ members, changes: g.changes, left_to_gm: g.left_to_gm });
  }
  const whole = out.map(() => true);
  for (const key of ['members', 'changes', 'left_to_gm'] as const) {
    rest.forEach((r, i) => {
      const list = r[key] ?? [];
      const before = out[i];
      const put = (n: number) => { out[i] = n > 0 ? { ...before, [key]: list.slice(0, n) } : before; };
      let [fits, over] = [0, list.length + 1]; // the longest start of the list that has room
      while (over - fits > 1) {
        const n = (fits + over) >> 1;
        put(n);
        if (fitsPrompt(out, GROUP_LIMITS.bytes)) fits = n; else over = n;
      }
      put(fits);
      if (fits < list.length) whole[i] = false;
    });
  }
  return out.map(({ more: _more, ...g }, i) => (whole[i] ? g : { ...g, more: true }));
}
