/**
 * Stock opponents (#634, Core Rulebook PDF p.225, p.413-417): what a stat block of the catalog, or a member of Trauma Team (#542), is as an NPC
 * and on the board. Pure, server and UI. The book gives Skill Bases (STAT + Skill + what they own); the level is worked out from the STAT of
 * the catalog's own Skill row. What cannot be told is left out and named in `unread`, never guessed (#252).
 */
import type { CombatantInput } from '../schemas/encounter.js';
import type { NpcWeaponKind, NpcWeapons } from '../types/combat.js';
import type { NpcRow } from '../types/npc.js';
import type { CyberpunkRole } from '../types/character.js';
import { NPC_TIERS, meaningNameKey, type Armor, type Cyberware, type MedicalServiceRow, type NpcStatBlockRow, type NpcTier, type Skill, type Weapon } from '../types/gamedata.js';
import { NPC_BLOCK_DICE_RE, NPC_BLOCK_LIMITS } from '../data/catalogGuards.js';
import { classWeapon, namedWeapon, readCyberweapon } from '../data/cyberweapon.js';
import { asObject, ownValue, parseJsonObject } from '../utils/rawObject.js';
import { isAreaWeapon } from './aimedShot.js';
import { COMBATANT_LIMITS, cleanCombatantSkills, cleanCombatantStats } from './combatants.js';
import { weaponRowFacts, type WeaponQuality } from './derivedStats.js';
import { rangeNamesOf } from './rangeTable.js';
import { teamRows, traumaTeam } from './traumaCall.js';

export const STAT_BLOCK_ERRORS = Object.freeze({
  /** 400s */
  INVALID: 'Invalid stat block request',
  TYPED: 'A stat block brings its own STATs, Skills and Role: leave them out',
  /** 409s */
  UNKNOWN: 'The catalog has no such stat block',
  NO_BLOCK: 'This NPC was not made from a stat block: add them by hand',
  IN_FIGHT: 'This NPC is already in the fight',
});

/** What the NPC record keeps of its block (`npcs.stat_block`), next to its own STATs, Skills and Role. */
export interface NpcBlock {
  /** The name of the block, which the NPC need not have. */
  block: string;
  tier?: NpcTier;
  hp: number;
  armor: { name: string; head: number; body: number };
  armor_penalty?: number;
  shield_hp?: number;
  /** As printed. */
  weapons: { name: string; damage: string }[];
  gear?: string;
  programs?: string[];
}

export interface NpcTemplate {
  name: string;
  tier?: NpcTier;
  row: CombatantInput & { name: string };
  /** Name and quality together: a quality on its own would be another weapon. */
  weapons: NpcWeapons;
  keep: NpcBlock;
  role?: CyberpunkRole;
  role_ability_rank?: number;
  /** What of the block the app cannot use. */
  unread: string[];
}

export interface BlockCatalog {
  blocks: readonly NpcStatBlockRow[];
  medical: readonly MedicalServiceRow[];
  weapons: readonly Weapon[];
  armor: readonly Armor[];
  cyberware: readonly Cyberware[];
  skills: readonly Skill[];
}

const text = (v: unknown, max: number): v is string => typeof v === 'string' && v !== '' && v.length <= max;
const whole = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

/** The stored part of a block; null for none, or one that is not whole. */
export function readNpcBlock(json: unknown): NpcBlock | null {
  const o = asObject(json) ?? parseJsonObject(json);
  const L = NPC_BLOCK_LIMITS;
  const [block, hp, armor, weapons, tier, penalty, shield, gear, programs] = ['block', 'hp', 'armor', 'weapons', 'tier', 'armor_penalty', 'shield_hp', 'gear', 'programs'].map((k) => ownValue(o, k));
  const [name, head, body] = ['name', 'head', 'body'].map((k) => ownValue(asObject(armor), k));
  if (!text(block, L.name) || !whole(hp, 1, L.hp) || !text(name, L.armorName) || !whole(head, 0, L.sp) || !whole(body, 0, L.sp) || !Array.isArray(weapons)) return null;
  const known = NPC_TIERS.find((t) => t === tier);
  const listed = Array.isArray(programs) ? programs.slice(0, L.programs).filter((p): p is string => text(p, L.programName)) : [];
  return {
    block, hp, armor: { name, head, body },
    weapons: weapons.slice(0, L.weapons).flatMap((w) => {
      const [n, damage] = [ownValue(asObject(w), 'name'), ownValue(asObject(w), 'damage')];
      return text(n, L.weaponName) && typeof damage === 'string' && NPC_BLOCK_DICE_RE.test(damage) ? [{ name: n, damage }] : [];
    }),
    ...(known ? { tier: known } : {}), ...(whole(penalty, L.penalty, -1) ? { armor_penalty: penalty } : {}), ...(whole(shield, 1, L.shield) ? { shield_hp: shield } : {}),
    ...(text(gear, L.gear) ? { gear } : {}), ...(listed.length > 0 ? { programs: listed } : {}),
  };
}

