/**
 * #634: reads the stock opponents of the Core Rulebook (PDF p.413-417) from the PDF's own page text, since the converted markdown of
 * these pages mixes up the numbers. No LLM and no book data here: a block that is not whole, or whose own numbers do not agree with
 * each other, is left out (#252). The text comes from a file anybody can make: every input is capped and lists are split before a
 * pattern sees them, so the work stays linear (CWE-1333).
 */
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { CYBERPUNK_ROLES, roleAbilityName, type CyberpunkRole } from '../../shared/types/character.js';
import { meaningNameKey, type NpcStatBlockRow, type NpcTier } from '../../shared/types/gamedata.js';

/** What a whole Core Rulebook gives. */
export const CORE_STAT_BLOCK_COUNT = 10;
/** The words that tell a page with stat blocks from all others. */
export const STAT_BLOCK_PAGE_MARK = 'Skill Bases';
/** Caps of what is read at all (invented; the book has 5 such pages with about 10 KB). */
export const STAT_BLOCK_PAGE_LIMITS = { pages: 20, bytes: 200_000 } as const;
const LIMITS = { blocks: 40, lines: 400, line: 1000, joined: 4000, pieces: 60, piece: 80, window: 300 } as const;

/** The order in which the ten values are printed. */
const ORDER = ['INT', 'REF', 'DEX', 'TECH', 'COOL', 'WILL', 'LUCK', 'MOVE', 'BODY', 'EMP'] as const;
type Printed = typeof ORDER[number];
const LUCK = ORDER.indexOf('LUCK');
const BODY = ORDER.indexOf('BODY');
/** What heavy armor lowers (Core PDF p.97). */
const LOWERED: ReadonlySet<Printed> = new Set(['REF', 'DEX', 'MOVE']);