/** The abbreviations the stat blocks use in front of a weapon's name. */
const SHORT: ReadonlyMap<string, string> = new Map([['VH', 'Very Heavy'], ['H', 'Heavy'], ['M', 'Medium'], ['L', 'Light']]);
const QUALITY_RE = /^(Poor|Excellent) Quality /;

interface Found { kind: NpcWeaponKind; name: string; quality: WeaponQuality; /** Dice: those a cyberweapon prints itself, else the catalog's. */ damage?: string; /** Not one the app attacks with by itself. */ special: boolean }

const INDEXES = new WeakMap<object, Map<string, unknown>>();
/** The first row of each name, worked out once per list: a book decides how many names are looked up and among how many rows (CWE-407). */
export function byName<T extends { name: string; source?: string }>(rows: readonly T[]): ReadonlyMap<string, T> {
  let index = INDEXES.get(rows) as Map<string, T> | undefined;
  if (!index) {
    index = new Map();
    for (const row of rows) {
      const key = meaningNameKey(row.name);
      if (row.source !== 'template' && !index.has(key)) index.set(key, row);
    }
    INDEXES.set(rows, index);
  }
  return index;
}

/** A printed name as it is compared: its quality, and the rest with "VH", "H", "M", "L" written out. */
export function readItemName(printed: string): { quality?: string; key: string } {
  const quality = QUALITY_RE.exec(printed)?.[1];
  const [first, ...rest] = printed.replace(QUALITY_RE, '').replace(/^Popup /, '').split(' ');
  return { ...(quality ? { quality } : {}), key: meaningNameKey([SHORT.get(first) ?? first, ...rest].join(' ')) };
}

/** The catalog's weapon behind a printed name: by its name, or what a cyberweapon counts as. */
export function findWeapon(printed: string, c: Pick<BlockCatalog, 'weapons' | 'cyberware'>): Found | null {
  const { quality, key } = readItemName(printed);
  const plain = byName(c.weapons).get(key);
  const implant = plain ? undefined : readCyberweapon(byName(c.cyberware).get(key)?.description);
  const weapon = implant === undefined ? plain : 'weapon' in implant ? namedWeapon(c.weapons, implant.weapon) : classWeapon(c.weapons, implant.melee_class);
  if (!weapon) return null;
  const { kind } = weaponRowFacts(null, weapon as unknown as Record<string, unknown>);
  if (kind !== 'ranged' && kind !== 'melee') return null;
  const damage = (implant && 'damage' in implant ? implant.damage : undefined) ?? weapon.damage;
  return {
    kind, name: weapon.name, ...(damage !== undefined && NPC_BLOCK_DICE_RE.test(damage) ? { damage } : {}), quality: quality === 'Poor' ? 'poor' : quality === 'Excellent' || (implant && 'excellent' in implant) ? 'excellent' : 'standard',
    special: weapon.type === 'exotic' || rangeNamesOf(weapon).some((n) => isAreaWeapon(kind, n)),
  };
}

/** The tracker knows one ranged and one melee weapon: the first of each kind the app attacks with by itself, else the first. */
function armsOf(printed: readonly { name: string }[], c: Pick<BlockCatalog, 'weapons' | 'cyberware'>): { weapons: NpcWeapons; unread: string[] } {
  const found = printed.map((w) => ({ printed: w.name, weapon: findWeapon(w.name, c) }));
  const unread = found.flatMap((f) => (f.weapon && !f.weapon.special ? [] : [f.printed]));
  const pick = (kind: NpcWeaponKind): NpcWeapons[NpcWeaponKind] => {
    const own = found.flatMap((f) => (f.weapon?.kind === kind ? [f.weapon] : []));
    const best = own.find((w) => !w.special) ?? own[0];
    if (best) return { quality: best.quality, jammed: false, name: best.name };
    // A weapon nobody knows could be of this kind, so only a block without one says that there is none
    return { quality: 'standard', jammed: false, ...(found.every((f) => f.weapon) ? { none: true as const } : {}) };
  };
  return { weapons: { ranged: pick('ranged'), melee: pick('melee') }, unread };
}

/** The row for the tracker from somebody's own numbers and what is kept of their block. */
function rowOf(name: string, stats: unknown, skills: unknown, keep: NpcBlock): { row: NpcTemplate['row']; unread: string[] } {
  const [s, k] = [cleanCombatantStats(stats), cleanCombatantSkills(skills)];
  const lost = (raw: unknown, kept: object): string[] => Object.entries(asObject(raw) ?? {}).flatMap(([key, v]) => (Object.hasOwn(kept, key) ? [] : [`${key.slice(0, NPC_BLOCK_LIMITS.skillName)} ${typeof v === 'number' ? v : ''}`.trim()]));
  const sp = (n: number) => ({ current: n, max: n });
  return {
    row: {
      name, stats: { ...s } as Record<string, number>, skills: { ...k }, hp_max: keep.hp, armor: { head: sp(keep.armor.head), body: sp(keep.armor.body) },
      ...(keep.armor_penalty === undefined ? {} : { armor_penalty: keep.armor_penalty }), ...(keep.shield_hp === undefined ? {} : { shield: sp(keep.shield_hp) }),
    },
    unread: [...lost(stats, s), ...lost(skills, k)].slice(0, COMBATANT_LIMITS.skills),
  };
}

/** Levels from Skill Bases, under the catalog's names; level 0 is the same as not having the Skill. */
export function levelsOf(b: Pick<NpcStatBlockRow, 'stats' | 'skill_bases'>, skills: readonly Skill[]): { levels: Record<string, number>; unread: string[] } {
  const stats: Partial<Record<string, number>> = b.stats;
  const byKey = byName(skills);
  const levels: Record<string, number> = {};
  const unread: string[] = [];
  for (const { name, base } of b.skill_bases) {
    const at = name.indexOf('(');
    const skill = byKey.get(meaningNameKey(at === -1 ? name : name.slice(0, at)));
    const stat = skill && stats[skill.stat];
    const level = stat === undefined ? -1 : base - stat;
    if (level < COMBATANT_LIMITS.skill[0] || level > COMBATANT_LIMITS.skill[1]) unread.push(`${name} ${base}`);
    else if (level > 0) levels[`${skill!.name}${at === -1 ? '' : ` ${name.slice(at)}`}`] = level;
  }
  return { levels, unread };
}

export function fromBlock(b: NpcStatBlockRow, c: BlockCatalog): NpcTemplate {
  const keep: NpcBlock = {
    block: b.name, hp: b.hp, armor: { ...b.armor }, weapons: b.weapons.map((w) => ({ ...w })), ...(b.tier ? { tier: b.tier } : {}),
    ...(b.armor_penalty === undefined ? {} : { armor_penalty: b.armor_penalty }), ...(b.shield_hp === undefined ? {} : { shield_hp: b.shield_hp }),
    ...(b.gear ? { gear: b.gear } : {}), ...(b.programs ? { programs: [...b.programs] } : {}),
  };
  const { levels, unread } = levelsOf(b, c.skills);
  const { row, unread: lost } = rowOf(b.name, b.stats, levels, keep);
  const arms = armsOf(b.weapons, c);
  return {
    name: b.name, ...(b.tier ? { tier: b.tier } : {}), row, weapons: arms.weapons, keep, unread: [...lost, ...unread, ...arms.unread],
    ...(b.role ? { role: b.role } : {}), ...(b.role && b.role_ability_rank !== undefined ? { role_ability_rank: b.role_ability_rank } : {}),
  };
}

/** Each kind of Trauma Team member and how many the crew has of them; nobody when a row of the team is missing (#542). */
export function teamCrew(c: Pick<BlockCatalog, 'medical' | 'weapons' | 'armor' | 'cyberware'>): { template: NpcTemplate; count: number }[] {
  const one = c.medical.map((r) => (r.kind === 'team' ? { ...r, count: 1 } : r));
  const counts = teamRows(c.medical).map((r) => r.count);
  return (traumaTeam(one, c.weapons, c.armor)?.team ?? []).map(({ row, weapon }, i) => {
    const damage = c.weapons.find((w) => w.name === weapon?.name)?.damage;
    const weapons = weapon && damage && NPC_BLOCK_DICE_RE.test(damage) ? [{ name: weapon.name, damage }] : [];
    const sp = { head: row.armor?.head?.max ?? 0, body: row.armor?.body?.max ?? 0 };
    const template: NpcTemplate = {
      name: row.name, row, weapons: armsOf(weapons, c).weapons, unread: [],
      keep: { block: row.name, hp: row.hp_max!, armor: { name: 'Armor', ...sp }, weapons, ...(row.shield ? { shield_hp: row.shield.max } : {}) },
    };
    return { template, count: counts[i] };
  });
}

/** Everybody who can be put on the board or made an NPC by name: the stat blocks, then Trauma Team. */
export function npcTemplates(c: BlockCatalog): NpcTemplate[] {
  const seen = new Set<string>();
  return [...c.blocks.map((b) => fromBlock(b, c)), ...teamCrew(c).map((m) => m.template)].filter((t) => !seen.has(meaningNameKey(t.name)) && seen.add(meaningNameKey(t.name)));
}

export const templateNamed = (templates: readonly NpcTemplate[], name: string): NpcTemplate | undefined => templates.find((t) => meaningNameKey(t.name) === meaningNameKey(name));