const VALUE_RE = /^(\d{1,2})(?: ?\((\d{1,2})\))?$/;
const DASH_RE = /^[\u2014\u2013-]$/;
const SP_RE = /^(\d ?\d?) ?SP$/;
const DICE_RE = /^\d{1,2}d\d{1,2}$/;
const BASE_RE = /^([A-Za-z][A-Za-z '&/()-]{0,59}?) ?(\d{1,2})(?: ?\(\d{1,2}\))?$/;
/** The same with the block's name behind it, for the last entry of the list. */
const BASE_NAME_RE = /^([A-Za-z][A-Za-z '&/()-]{0,59}?) ?(\d{1,2})(?: ?\(\d{1,2}\))? ([A-Za-z][A-Za-z '-]{0,39})$/;
const NAME_RE = /^[A-Za-z][A-Za-z '-]{0,39}$/;
const SHIELD_RE = /\bShield \((\d{1,3}) ?HP\)/;

const TIERS: readonly (readonly [string, NpcTier])[] = [['mooks', 'mook'], ['lieutenants', 'lieutenant'], ['mini bosses', 'mini_boss']];

const fold = (s: string): string => s.replace(/\s+/g, ' ').trim();
const titleCase = (s: string): string => s.toLowerCase().split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
/** Entries of a comma list, or null when the list or one entry is too long to look at. */
function listOf(text: string): string[] | null {
  if (text.length > LIMITS.joined) return null;
  const pieces = text.split(',', LIMITS.pieces + 1).map((p) => p.trim());
  return pieces.length > LIMITS.pieces || pieces.some((p) => p.length > LIMITS.piece) ? null : pieces;
}

interface Value { value: number; lowered?: number }
interface Block { page: number; groups: number; row: NpcStatBlockRow }

/** Index of the first line at or after `from` that begins with this label; -1 for none, also when `from` is such a -1. */
const labelAt = (lines: readonly string[], label: string, from = 0): number => {
  if (from < 0) return -1;
  for (let i = from; i < lines.length; i++) if (lines[i].startsWith(label)) return i;
  return -1;
};

/** The ten values in their order; `stray` is what stands alone after the name, for a block with one value too few. */
function tenValues(lines: readonly string[], death: number, stray: readonly Value[]): (Value | null)[] | null {
  const read: (Value | null)[] = [];
  for (const line of lines) {
    if (line === '' || line.startsWith('▶')) continue;
    const m = VALUE_RE.exec(line);
    if (!m && !DASH_RE.test(line)) return null;
    read.push(m ? { value: Number(m[1]), ...(m[2] === undefined ? {} : { lowered: Number(m[2]) }) } : null);
  }
  const fits = (v: readonly (Value | null)[]): boolean => v.length === ORDER.length && v.every((x, i) => (x === null) === (i === LUCK)) && v[BODY]!.value === death;
  if (read.length === ORDER.length) return fits(read) ? read : null;
  if (read.length !== ORDER.length - 1 || stray.length !== 1) return null;
  const ways = ORDER.map((_, i) => [...read.slice(0, i), stray[0], ...read.slice(i)]).filter(fits);
  return ways.length === 1 ? ways[0] : null;
}

/** STATs without the armor penalty, and the penalty when lowered values are printed next to them. */
function statsOf(values: readonly (Value | null)[]): Pick<NpcStatBlockRow, 'stats' | 'armor_penalty'> | null {
  const lowered = ORDER.filter((_, i) => values[i]?.lowered !== undefined);
  const stats = Object.fromEntries(ORDER.flatMap((s, i) => (values[i] ? [[s, values[i]!.value]] : []))) as unknown as NpcStatBlockRow['stats'];
  if (lowered.length === 0) return { stats };
  const by = new Set(ORDER.flatMap((s, i) => (LOWERED.has(s) ? [values[i]!.value - (values[i]!.lowered ?? NaN)] : [])));
  const [penalty] = by;
  return lowered.length === LOWERED.size && by.size === 1 && penalty > 0 ? { stats, armor_penalty: -penalty } : null;
}

/** The last armor group: the first one is a layer behind the block. */
function armorOf(lines: readonly string[]): (Pick<NpcStatBlockRow, 'armor' | 'weapons'> & { groups: number }) | null {
  const starts = lines.flatMap((l, i) => (l.startsWith('Armor:') ? [i] : []));
  if (starts.length === 0) return null;
  const [first, ...rest] = lines.slice(starts.at(-1)!).filter((l) => l !== '');
  const sp = (label: string, i: number): number => (rest[i] === label ? Number(SP_RE.exec(rest[i + 1] ?? '')?.[1].replace(' ', '') ?? NaN) : NaN);
  const armor = { name: first.slice('Armor:'.length).trim(), head: sp('Head', 0), body: sp('Body', 2) };
  if (Number.isNaN(armor.head) || Number.isNaN(armor.body) || rest[4] !== 'Weapons') return null;
  const weapons: NpcStatBlockRow['weapons'] = [];
  let name: string[] = [];
  for (const line of rest.slice(5)) {
    if (!DICE_RE.test(line)) { name.push(line); continue; }
    if (name.length === 0) return null;
    weapons.push({ name: name.join(' '), damage: line });
    name = [];
  }
  return name.length > 0 || weapons.length === 0 ? null : { armor, weapons, groups: starts.length };
}

const roleOf = (ability: string): CyberpunkRole | undefined => CYBERPUNK_ROLES.find((r) => {
  const name = roleAbilityName(r)!;
  // "Moto" is printed with the word for the Nomad's vehicles behind it
  return ability === name || (!name.includes(' ') && ability.split(' ')[0] === name);
});

/** The Skill Bases, a Role Ability among them, and the name when it stands behind them. */
function basesOf(text: string): (Pick<NpcStatBlockRow, 'skill_bases' | 'role' | 'role_ability_rank'> & { name?: string }) | null {
  const pieces = listOf(text);
  if (!pieces) return null;
  const skill_bases: NpcStatBlockRow['skill_bases'] = [];
  const roles: { role: CyberpunkRole; role_ability_rank: number }[] = [];
  let blockName: string | undefined;
  for (const [i, piece] of pieces.entries()) {
    const m = BASE_RE.exec(piece) ?? (i === pieces.length - 1 ? BASE_NAME_RE.exec(piece) : null);
    if (!m) return null;
    if (m[3] !== undefined) blockName = m[3];
    const [name, base] = [m[1].trim(), Number(m[2])];
    const role = roleOf(name);
    if (role) roles.push({ role, role_ability_rank: base });
    else skill_bases.push({ name, base });
  }
  return roles.length > 1 ? null : { skill_bases, ...roles[0], ...(blockName === undefined ? {} : { name: blockName }) };
}

/** Paragraphs from this line to the next label or to a sentence about several blocks. */
function paragraphs(lines: readonly string[]): string[] {
  const out: string[] = [];
  let open: string[] = [];
  const close = (): void => { if (open.length > 0) out.push(open.join(' ')); open = []; };
  for (const line of lines) {
    if (line.startsWith('▶') || (open.length === 0 && line.startsWith('The '))) break;
    if (line === '') close(); else open.push(line);
  }
  close();
  return out;
}

function readBlock(lines: readonly string[], page: number): Block | null {
  if (lines.length > LIMITS.lines || lines.some((l) => l.length > LIMITS.line)) return null;
  const save = labelAt(lines, '▶Death Save');
  const points = labelAt(lines, '▶Hit Points', save);
  const armorLabel = labelAt(lines, '▶Armor', points);
  const bases = labelAt(lines, '▶Skill Bases', armorLabel);
  const equipment = labelAt(lines, '▶Cyberware & Special Equipment', bases);
  if ([save, points, armorLabel, bases, equipment].includes(-1)) return null;

  const numbers = lines.slice(points + 1, armorLabel).filter((l) => l !== '');
  if (numbers.length !== 3 || !numbers.every((n) => /^\d{1,3}$/.test(n))) return null;
  const [hp, wounded, death] = numbers.map(Number);
  if (wounded !== Math.ceil(hp / 2)) return null;

  const fight = armorOf(lines.slice(armorLabel + 1, bases));
  const skills = basesOf(fold([lines[bases].slice('▶Skill Bases'.length), ...lines.slice(bases + 1, equipment)].join(' ')));
  if (!fight || !skills) return null;

  const texts = paragraphs([lines[equipment].slice('▶Cyberware & Special Equipment'.length).trim(), ...lines.slice(equipment + 1)]);
  const named = skills.name === undefined ? texts.findIndex((t) => NAME_RE.test(t)) : texts.length;
  const name = skills.name ?? texts[named];
  if (name === undefined) return null;
  const gear = fold(texts.slice(0, named).join(' '));
  if (gear.length > LIMITS.joined) return null;
  const stray = texts.slice(named + 1).flatMap((t) => { const m = VALUE_RE.exec(t); return m ? [{ value: Number(m[1]), ...(m[2] === undefined ? {} : { lowered: Number(m[2]) }) }] : []; });
  const values = tenValues(lines.slice(1, save), death, stray);
  const stats = values && statsOf(values);
  if (!stats) return null;

  const shield = SHIELD_RE.exec(gear);
  const { name: _printed, ...rest } = skills;
  const { groups, ...armed } = fight;
  return { page, groups, row: { name: titleCase(name), ...stats, hp, ...armed, ...rest, ...(shield ? { shield_hp: Number(shield[1]) } : {}), ...(gear ? { gear } : {}) } };
}

/** The names in the text right before `at`: a list whose first entry can have other words before it. */
function namedBefore(text: string, at: number): string[] {
  const window = text.slice(Math.max(0, at - LIMITS.window), at).trim().replace(/(?: as)?(?: presented)?$/, '');
  return window.split(/, | and /, LIMITS.pieces).map((p) => p.trim().replace(/^and /, ''));
}

/** Which tier the sentences after the blocks give each of these names; two different ones are none. */
function tiersOf(pages: readonly string[], names: readonly string[]): Map<string, NpcTier> {
  const found = new Map<string, Set<NpcTier>>();
  const wanted = names.map((name) => ({ name, key: meaningNameKey(name), words: name.split(' ').length }));
  const add = (list: readonly string[], tier: NpcTier): void => {
    const pieces = list.map((p) => p.split(' '));
    const ends = new Map<number, Set<string>>(); // the last words of each piece, once per number of words
    for (const { name, key, words } of wanted) {
      if (!ends.has(words)) ends.set(words, new Set(pieces.map((p) => meaningNameKey(p.slice(-words).join(' ')))));
      if (!ends.get(words)!.has(key)) continue;
      found.set(name, (found.get(name) ?? new Set()).add(tier));
    }
  };
  for (const page of pages) {
    const text = fold(page);
    const lower = text.toLowerCase();
    if (lower.length !== text.length) continue;
    for (const [word, tier] of TIERS) {
      const at = lower.indexOf(`here are considered ${word}`);
      if (at !== -1) add(namedBefore(text, at), tier);
    }
    const boss = lower.indexOf('full on boss');
    const is = boss === -1 ? -1 : lower.lastIndexOf(' is ', boss);
    if (is !== -1 && boss - is <= LIMITS.window) add(namedBefore(text, is), 'boss');
  }
  return new Map([...found].flatMap(([name, tiers]) => (tiers.size === 1 ? [[name, [...tiers][0]] as const] : [])));
}

/** Every whole block of these pages, once. */
export function parseStatBlocks(pages: readonly string[]): NpcStatBlockRow[] {
  if (pages.length > STAT_BLOCK_PAGE_LIMITS.pages) return [];
  if (pages.reduce((n, p) => n + Buffer.byteLength(p, 'utf8'), 0) > STAT_BLOCK_PAGE_LIMITS.bytes) return [];
  const texts = pages.map((p) => p.replace(/\u00ad\s*/g, ''));
  const blocks: Block[] = [];
  for (const [page, text] of texts.entries()) {
    const lines = text.split('\n').map((l) => l.trim().replace(/ {2,}/g, ' '));
    const starts = lines.flatMap((l, i) => (l.startsWith('▶LUCK') ? [i] : []));
    if (blocks.length + starts.length > LIMITS.blocks) return [];
    for (const [i, start] of starts.entries()) {
      const block = readBlock(lines.slice(start, starts[i + 1] ?? lines.length), page);
      if (block) blocks.push(block);
    }
    // The programs of a page belong to its one Netrunner, wherever they are printed.
    const at = labelAt(lines, '▶Cyberdeck Programs');
    const runners = blocks.filter((b) => b.page === page && b.row.role === 'Netrunner');
    if (at !== -1 && runners.length === 1) {
      const [first] = paragraphs([lines[at].slice('▶Cyberdeck Programs'.length).trim(), ...lines.slice(at + 1)]);
      const programs = listOf(first ?? '')?.filter((p) => p !== '') ?? [];
      if (programs.length > 0) runners[0].row.programs = programs;
    }
  }
  // Where the other blocks have a second armor group, a block with one shows only the layer behind it.
  const groups = Math.max(0, ...blocks.map((b) => b.groups));
  const whole = blocks.filter((b) => b.groups === groups && CATALOG_VALIDATORS['npc-stat-blocks'](b.row)).map((b) => b.row);
  const once = whole.filter((r) => whole.filter((o) => meaningNameKey(o.name) === meaningNameKey(r.name)).length === 1);
  const tiers = tiersOf(texts, once.map((r) => r.name));
  return once.map((r) => ({ ...r, ...(tiers.has(r.name) ? { tier: tiers.get(r.name)! } : {}) }));
}