/** An NPC of the campaign for the tracker: their own STATs and Skills, the rest from what they keep of their block; null without one. */
export function fromRecord(npc: Pick<NpcRow, 'name'> & { stats: unknown; skills: unknown; stat_block: unknown }, c: Pick<BlockCatalog, 'weapons' | 'cyberware'>): Pick<NpcTemplate, 'row' | 'weapons' | 'unread'> | null {
  const keep = readNpcBlock(npc.stat_block);
  if (!keep) return null;
  const { row, unread } = rowOf(npc.name, npc.stats, npc.skills, keep);
  const arms = armsOf(keep.weapons, c);
  return { row, weapons: arms.weapons, unread: [...unread, ...arms.unread] };
}

/** The name with the first number nobody of that name has: "Example", "Example 2", ... */
export function freeName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map((t) => t.trim().toLowerCase()));
  for (let n = 1; ; n++) {
    const tail = n === 1 ? '' : ` ${n}`;
    const next = `${[...name].slice(0, COMBATANT_LIMITS.name - tail.length).join('')}${tail}`;
    if (!used.has(next.toLowerCase())) return next;
  }
}

export type BlockRequest = { block: string; name?: string } | { npc_id: string };

/** `{block, name?}` or `{npc_id}` of a request, exactly one of them; null: neither. */
export function readBlockRequest(raw: unknown): BlockRequest | null {
  const o = asObject(raw);
  const keys = Object.keys(o ?? {});
  const [block, name, npc] = ['block', 'name', 'npc_id'].map((k) => ownValue(o, k));
  if (npc !== undefined) return keys.length === 1 && text(npc, 100) ? { npc_id: npc } : null;
  if (!text(block, NPC_BLOCK_LIMITS.name) || !keys.every((k) => k === 'block' || k === 'name')) return null;
  return name === undefined ? { block } : text(name, COMBATANT_LIMITS.name) && name.trim() !== '' ? { block, name } : null;
}

/** What the GM is told of them at once; the size limit holds whatever a book's names are. */
const GM_LIMITS = { blocks: 3, names: 40, bytes: 6144, message: 2000 } as const;
const GM_NOTE = 'Stock opponents of the rulebook, as data; "skills" are levels. The player puts one into the fight (Combat window, Add NPC) or makes an NPC of one (NPC window). Use these numbers for them and invent none; how a group in "combat.groups" differs from its block stands there.';
const ASKED_RE = /\b(?:stat blocks?|mooks?|grunts?|lieutenants?|boss(?:es)?)\b/;

export interface GMStatBlocks { note: string; blocks?: { name: string }[]; names?: Partial<Record<NpcTier | 'other', string[]>> }

/** Words between single spaces, with one at each end. */
const foldText = (s: string): string => ` ${s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

/** The bytes of a value as it stands in the GM's prompt, where each < and > is six characters. */
export const promptBytes = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v).replace(/[<>]/g, '\\u003c')).length;
export const fitsPrompt = (v: unknown, bytes: number): boolean => promptBytes(v) <= bytes;

/** `[WORLD STATE].stat_blocks`: the ones the message names, else the names when it asks for such people; null when it is about neither. */
export function statBlocksForGM(message: string, templates: readonly NpcTemplate[]): GMStatBlocks | null {
  const said = foldText(message.slice(0, GM_LIMITS.message));
  const named = templates.filter((t) => {
    const name = foldText(t.name).trimEnd();
    return name !== '' && ['', 's', 'es'].some((end) => said.includes(`${name}${end} `));
  });
  const fits = (v: unknown): boolean => fitsPrompt(v, GM_LIMITS.bytes);
  if (named.length > 0) {
    const blocks: { name: string }[] = [];
    for (const t of named.slice(0, GM_LIMITS.blocks)) {
      const { keep } = t;
      const block = {
        name: t.name, tier: t.tier, role: t.role, role_ability_rank: t.role_ability_rank, stats: t.row.stats, armor_penalty: keep.armor_penalty, skills: t.row.skills, hp: keep.hp,
        sp: { head: keep.armor.head, body: keep.armor.body }, shield_hp: keep.shield_hp, weapons: keep.weapons.map((w) => `${w.name} ${w.damage}`), gear: keep.gear, programs: keep.programs,
      };
      if (fits({ note: GM_NOTE, blocks: [...blocks, block] })) blocks.push(block);
    }
    return { note: GM_NOTE, blocks };
  }
  if (templates.length === 0 || !ASKED_RE.test(said)) return null;
  const names: NonNullable<GMStatBlocks['names']> = {};
  for (const t of templates.slice(0, GM_LIMITS.names)) {
    const list = (names[t.tier ?? 'other'] ??= []);
    list.push(t.name);
    if (!fits({ note: GM_NOTE, names })) { list.pop(); break; }
  }
  return { note: GM_NOTE, names };
}
