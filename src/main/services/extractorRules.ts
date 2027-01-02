// Pure extraction rules for the #259 categories (skills, critical-injuries, ammunition, weapon-attachments).
// Used by GameDataExtractor; no I/O.
//
// SEC (bounded-regex rule): no open-ended quantifier next to an overlapping class. Line-based regexes run
// per line through evidenceLineIndices (lines > MAX_EVIDENCE_LINE_CHARS skipped); field regexes run on one
// field string sliced to FIELD_SLICE chars.
import { isBodyweightSuit } from '../../shared/data/bodyweightSuit.js';
import { dedupNameKey, meaningNameKey, precedenceKey, PRECEDENCE_CATEGORIES } from '../../shared/types/gamedata.js';
import { calibreOf } from '../../shared/data/ammoUnit.js';
import { AMMO_TYPES, CATALOG_VALIDATORS, COMBAT_PROGRAM_TYPES, VEHICLE_LIMITS, stripProtoKeys } from '../../shared/data/catalogGuards.js';
import type { AmmoType, MeleeClass, WeaponAltFire } from '../../shared/types/gamedata.js';
import { RANGED_WEAPON_SKILLS } from '../../shared/combat/combatants.js';
import { isWeaponDamageDice } from '../../shared/combat/derivedStats.js';
import type { CatalogCategory } from '../../shared/types/gamedata.js';
import { CYBERPUNK_ROLES } from '../../shared/types/character.js';
import { FASHION_SLOTS, CORE_FASHION_STYLES } from '../../shared/data/fashion.js';

/** Categories whose LLM prompt carries the "Cost:" rule and whose suspicious check uses Cost: lines. */
export const COSTED_CATEGORIES: readonly CatalogCategory[] = [
  'weapons', 'cyberware', 'gear', 'armor', 'fashion', 'programs', 'vehicles', 'ammunition', 'weapon-attachments',
];

/** #665: the `target` of a dropped row that belongs in no category (a services price-list row). */
export const NO_ROUTING_TARGET = 'none';

/** Categories gated on a bounded evidence regex: no LLM call without evidence. */
export const EVIDENCE_CATEGORIES = ['skills', 'critical-injuries', 'lifepath', 'situational-modifiers', 'role-templates', 'net-architecture', 'item-repair', 'medical-services', 'range-table', 'special-moves', 'economy', 'hazards', 'npc-stat-blocks', 'encounters', 'role-abilities'] as const;
export type EvidenceCategory = typeof EVIDENCE_CATEGORIES[number];

export function isEvidenceCategory(category: CatalogCategory): category is EvidenceCategory {
  return (EVIDENCE_CATEGORIES as readonly string[]).includes(category);
}

/** Categories whose fields are derived/coerced in code before Ajv (integer strings, death save, cost unit, x2). */
const DERIVED_CATEGORIES: readonly CatalogCategory[] = [
  'skills', 'critical-injuries', 'ammunition', 'weapon-attachments', 'lifepath', 'programs', 'situational-modifiers',
];
const STAT_FIELDS = ['per', 'spd', 'atk', 'def', 'rez'] as const;
const INTEGER_FIELDS = ['roll', 'death_save_penalty', 'cost', 'slot_cost', 'die', 'roll_min', 'roll_max'] as const;

/** Core Rulebook: 11 rows (2d6 = 2-12) per Critical Injury table, body and head. */
export const INJURY_ROWS_PER_LOCATION = 11;
export const FULL_INJURY_COUNT = 2 * INJURY_ROWS_PER_LOCATION;
/** Core Rulebook skill list size (base skills.json, md skill list). */
export const CORE_SKILL_COUNT = 66;

export const MAX_EVIDENCE_LINE_CHARS = 2000;
const FIELD_SLICE = 2000;

const SKILL_EVIDENCE_RE = /\.{3}[ \t]{0,20}(?:INT|REF|DEX|TECH|COOL|WILL|LUCK|MOVE|BODY|EMP)\b/;
const INJURY_HEADING_RE = /^#{1,6}[^\n]{0,80}critical injuries to the (body|head)/i;
const DEATH_SAVE_RE = /Death Save Penalty (?:is )?increased by[ \t]{0,3}(\d{1,2})\b/i;
const X2_SUFFIX_RE = /[ \t]{0,3}\(x2\)$/i;
const COST_UNIT_RE = /\b(?:for|box of)[ \t]{1,3}10\b/i;
const GRENADE_ROCKET_RE = /\b(?:grenade|rocket)s?\b/i;
const INTEGER_STRING_RE = /^\d{1,6}$/;
export const SEPARATOR_ROW_RE = /^\|(?:\s*[-:]+\s*\|)+$/;
/** #260 document evidence: a heading line naming Lifepath ("## Lifepath ...", "## Role-Based Lifepaths"). */
const LIFEPATH_HEADING_RE = /^#{1,6}[^\n]{0,80}lifepath/i;
/** #260 chunk evidence: a "Roll 1d6" / "Roll 1d10" line (most lifepath table chunks never repeat the word Lifepath). */
const LIFEPATH_ROLL_RE = /\broll[ \t]{1,3}1d(?:6|10)\b/i;
/**
 * #468 document and chunk evidence: a heading naming "Modifier Example(s)" (the Core table heading is Docling mixed case
 * with a glyph, e.g. "## ▶ neGAtive Modifier Examples"). Bounded and linear; run per line on lines <= 2000 chars.
 */
const SITUATIONAL_HEADING_RE = /^#{1,6}[^\n]{0,80}\bmodifier examples?\b/i;
/** #484 document and chunk evidence: the header of a role STAT table (`Roll`, `INT`, `REF`, ...). Anchored, bounded. */
const ROLE_STAT_HEADER_RE = /^\|[ \t]{0,40}Roll[ \t]{0,40}\|[ \t]{0,40}INT[ \t]{0,40}\|[ \t]{0,40}REF[ \t]{0,40}\|/i;
/** #573 document and chunk evidence: the header of a NET Architecture table (Core PDF p.211-212) or of its prices (#585, p.218-219). Anchored, bounded. */
const NET_TABLE_HEADER_RE = /^\|[^\n]{0,200}\b(?:Standard Difficulty|Lobby Floor|Standard Floor|Cost per Floor|DV to Beat Feature|DV to Counter with)\b/i;
/** #582 the same for a Defense table (p.214-216); Docling pads its cells to the widest one. */
const DEFENSE_TABLE_HEADER_RE = /^\|[ \t]{0,40}Type\b[^|\n]{0,200}\|[ \t]{0,40}Description\b[^|\n]{0,2000}\|[ \t]{0,40}Default Trigger\b/i;
/** #495 document and chunk evidence: the sentence that ties a repair to the item's Price Category, up to its first DV (Core PDF p.141). Bounded. */
const ITEM_REPAIR_RE = /\bPrice[ \t]{1,3}Category[ \t]{1,3}of[ \t]{1,3}the[ \t]{1,3}item[ \t]{0,3}:[^\n:]{1,60}:[ \t]{0,3}DV[ \t]{0,3}\d/i;
/** #588 the same for what a vehicle's damage takes, a sentence of its own on that page. Bounded. */
const VEHICLE_REPAIR_RE = /\bMinor[ \t]{1,3}Damage[ \t]{0,3}:[ \t]{0,3}DV[ \t]{0,3}\d/i;
/** #556 document and chunk evidence: the header of one of the medical tables (Core PDF p.225, p.227-232). Anchored, bounded. */
const MEDICAL_TABLE_HEADER_RE = /^\|[ \t]{0,40}(?:Therapy|Typical Installation|Bodysculpting|Type of Trauma|Trauma Team Member)[ \t]{0,400}\|[ \t]{0,40}(?:Description|Surgery DV|Installation|Example of Trauma|Combat Number)\b/i;
/** #519 document and chunk evidence: the header of a range table, a weapon type column and then ranges (Core PDF p.173-174). Anchored, bounded. */
const RANGE_TABLE_HEADER_RE = /^\|[ \t]{0,40}Weapon[ \t]{1,3}Type[ \t]{0,200}\|[ \t]{0,40}\d{1,4}[ \t]{0,3}to[ \t]{0,3}\d{1,4}[ \t]{0,3}m\b/i;
/** #527 document and chunk evidence: the heading above the Martial Arts forms (Core PDF p.179). Anchored, bounded. */
const SPECIAL_MOVES_HEADING_RE = /^#{1,6}[ \t]{1,3}[^\w\n]{0,10}Forms[ \t]{1,3}and[ \t]{1,3}Special[ \t]{1,3}Moves\b/i;
/** #616 document and chunk evidence: the header of the Lifestyle or the housing table (Core PDF p.378-379). Anchored, bounded. */
const ECONOMY_TABLE_HEADER_RE = /^\|[ \t]{0,40}(?:Lifestyle[ \t]{0,200}\|[ \t]{0,40}What it Entails|Real Estate[ \t]{0,200}\|[ \t]{0,40}Cost to Rent)\b/i;
/** #537 document and chunk evidence: a heading of the pages on other ways to get hurt (Core PDF p.181). Anchored, bounded. */
const HAZARDS_HEADING_RE = /^#{1,6}[ \t]{1,3}[^\w\n]{0,10}(?:Being[ \t]{1,3}on[ \t]{1,3}Fire|Electrocution|Drowning[ \t]{1,3}and[ \t]{1,3}Asphyxiation)\b/i;
/** #634 document evidence: the heading of the stock opponents (Core PDF p.413), whose big first letter stands apart. Anchored, bounded. */
const STAT_BLOCKS_HEADING_RE = /^(?:#{1,6}[ \t]{1,3})?M[ \t]?ooks[ \t]{1,3}and[ \t]{1,3}grunts\b/i;
/** #637 document evidence: the heading of a street encounter table (Core PDF p.418-423), in odd capitals. Anchored, bounded. */
const ENCOUNTERS_HEADING_RE = /^#{1,6}[ \t]{1,3}(?:daytime|evening|midnight)[ \t]{1,3}encounters[ \t]{1,3}in\b/i;
/** #502 document evidence: the heading of a Role Ability that is read (Core PDF p.145-160), in odd capitals. Anchored, bounded. */
const ROLE_ABILITIES_HEADING_RE = /^#{1,6}[ \t]{1,3}[^\w\n]{0,10}(?:Teamwork|Backup|Operator|Charismatic[ \t]{1,3}Impact|Combat[ \t]{1,3}Awareness)[ \t]{1,3}\([A-Za-z]{3,10}[ \t]{1,3}Role[ \t]{1,3}Ability\)/i;
/** #468 a signed integer cell; U+2212 minus and U+2013 en dash count as minus. */
const SIGNED_INT_RE = /^[+\-\u2212\u2013]?\d{1,2}$/;
const ROLE_BY_LOWER: ReadonlyMap<string, string> = new Map(CYBERPUNK_ROLES.map(r => [r.toLowerCase(), r]));

/** Field read for derivation: strings sliced to FIELD_SLICE, anything else ''. */
const s = (v: unknown): string => (typeof v === 'string' ? v.slice(0, FIELD_SLICE) : '');

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Document evidence per category: no LLM call for the category without it. */
const DOCUMENT_EVIDENCE: { readonly [K in EvidenceCategory]: readonly RegExp[] } = {
  skills: [SKILL_EVIDENCE_RE],
  'critical-injuries': [INJURY_HEADING_RE],
  lifepath: [LIFEPATH_HEADING_RE],
  'situational-modifiers': [SITUATIONAL_HEADING_RE],
  'role-templates': [ROLE_STAT_HEADER_RE],
  'net-architecture': [NET_TABLE_HEADER_RE, DEFENSE_TABLE_HEADER_RE],
  'item-repair': [ITEM_REPAIR_RE, VEHICLE_REPAIR_RE],
  'medical-services': [MEDICAL_TABLE_HEADER_RE],
  'range-table': [RANGE_TABLE_HEADER_RE],
  'special-moves': [SPECIAL_MOVES_HEADING_RE],
  economy: [ECONOMY_TABLE_HEADER_RE],
  hazards: [HAZARDS_HEADING_RE],
  'npc-stat-blocks': [STAT_BLOCKS_HEADING_RE],
  encounters: [ENCOUNTERS_HEADING_RE],
  'role-abilities': [ROLE_ABILITIES_HEADING_RE],
};
/** Chunk evidence (chunk filter and retry anchors): lifepath also accepts a Roll 1d6/1d10 line. */
const CHUNK_EVIDENCE: { readonly [K in EvidenceCategory]: readonly RegExp[] } = {
  ...DOCUMENT_EVIDENCE,
  lifepath: [LIFEPATH_HEADING_RE, LIFEPATH_ROLL_RE],
};

function anyLineMatches(text: string, res: readonly RegExp[]): boolean {
  for (const line of text.split('\n')) {
    if (line.length <= MAX_EVIDENCE_LINE_CHARS && res.some(re => re.test(line))) return true;
  }
  return false;
}

/** Indices of lines (<= MAX_EVIDENCE_LINE_CHARS) matching the category's chunk evidence. [] for other categories. */
export function evidenceLineIndices(category: CatalogCategory, lines: readonly string[]): number[] {
  if (!isEvidenceCategory(category)) return [];
  const res = CHUNK_EVIDENCE[category];
  const out: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length <= MAX_EVIDENCE_LINE_CHARS && res.some(re => re.test(line))) out.push(i);
  }
  return out;
}

/** True when any line of text carries the category's document evidence. */
export function hasEvidence(category: CatalogCategory, text: string): boolean {
  return isEvidenceCategory(category) && anyLineMatches(text, DOCUMENT_EVIDENCE[category]);
}

/** Chunk filter for evidence categories: the chunk carries the category's chunk evidence (broader for lifepath). */
export function chunkHasEvidence(category: CatalogCategory, chunk: string): boolean {
  return isEvidenceCategory(category) && anyLineMatches(chunk, CHUNK_EVIDENCE[category]);
}

export interface InjuryTableRow {
  name: string;
  location: 'body' | 'head';
  roll: number;
  effect: string;
  quick_fix: string;
  treatment: string;
}

export function splitCells(line: string): string[] {
  const t = line.trim();
  return t.slice(1, t.endsWith('|') ? -1 : undefined).split('|').map(c => c.trim());
}

/**
 * Deterministic parser for the Core Rulebook Critical Injury tables (Docling markdown).
 * Location comes from the last `#… Critical Injuries to the Body|Head` heading and is not reset by other
 * headings (the p.873 head rows 7-12 continue under `## TRAUMA TEAM`). A table header must have a `roll`,
 * an exact `injury`, an `…effect…`, a `quick fix` and a `treatment` column and be followed by a separator row.
 * Rolls are integers 2-12; the first row per location|roll wins. Lines > 2000 chars are skipped.
 */
export function parseCriticalInjuryTables(markdown: string): InjuryTableRow[] {
  const lines = markdown.split('\n');
  const rows: InjuryTableRow[] = [];
  const seen = new Set<string>();
  let location: 'body' | 'head' | undefined;
  let cols: { roll: number; name: number; effect: number; quickFix: number; treatment: number } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length > MAX_EVIDENCE_LINE_CHARS) continue;
    const heading = INJURY_HEADING_RE.exec(line);
    if (heading) {
      location = heading[1].toLowerCase() === 'head' ? 'head' : 'body';
      cols = null;
      continue;
    }
    if (!line.startsWith('|')) { cols = null; continue; }

    if (!cols) {
      const next = lines[i + 1];
      if (next === undefined || next.length > MAX_EVIDENCE_LINE_CHARS || !SEPARATOR_ROW_RE.test(next.trim())) continue;
      const header = splitCells(line).map(c => c.toLowerCase());
      const idx = {
        roll: header.findIndex(c => c.includes('roll')),
        name: header.findIndex(c => c === 'injury'),
        effect: header.findIndex(c => c.includes('effect')),
        quickFix: header.findIndex(c => c.includes('quick fix')),
        treatment: header.findIndex(c => c.includes('treatment')),
      };
      if (Object.values(idx).every(n => n >= 0)) { cols = idx; i++; }
      continue;
    }

    if (!location) continue;
    const cells = splitCells(line);
    const rollCell = cells[cols.roll] ?? '';
    if (!/^\d{1,2}$/.test(rollCell)) continue;
    const roll = Number(rollCell);
    if (roll < 2 || roll > 12) continue;
    const name = cells[cols.name] ?? '';
    const effect = cells[cols.effect] ?? '';
    const quick_fix = cells[cols.quickFix] ?? '';
    const treatment = cells[cols.treatment] ?? '';
    if (!name || !effect || !quick_fix || !treatment) continue;
    const key = `${location}|${roll}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ name, location, roll, effect, quick_fix, treatment });
  }
  return rows;
}

/** Non-precedence LLM dedup and table-merge key (#357): meaningNameKey of a non-blank string name. undefined => drop. */
export function meaningItemKey(item: unknown): string | undefined {
  return isPlainObject(item) && typeof item.name === 'string' && item.name.trim() !== ''
    ? meaningNameKey(item.name)
    : undefined;
}

/** LLM dedup key: precedenceKey for PRECEDENCE_CATEGORIES, else meaningItemKey (#357). undefined => drop. */
export function dedupKey(category: CatalogCategory, item: unknown): string | undefined {
  if ((PRECEDENCE_CATEGORIES as readonly string[]).includes(category)) return precedenceKey(category, item);
  return meaningItemKey(item);
}

const DECK_QUALITIES = ['poor', 'standard', 'excellent'] as const;
const DECK_WORDS: ReadonlySet<string> = new Set(['cyberdeck', 'quality', ...DECK_QUALITIES]);

/**
 * Canonical name of a standalone cyberdeck (#357 owner decision): "Poor Quality Cyberdeck", "Cyberdeck (Poor Quality)"
 * -> "Cyberdeck (Poor Quality)"; a plain "Cyberdeck" is the Standard deck. Only for names made of the words cyberdeck /
 * quality / poor / standard / excellent (with cyberdeck present and at most one quality word); otherwise undefined.
 * Name-level: callers decide which rows it applies to (programs rows of type cyberdeck; gear claim lookups).
 */
export function canonicalCyberdeckName(name: string): string | undefined {
  const tokens = meaningNameKey(name).split(' ');
  if (!tokens.includes('cyberdeck') || !tokens.every(t => DECK_WORDS.has(t))) return undefined;
  const qualities = DECK_QUALITIES.filter(q => tokens.includes(q));
  if (qualities.length > 1) return undefined;
  const q = qualities[0] ?? 'standard';
  return `Cyberdeck (${q[0].toUpperCase()}${q.slice(1)} Quality)`;
}

const CYBERARM_DECK_WORDS: ReadonlySet<string> = new Set(['cyberdeck', 'cyberarm', 'cyber', 'arm', 'option', 'installed', 'in', 'into']);

/**
 * Canonical cyberware name of the cyberarm Cyberdeck (Core Rulebook p.364; #311 run 1): names made only of
 * cyberdeck / cyberarm (or "cyber arm") / option / installed / in / into, with both a cyberdeck and a cyberarm word
 * ("Cyberdeck Cyberarm Option", "Cyberarm Cyberdeck", "Cyberdeck installed in Cyberarm") -> "Cyberdeck", so the
 * programs chapter's cross-reference collapses into the p.364 row in the dedup below. Otherwise undefined.
 */
export function canonicalCyberarmDeckName(name: string): string | undefined {
  const tokens = meaningNameKey(name).split(' ');
  if (!tokens.includes('cyberdeck') || !tokens.every(t => CYBERARM_DECK_WORDS.has(t))) return undefined;
  const cyberarm = tokens.includes('cyberarm') || (tokens.includes('cyber') && tokens.includes('arm'));
  return cyberarm ? 'Cyberdeck' : undefined;
}

/** Gear-vs-other-categories dedup key (#282); lives in src/shared since #261 (programs precedenceKey). */
export { dedupNameKey, meaningNameKey };

/**
 * Skills: trim raw LLM names and strip a trailing "(x2)" (before dedup); collect the lowercased names that
 * carried it. deriveFields then sets cost_multiplier from this set, so "Martial Arts" and
 * "Martial Arts (x2)" collapse to one row with multiplier 2 in either order.
 */
export function collapseX2Names(items: Record<string, unknown>[]): { items: Record<string, unknown>[]; x2Names: Set<string> } {
  const x2Names = new Set<string>();
  const out = items.map(item => {
    if (typeof item.name !== 'string') return item;
    const trimmed = item.name.trim();
    const m = X2_SUFFIX_RE.exec(trimmed.slice(0, FIELD_SLICE));
    if (!m) return trimmed === item.name ? item : { ...item, name: trimmed };
    const name = trimmed.slice(0, m.index).trim();
    x2Names.add(name.toLowerCase());
    return { ...item, name };
  });
  return { items: out, x2Names };
}

function ammoCostUnit(item: Record<string, unknown>): 'per_10_units' | 'per_unit' {
  if (COST_UNIT_RE.test(s(item.name)) || COST_UNIT_RE.test(s(item.description)) || COST_UNIT_RE.test(s(item.effect))) {
    return 'per_10_units';
  }
  const types = Array.isArray(item.compatible_ammo_types) ? item.compatible_ammo_types : [];
  const explosiveOnly = types.length > 0 && types.every(t => t === 'grenade' || t === 'rocket');
  if (GRENADE_ROCKET_RE.test(s(item.name)) || explosiveOnly) return 'per_unit';
  return 'per_10_units';
}

/**
 * Armor (#379), Core Rulebook p.350: a Bodyweight Suit "isn't bought in two pieces, and must always be worn on both
 * your body and head location". Such a row gets covers ["head","body"] and is_set true (one 'set' slot when
 * equipped). Any LLM is_set is dropped on other rows, so only this rule sets it. Other armor rows are unchanged.
 */
function deriveSetArmor(items: unknown[]): { items: unknown[]; derivedFields: string[] } {
  let setFound = false;
  const out = items.map(item => {
    if (!isPlainObject(item)) return item;
    const { is_set: _llmIsSet, ...rest } = item;
    if (!isBodyweightSuit(rest)) return 'is_set' in item ? rest : item;
    setFound = true;
    return { ...rest, covers: ['head', 'body'], is_set: true };
  });
  return { items: out, derivedFields: setFound ? ['covers', 'is_set'] : [] };
}

/**
 * Derived fields, set in code after stripConfidence and before Ajv (table and LLM rows alike):
 * - armor (#379): Bodyweight Suits cover head and body as one set (deriveSetArmor).
 * - 4 new categories and lifepath: integer strings (/^\d{1,6}$/) in roll, death_save_penalty, cost, slot_cost,
 *   die, roll_min, roll_max => numbers.
 * - lifepath: role mapped case-insensitively to CYBERPUNK_ROLES.
 * - critical-injuries: death_save_penalty from "Death Save Penalty (is) increased by N" in effect, else 0.
 * - skills: cost_multiplier = 2 when the name carried "(x2)" (x2Names), else 1, on every row.
 * - ammunition: cost_unit per_10_units on "for 10"/"box of 10", per_unit for grenade/rocket names or
 *   grenade/rocket-only ammo types, else per_10_units.
 * - programs (#261): integer strings inside `stats` => numbers. Combat types (booster/defender/attacker/black_ice)
 *   get slot_cost from the rule as written, Core Rulebook p.371: "Black ICE takes up 2 Option Slots in a Cyberdeck.
 *   All other Programs take 1 Option Slot." Other types lose any `stats` (demons print REZ but no ATK/DEF); hardware
 *   keeps its extracted slot_cost ("only takes up one Option Slot unless otherwise noted"); a Demon loses any
 *   slot_cost (#476 AS11).
 * LLM values for derived fields are overwritten. Non-object items pass through (Ajv drops them).
 */
export function deriveFields(
  category: CatalogCategory,
  items: unknown[],
  x2Names: ReadonlySet<string> = new Set(),
): { items: unknown[]; derivedFields: string[] } {
  if (category === 'armor') return deriveSetArmor(items);
  if (!DERIVED_CATEGORIES.includes(category)) return { items, derivedFields: [] };
  const derived = new Set<string>();
  const out = items.map(item => {
    if (!isPlainObject(item)) return item;
    const o: Record<string, unknown> = { ...item };
    for (const f of INTEGER_FIELDS) {
      const v = o[f];
      if (typeof v === 'string' && INTEGER_STRING_RE.test(v)) o[f] = Number(v);
    }
    if (category === 'critical-injuries') {
      const m = DEATH_SAVE_RE.exec(s(o.effect));
      o.death_save_penalty = m ? Number(m[1]) : 0;
    } else if (category === 'skills') {
      o.cost_multiplier = x2Names.has(s(o.name).toLowerCase()) ? 2 : 1;
    } else if (category === 'ammunition') {
      o.cost_unit = ammoCostUnit(o);
      derived.add('cost_unit');
    } else if (category === 'programs') {
      if (isPlainObject(o.stats)) {
        const st: Record<string, unknown> = { ...o.stats };
        for (const f of STAT_FIELDS) {
          const v = st[f];
          if (typeof v === 'string' && INTEGER_STRING_RE.test(v)) st[f] = Number(v);
        }
        o.stats = st;
      }
      if (typeof o.type === 'string' && COMBAT_PROGRAM_TYPES.includes(o.type)) {
        o.slot_cost = o.type === 'black_ice' ? 2 : 1;
        derived.add('slot_cost');
      } else if ('stats' in o) {
        delete o.stats;
        derived.add('stats');
      }
      // #476 AS11: the book prints no slot cost for a Demon (too big for a cyberdeck, Core PDF p.206, p.213); its
      // printed numbers live in `demon_stats` (table only), never `stats`.
      if (o.type === 'demon' && 'slot_cost' in o) {
        delete o.slot_cost;
        derived.add('slot_cost');
      }
    } else if (category === 'situational-modifiers') {
      // #468: "-2", "−2" (U+2212), "–2" (en dash), "+1" => numbers; anything else stays and is dropped by the schema
      if (typeof o.value === 'string') {
        const n = parseSignedInt(o.value.trim());
        if (n !== undefined) o.value = n;
      }
    } else if (category === 'lifepath' && typeof o.role === 'string') {
      // T1-A7: 'solo' -> 'Solo'; an unknown role stays as is and is dropped by the schema
      o.role = ROLE_BY_LOWER.get(o.role.slice(0, 50).toLowerCase()) ?? o.role;
    }
    return o;
  });
  return { items: out, derivedFields: [...derived] };
}

/** #468: a signed integer cell (`SIGNED_INT_RE`, Unicode minus forms) as a number, else undefined. */
export function parseSignedInt(cell: string): number | undefined {
  if (!SIGNED_INT_RE.test(cell)) return undefined;
  const negative = cell[0] === '-' || cell[0] === '\u2212' || cell[0] === '\u2013';
  const digits = /^\d/.test(cell) ? cell : cell.slice(1);
  const n = Number(digits);
  return negative ? -n : n;
}

/** #468 bound on table rows read per document (the Core table has about a dozen). */
const MAX_SITUATIONAL_ROWS = 500;
const SITUATIONAL_NAME_MAX = 200;
const HEADING_LINE_RE = /^#{1,6}[ \t]/;
const PAGE_MARKER_LINE_RE = /^## Page \d{1,6}$/;

/** #665: characters of a heading line or header cell read for a services word (capped before any folding). */
const SERVICES_TEXT_MAX_CHARS = 300;
const SERVICES_WORDS: ReadonlySet<string> = new Set(['service', 'services', 'entertainment']);

/** #665: whether the text holds a services or entertainment word (whole words, any case). */
export function hasServicesWord(text: string): boolean {
  return text.slice(0, SERVICES_TEXT_MAX_CHARS).toLowerCase().split(/[^a-z]/).some(w => SERVICES_WORDS.has(w));
}

/** #665: a markdown heading that ends the section above it (`## Page N` markers do not). */
export function isSectionHeading(line: string): boolean {
  return HEADING_LINE_RE.test(line) && !PAGE_MARKER_LINE_RE.test(line.slice(0, SERVICES_TEXT_MAX_CHARS).trim());
}

export interface SituationalTableResult {
  rows: { name: string; value: number }[];
  /** At least one row, and every body row of every parsed table parsed. */
  complete: boolean;
  /** Body rows seen in the parsed tables (parsed or not). */
  bodyRows: number;
}

/**
 * #468 deterministic parse of the situational roll-modifier tables (Core Rulebook PDF p.131): under every evidence
 * heading, the first pipe table before the next heading (`## Page N` markers do not end a section). A table is parsed
 * when its header has exactly 2 cells, the second naming a modifier (`/mod/i`), followed by a separator row. A body row
 * parses when it has 2 cells: a name of 1-200 characters and a signed integer -10..10. A repeated name (dedupNameKey)
 * keeps the first row. Lines > MAX_EVIDENCE_LINE_CHARS end a table and count as unparsed rows. No book text is held.
 */
export function parseSituationalModifierTable(markdown: string): SituationalTableResult {
  const lines = markdown.split('\n');
  const rows: { name: string; value: number }[] = [];
  const seen = new Set<string>();
  let armed = false;
  let bodyRows = 0;
  let allParsed = true;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length > MAX_EVIDENCE_LINE_CHARS) continue;
    if (HEADING_LINE_RE.test(line)) {
      if (PAGE_MARKER_LINE_RE.test(line.trim())) continue;
      armed = SITUATIONAL_HEADING_RE.test(line);
      continue;
    }
    if (!armed || !line.trimStart().startsWith('|')) continue;

    // The first pipe table under this heading: parsed or not, the heading is spent.
    armed = false;
    const header = splitCells(line);
    const next = lines[i + 1];
    if (header.length !== 2 || !/mod/i.test(header[1]) || next === undefined
      || next.length > MAX_EVIDENCE_LINE_CHARS || !SEPARATOR_ROW_RE.test(next.trim())) {
      continue;
    }
    i += 2;
    for (; i < lines.length; i++) {
      const row = lines[i];
      if (row.length > MAX_EVIDENCE_LINE_CHARS) {
        if (row.trimStart().startsWith('|')) { bodyRows++; allParsed = false; }
        break;
      }
      if (!row.trimStart().startsWith('|')) break;
      bodyRows++;
      const cells = splitCells(row);
      const name = cells[0] ?? '';
      const value = cells.length === 2 ? parseSignedInt(cells[1]) : undefined;
      if (name === '' || name.length > SITUATIONAL_NAME_MAX || value === undefined || value < -10 || value > 10) {
        allParsed = false;
        continue;
      }
      const key = dedupNameKey(name);
      if (seen.has(key) || rows.length >= MAX_SITUATIONAL_ROWS) continue;
      seen.add(key);
      rows.push({ name, value });
    }
    i--; // the line that ended the table is read again (it may be the next heading)
  }
  return { rows, complete: rows.length > 0 && allParsed, bodyRows };
}

// #362/#473: the slot and style names live in src/shared/data/fashion.ts (shared with the wizard grid).
export { FASHION_SLOTS, CORE_FASHION_STYLES };

const FASHION_CELL_MAX = 200;
const FASHION_PRICE_RE = /^(\d{1,3}(?:,\d{3})*|\d{1,7})[ \t]{0,3}eb[ \t]{0,3}\(([A-Za-z. ]{1,30})\)$/i;
const FASHION_AVAILABILITY: ReadonlyMap<string, string> = new Map([
  ['cheap', 'cheap'], ['everyday', 'everyday'], ['costly', 'costly'], ['premium', 'premium'], ['expensive', 'expensive'],
  ['v. expensive', 'very_expensive'], ['very expensive', 'very_expensive'], ['luxury', 'luxury'], ['super luxury', 'super_luxury'],
]);
/**
 * #476 AS3: the printed availability tier of a `<n>eb (<Tier>)` cost cell ("100eb (Premium)" -> 'premium'), else
 * undefined. SEC (CWE-1333): the cell is capped at FASHION_CELL_MAX before the anchored FASHION_PRICE_RE runs. Only the
 * tier is read; callers take the cost from parseCostEb (R-A4: parseFashionMatrix keeps its own match).
 */
export function tierFromCostCell(cell: string): string | undefined {
  const m = FASHION_PRICE_RE.exec(cell.slice(0, FASHION_CELL_MAX).trim());
  return m ? FASHION_AVAILABILITY.get(m[2].trim().toLowerCase().replace(/\s+/g, ' ')) : undefined;
}
const foldLetters = (v: string): string => v.toLowerCase().replace(/[^a-z]/g, '');
const FOLDED_STYLES = CORE_FASHION_STYLES.map(st => [st, foldLetters(st)] as const);
const FOLDED_SLOTS = FASHION_SLOTS.map(foldLetters);

function tableCells(line: string): string[] | undefined {
  const t = line.trim();
  if (!t.startsWith('|') || !t.endsWith('|') || t.length < 2) return undefined;
  return t.slice(1, -1).split('|').map(c => c.trim().slice(0, FASHION_CELL_MAX));
}

/** The one Core style a row label names ("Dusty Nomad Leathers Frayed..." -> Nomad Leathers), else undefined. */
function labelStyle(label: string): string | undefined {
  const f = foldLetters(label);
  const hits = FOLDED_STYLES.filter(([, k]) => f.includes(k));
  return hits.length === 1 ? hits[0][0] : undefined;
}

export interface FashionMatrixResult {
  rows: Record<string, unknown>[];
  /** True when at least one price table was found and every priced row resolved to a Core style with 9 prices. */
  complete: boolean;
}

/**
 * #362: fashion rows read in code from the style x slot price table, so the count no longer depends on how the LLM
 * reads the converted table. A table is one whose header holds the 9 FASHION_SLOTS. Docling splits a style name from
 * its price row (the style-name row empty, the descriptor-only row below it priced) or shifts a word across rows
 * (a descriptor word before "Bohemian ..."): a priced row takes the one Core style its own label names, else the style an empty row
 * just before it named. One row per style x slot (`name` "{Style} {Slot}", `category` slot, `style`, `cost`,
 * `availability` from the printed tier); the first table wins on a repeat. Not complete (the LLM pass runs as before)
 * when a priced row has no style, an unparsable cell, a cell count other than 9, or a repeat with another price.
 */
export function parseFashionMatrix(markdown: string): FashionMatrixResult {
  const lines = markdown.split('\n');
  const byName = new Map<string, Record<string, unknown>>();
  let found = false;
  let ok = true;
  for (let i = 0; i < lines.length; i++) {
    const header = tableCells(lines[i]);
    if (!header || header.length !== FASHION_SLOTS.length + 1) continue;
    if (!header.slice(1).every((c, j) => foldLetters(c) === FOLDED_SLOTS[j])) continue;
    found = true;
    let pending: string | undefined;
    for (i = i + 1; i < lines.length; i++) {
      const cells = tableCells(lines[i]);
      if (!cells) break;
      if (cells.every(c => /^[-: ]*$/.test(c))) continue;
      const [label, ...prices] = cells;
      const own = labelStyle(label);
      if (prices.every(c => c === '')) { pending = own; continue; }
      const style = own ?? pending;
      pending = undefined;
      if (!style || prices.length !== FASHION_SLOTS.length) { ok = false; continue; }
      prices.forEach((cell, j) => {
        const m = FASHION_PRICE_RE.exec(cell);
        const availability = m ? FASHION_AVAILABILITY.get(m[2].trim().toLowerCase().replace(/\s+/g, ' ')) : undefined;
        if (!m || !availability) { ok = false; return; }
        const slot = FASHION_SLOTS[j];
        const row = { name: `${style} ${slot}`, category: slot, style, cost: Number(m[1].replace(/,/g, '')), availability };
        const prev = byName.get(row.name);
        if (!prev) byName.set(row.name, row);
        else if (prev.cost !== row.cost || prev.availability !== row.availability) ok = false;
      });
    }
  }
  return { rows: [...byName.values()], complete: found && ok && byName.size > 0 };
}

// ── Fashion Trend table (#476, Core PDF p.329) ────────────────────────────────
/** R-S1: a line longer than this is skipped before it is split into cells. */
export const FASHION_TREND_LINE_MAX = 1024;
/** R-S1: the trend map holds at most this many styles; parsing stops once it is full. */
export const FASHION_TREND_MAX_ENTRIES = 100;
const FASHION_TREND_STYLE_MAX = 100;
const FASHION_TREND_MAX_WORDS = 20;
const isSeparatorCells = (cells: string[]): boolean => cells.every(c => /^[-: ]*$/.test(c)) && cells.some(c => c.includes('-'));

/**
 * #476: the Fashion Trend table (2 columns: style, then the style's descriptor words) as a map from the folded style
 * name (foldLetters) to its words. Header: exactly 2 cells, the first folding to contain `trend`, the second `style`,
 * followed by a separator row. Body rows until the first non-table line; a separator, a row of another width, a row
 * with an empty cell or a style over 100 chars is skipped. Words split on commas when the cell has one, else on
 * whitespace (hyphenated words stay whole), at most 20. The first entry for a style wins (the first table wins).
 * SEC (CWE-1333, R-S1): lines over FASHION_TREND_LINE_MAX are skipped before splitting, cells are capped at
 * FASHION_CELL_MAX by tableCells, only literal splits and single-class replaces run, and at most
 * FASHION_TREND_MAX_ENTRIES entries are kept. A Map, so a style name is never a plain-object key.
 */
export function parseFashionTrendTable(markdown: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const lines = markdown.split('\n');
  for (let i = 0; i + 1 < lines.length; i++) {
    if (lines[i].length > FASHION_TREND_LINE_MAX || lines[i + 1].length > FASHION_TREND_LINE_MAX) continue;
    const header = tableCells(lines[i]);
    if (!header || header.length !== 2) continue;
    if (!foldLetters(header[0]).includes('trend') || !foldLetters(header[1]).includes('style')) continue;
    const sep = tableCells(lines[i + 1]);
    if (!sep || !isSeparatorCells(sep)) continue;
    for (i = i + 2; i < lines.length; i++) {
      if (lines[i].length > FASHION_TREND_LINE_MAX) continue;
      const cells = tableCells(lines[i]);
      if (!cells) break;
      if (isSeparatorCells(cells) || cells.length !== 2) continue;
      const [style, words] = cells;
      if (style === '' || words === '' || style.length > FASHION_TREND_STYLE_MAX) continue;
      const key = foldLetters(style);
      if (key === '' || out.has(key)) continue;
      const list = (words.includes(',') ? words.split(',') : words.split(/\s+/))
        .map(w => w.trim()).filter(w => w !== '').slice(0, FASHION_TREND_MAX_WORDS);
      if (list.length === 0) continue;
      out.set(key, list);
      if (out.size >= FASHION_TREND_MAX_ENTRIES) return out;
    }
    i--; // the line that ended the table is read again (it may start another table)
  }
  return out;
}

/**
 * #476 (AS6): every fashion row whose folded `style` has a trend entry gets `style_descriptors` (a copy of the entry;
 * the printed table wins over the LLM). Other rows are returned as they are; the input rows are never mutated.
 */
export function applyFashionTrend(
  rows: readonly unknown[], trend: ReadonlyMap<string, readonly string[]>,
): { rows: unknown[]; applied: boolean } {
  let applied = false;
  const out = rows.map(row => {
    if (!isPlainObject(row) || typeof row.style !== 'string') return row;
    const entry = trend.get(foldLetters(row.style.slice(0, FASHION_CELL_MAX)));
    if (!entry) return row;
    applied = true;
    return { ...row, style_descriptors: [...entry] };
  });
  return { rows: out, applied };
}

// ── Weapon table cells (#475, Core PDF p.92-95, p.173, p.342-347) ─────────────
// SEC (CWE-1333): every cell is capped to WEAPON_CELL_MAX_CHARS before any regex; the patterns are anchored or
// literal-bounded, with no nested quantifiers. An unparsable cell leaves its field out (never a default, #252).

/** Upper bound on one weapon table cell before any parsing. */
export const WEAPON_CELL_MAX_CHARS = 300;
const capCell = (v: string): string => v.slice(0, WEAPON_CELL_MAX_CHARS);

/** Docling splits the fi/fl ligatures ("Rif l e", "Autofi re"); `f`, an optional space, `i`/`l`, a space, a letter. */
const LIGATURE_RE = /f ?([il]) (?=[a-z])/g;
/** Re-joins a Docling-split fi/fl ligature. Used only on weapon table name, magazine kind and alt-fire cells. */
export function repairLigatures(v: string): string {
  return capCell(v).replace(LIGATURE_RE, 'f$1');
}

const MAG_COUNT_RE = /^(\d{1,4})(?:\s{0,5}\(([^()]{1,30})\))?$/;
const MAG_NA_RE = /^n\/?a\s{0,5}\(([^()]{1,30})\)$/i;

/** Standard Magazine cell: `<count>`, `<count> (<kind>)` or `N/A (<kind>)`; anything else is `{}`. */
export function parseMagazineCell(v: string): { magazine?: number; kind?: string } {
  const cell = capCell(v).trim();
  const m = MAG_COUNT_RE.exec(cell);
  if (m) return m[2] !== undefined ? { magazine: Number(m[1]), kind: m[2].trim() } : { magazine: Number(m[1]) };
  const na = MAG_NA_RE.exec(cell);
  return na ? { kind: na[1].trim() } : {};
}

/** The magazine's ammunition kind as a WEAPON_AMMO_TYPES member: a pistol or rifle by its calibre (#597, p.342), a pistol
 *  without a size as a plain bullet; else the
 *  kind itself, singular, when it is an ammo type; else its last word, singular, when that is one; else undefined. */
export function ammoTypeFromKind(kind: string): AmmoType | undefined {
  const lower = repairLigatures(kind).toLowerCase().trim();
  const words = lower.split(/[^a-z0-9]+/);
  if (words.includes('pistol') || words.includes('rifle')) return calibreOf(words) ?? 'bullet';
  const asType = (w: string): AmmoType | undefined => {
    const single = w.endsWith('s') ? w.slice(0, -1) : w;
    return (AMMO_TYPES as readonly string[]).includes(single) ? single as AmmoType : undefined;
  };
  // The whole kind ("Slug", "Arrows"), else its last word ("Shotgun Shell" -> shell, "Heavy Slugs" -> slug).
  const last = words.filter(w => w !== '').pop();
  return asType(lower) ?? (last !== undefined ? asType(last) : undefined);
}

/** Weapon Skill cell -> the canonical RANGED_WEAPON_SKILLS spelling (case-insensitive), else undefined. */
export function parseWeaponSkillCell(v: string): string | undefined {
  const cell = capCell(v).trim().replace(/\s+/g, ' ').toLowerCase();
  return RANGED_WEAPON_SKILLS.find(k => k.toLowerCase() === cell);
}

/** Hands Required cell: exactly `1` or `2` ("varies by type" and anything else -> undefined). */
export function parseHandsCell(v: string): 1 | 2 | undefined {
  const cell = capCell(v).trim();
  return cell === '1' ? 1 : cell === '2' ? 2 : undefined;
}

/** Can be Concealed cell: YES -> true, NO -> false (case-insensitive), else undefined. */
export function parseConcealCell(v: string): boolean | undefined {
  const cell = capCell(v).trim();
  if (/^yes$/i.test(cell)) return true;
  if (/^no$/i.test(cell)) return false;
  return undefined;
}

const MELEE_CLASS_RE = /^(very heavy|heavy|medium|light) melee weapons?$/i;
/** Melee table class name cell ("Very Heavy Melee Weapon") -> MELEE_CLASSES member, else undefined. */
export function parseMeleeClassCell(v: string): MeleeClass | undefined {
  const m = MELEE_CLASS_RE.exec(capCell(v).trim().replace(/\s+/g, ' '));
  return m ? m[1].toLowerCase().replace(' ', '_') as MeleeClass : undefined;
}

/** The "Alt. Fire Modes & Special Features" label at the start of a cell. */
export const ALT_FIRE_LABEL_RE = /^alt\.?\s{0,3}fire modes/i;
const ALT_FIRE_PREFIX_RE = /^alt\.?\s{0,3}fire modes[^:]{0,40}:\s{0,5}/i;
const AUTOFIRE_RE = /autofire\s{0,3}\((\d{1,2})\)/i;
const SUPPRESSIVE_RE = /suppressive\s{1,3}fire/i;
const SHOTGUN_SHELL_RE = /shotgun\s{1,3}shells?/i;
const EXPLOSIVE_RE = /explosive/i;

/** Alt-fire line (label optional) -> structured flags; `None` or no known mode -> undefined. Autofire keeps 2-10. */
export function parseAltFire(v: string): WeaponAltFire | undefined {
  const text = repairLigatures(v).trim().replace(ALT_FIRE_PREFIX_RE, '').trim();
  if (text === '' || /^none$/i.test(text)) return undefined;
  const out: WeaponAltFire = {};
  const auto = AUTOFIRE_RE.exec(text);
  if (auto) {
    const n = Number(auto[1]);
    if (n >= 2 && n <= 10) out.autofire = n;
  }
  if (SUPPRESSIVE_RE.test(text)) out.suppressive_fire = true;
  if (SHOTGUN_SHELL_RE.test(text)) out.shotgun_shell = true;
  if (EXPLOSIVE_RE.test(text)) out.explosive = true;
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * #475 A7: the book prints some weapon rows more than once (and a later copy may carry the alt-fire line). Per
 * meaningItemKey the first copy gains every own field it lacks from the later copies; the later copies stay in the list
 * so the merge's dedupeTableRows still skips them (table counts unchanged). Pure: changed rows are new objects.
 */
export function mergeRepeatedWeaponRows(rows: readonly unknown[]): unknown[] {
  const out = rows.slice();
  const firstIndex = new Map<string, number>();
  rows.forEach((row, i) => {
    const key = meaningItemKey(row);
    if (key === undefined) return;
    const at = firstIndex.get(key);
    if (at === undefined) { firstIndex.set(key, i); return; }
    const first = out[at] as Record<string, unknown>;
    let filled: Record<string, unknown> | undefined;
    for (const k of Object.keys(row as object)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype' || Object.hasOwn(first, k)) continue;
      filled ??= { ...first };
      filled[k] = (row as Record<string, unknown>)[k];
    }
    if (filled) out[at] = filled;
  });
  return out;
}

// ── Exotic weapons: counterparts and printed quality (#475, Core PDF p.96, p.343, p.348-350) ─────────────
// An exotic works as the ordinary weapon its text names, except where its own text says otherwise, and is Average
// quality unless stated. SEC (CWE-1333): names are capped at MAX_METADATA_NAME_CHARS and text at
// EXOTIC_TEXT_MAX_CHARS before folding; the counterpart scan is indexOf over <= MAX_COUNTERPART_CANDIDATES keys for
// <= MAX_EXOTICS_RESOLVED rows. Keys live in a Map (never a plain object).

/** Cap and per-name length of the extraction metadata name lists (sourcebooks.ts EXTRACTION_CATEGORY_SCHEMA). */
export const MAX_METADATA_NAMES = 50;
export const MAX_METADATA_NAME_CHARS = 200;
/** At most this many ordinary rows are counterpart candidates per call (S2). */
export const MAX_COUNTERPART_CANDIDATES = 500;
/** At most this many exotics are resolved per call; the rest are listed unresolved with no fill (S3). */
export const MAX_EXOTICS_RESOLVED = 200;
/** An exotic's description + notes are read up to this many characters (before folding). */
export const EXOTIC_TEXT_MAX_CHARS = 4000;

/** Weapon facts only a printed table cell (or, for an exotic, its counterpart) may set; never the LLM (A8/S1). */
const LLM_WEAPON_FACT_KEYS = ['alt_fire', 'ammo_type', 'melee_class', 'counterpart', 'burns', 'no_critical_injury', 'exotic_rules'] as const;
/** Fields an exotic takes from its counterpart when it has none of its own (never quality; of alt_fire only the shells, in `withWeaponFacts`, #598). */
const COUNTERPART_FILL_KEYS = ['damage', 'skill', 'rof', 'magazine', 'ammo_type', 'hands', 'concealable', 'melee_class'] as const;

/** #475 A8/S1: an LLM or routed weapon row without the code-set facts (a new object; non-objects pass through). */
export function stripLlmWeaponFacts<T>(row: T): T {
  if (!isPlainObject(row)) return row;
  const out: Record<string, unknown> = { ...row };
  for (const k of LLM_WEAPON_FACT_KEYS) delete out[k];
  return out as T;
}

/** #476 (Core PDF p.191-192): vehicle fields only a printed vehicle table cell may set; never the LLM (AS9). */
export const VEHICLE_TABLE_FIELDS = ['sdp', 'combat_move', 'narrative_mph', 'narrative_kph', 'per_room', 'min_rooms'] as const;
/** #476 (Core PDF p.373): program fields only a printed Demon table may set. */
const PROGRAM_TABLE_FIELDS = ['demon_stats'] as const;

/**
 * #476 AS9: an LLM row without the fields only printed tables supply (a new object; non-objects and other categories
 * pass through). Vehicles lose VEHICLE_TABLE_FIELDS, programs `demon_stats`, and gear both sets: a gear row can route
 * to vehicles or programs, and GEAR_SCHEMA has none of these keys, so it would otherwise reject the whole row.
 */
export function stripLlmTableFacts<T>(category: string, row: T): T {
  if (!isPlainObject(row)) return row;
  const keys: readonly string[] = category === 'vehicles' ? VEHICLE_TABLE_FIELDS
    : category === 'programs' ? PROGRAM_TABLE_FIELDS
    : category === 'gear' ? [...VEHICLE_TABLE_FIELDS, ...PROGRAM_TABLE_FIELDS]
    : [];
  if (keys.length === 0) return row;
  const out: Record<string, unknown> = { ...row };
  for (const k of keys) delete out[k];
  return out as T;
}

// ── Vehicle table cells (#476, Core PDF p.191-192) ────────────────────────────
// SEC (CWE-1333): every cell is capped to VEHICLE_CELL_MAX_CHARS before any regex; the patterns are anchored, with
// bounded quantifiers and no nesting. An unparsable cell leaves its field out (never a default, #252).

/** Upper bound on one vehicle table cell before any parsing. */
export const VEHICLE_CELL_MAX_CHARS = 300;
const capVehicleCell = (v: string): string => v.slice(0, VEHICLE_CELL_MAX_CHARS).trim();
const inLimit = (n: number, l: { min: number; max: number }): number | undefined => (n >= l.min && n <= l.max ? n : undefined);
const SDP_CELL_RE = /^\d{1,4}$/;
const COMBAT_MOVE_RE = /^(\d{1,3})\s{0,3}MOVE$/i;
const NARRATIVE_SPEED_RE = /^(\d{1,5})\s{0,3}MPH\s{0,3}\/\s{0,3}(\d{1,5})\s{0,3}KPH$/i;
const SEATS_RE = /^\d{1,3}$/;
const SEATS_PER_ROOM_RE = /^(\d{1,3})\s{1,3}per\s{1,3}room$/i;
const PER_ROOM_RE = /\bper\s{1,3}room\b/i;

/** SDP cell: a bare 1-4 digit integer within VEHICLE_LIMITS.sdp, else undefined. */
export function parseSdpCell(cell: string): number | undefined {
  const v = capVehicleCell(cell);
  return SDP_CELL_RE.test(v) ? inLimit(Number(v), VEHICLE_LIMITS.sdp) : undefined;
}

/** Combat speed cell `<n> MOVE` within VEHICLE_LIMITS.combat_move, else undefined. */
export function parseCombatMoveCell(cell: string): number | undefined {
  const m = COMBAT_MOVE_RE.exec(capVehicleCell(cell));
  return m ? inLimit(Number(m[1]), VEHICLE_LIMITS.combat_move) : undefined;
}

/** Narrative speed cell `<n> MPH/ <n> KPH`, both within their limits, else undefined. */
export function parseNarrativeSpeedCell(cell: string): { mph: number; kph: number } | undefined {
  const m = NARRATIVE_SPEED_RE.exec(capVehicleCell(cell));
  if (!m) return undefined;
  const mph = inLimit(Number(m[1]), VEHICLE_LIMITS.narrative_mph);
  const kph = inLimit(Number(m[2]), VEHICLE_LIMITS.narrative_kph);
  return mph !== undefined && kph !== undefined ? { mph, kph } : undefined;
}

/** Seats cell: a bare integer, or `<n> per Room` (seats per room, AS8); anything else ({}), never a parseFloat. */
export function parseSeatsCell(cell: string): { seats?: number; per_room?: true } {
  const v = capVehicleCell(cell);
  if (SEATS_RE.test(v)) return { seats: Number(v) };
  const m = SEATS_PER_ROOM_RE.exec(v);
  return m ? { seats: Number(m[1]), per_room: true } : {};
}

/** True when the (capped) cost cell prices the vehicle per room. */
export function costCellPerRoom(cell: string): boolean {
  return PER_ROOM_RE.test(capVehicleCell(cell));
}

const ROOM_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const MIN_ROOMS_RE = /\(\s{0,3}minimum\s{1,3}(\d{1,2}|[a-z]{3,6})\s{1,3}rooms?\s{0,3}\)/i;

/** #587: the smallest number of rooms a per-room cost cell prints in brackets, as a word or a number; else undefined. */
export function parseMinRooms(cell: string): number | undefined {
  const v = capVehicleCell(cell);
  const word = PER_ROOM_RE.test(v) ? MIN_ROOMS_RE.exec(v)?.[1].toLowerCase() : undefined;
  if (word === undefined) return undefined;
  return inLimit(/^\d/.test(word) ? Number(word) : ROOM_WORDS.indexOf(word) + 1, VEHICLE_LIMITS.rooms);
}

/**
 * C1: a per-room cost cell (`<n>eb (<Tier>) per room (...)`) cut before the literal `per room` (indexOf, no regex),
 * so tierFromCostCell reads its printed tier; other cells pass through. Capped at VEHICLE_CELL_MAX_CHARS.
 */
export function vehicleTierCell(cell: string): string {
  const v = cell.slice(0, VEHICLE_CELL_MAX_CHARS);
  const at = v.toLowerCase().indexOf('per room');
  return at >= 0 ? v.slice(0, at).trimEnd() : v;
}

/** NFKC, lowercase, every non-letter/digit run -> one space, trimmed. Callers cap the input first. */
export function foldWords(v: string): string {
  return v.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * #475: finish the weapon rows after deriveFields and before Ajv.
 * 1. The LLM hints `counterpart_hint` (a string <= 200) and `deals_no_damage` (true only) are read and deleted. An
 *    exotic's non-dice damage with no digit ("special", "varies") is deleted; with a digit ("2d6+2") it is kept as
 *    printed, inherits no damage and is listed (A5).
 * 2. Candidates: melee/ranged rows with dice damage that pass the weapons guard, from `rows` first, then
 *    `candidates`, keyed by foldWords(name) (empty keys skipped, first key wins, at most MAX_COUNTERPART_CANDIDATES).
 * 3. Per exotic (at most MAX_EXOTICS_RESOLVED; the rest listed, no fill): the hint when its fold is a key, else the
 *    leftmost, then longest, key found as whole words (or plural `s`) in the capped description + notes (A6).
 * 4. On a hit only absent fields are filled (COUNTERPART_FILL_KEYS; damage not with deals_no_damage or own damage);
 *    `counterpart` is the candidate's name. Never alt_fire or quality.
 * 5. No hit, deals_no_damage or own non-dice damage: the name is listed (<= MAX_METADATA_NAMES, <= 200 chars).
 * 6. Exotic quality: a printed "excellent/poor quality" in the capped text wins, else a valid LLM value, else average.
 *    A non-exotic row loses any `quality` (AS6).
 * Pure: changed rows are new objects; non-objects pass through.
 */
export function finishWeaponRows(
  rows: readonly unknown[],
  candidates: readonly unknown[],
): { rows: unknown[]; derivedFields: string[]; unresolvedNames: string[] } {
  const byKey = new Map<string, Record<string, unknown>>();
  for (const c of [...rows, ...candidates]) {
    if (byKey.size >= MAX_COUNTERPART_CANDIDATES) break;
    if (!isPlainObject(c) || (c.type !== 'melee' && c.type !== 'ranged') || !isWeaponDamageDice(c.damage)) continue;
    // A candidate lends fields only when it passes the weapons guard itself (else it is no key).
    if (typeof c.name !== 'string' || !CATALOG_VALIDATORS.weapons(stripProtoKeys(c))) continue;
    const key = foldWords(c.name.slice(0, MAX_METADATA_NAME_CHARS));
    if (key !== '' && !byKey.has(key)) byKey.set(key, c);
  }

  const derived = new Set<string>();
  const unresolvedNames: string[] = [];
  const listUnresolved = (row: Record<string, unknown>): void => {
    if (unresolvedNames.length < MAX_METADATA_NAMES && typeof row.name === 'string') {
      unresolvedNames.push(row.name.slice(0, MAX_METADATA_NAME_CHARS));
    }
  };
  let exotics = 0;

  const out = rows.map(row => {
    if (!isPlainObject(row)) return row;
    const o: Record<string, unknown> = { ...row };
    const hint = typeof o.counterpart_hint === 'string' && o.counterpart_hint.length <= MAX_METADATA_NAME_CHARS
      ? o.counterpart_hint : undefined;
    const noDamage = o.deals_no_damage === true;
    delete o.counterpart_hint;
    delete o.deals_no_damage;
    // AS6: only an exotic carries quality; an ordinary row keeps none (an LLM value is dropped).
    if (o.type !== 'exotic') { delete o.quality; return o; }

    let ownDamage = false;
    if (typeof o.damage === 'string' && !isWeaponDamageDice(o.damage)) {
      if (/\d/.test(o.damage)) ownDamage = true;
      else delete o.damage;
    }

    const text = [o.description, o.notes].filter((v): v is string => typeof v === 'string').join(' ')
      .slice(0, EXOTIC_TEXT_MAX_CHARS);
    const folded = ' ' + foldWords(text) + ' ';

    exotics++;
    let match: Record<string, unknown> | undefined;
    if (exotics <= MAX_EXOTICS_RESOLVED) {
      const hintKey = hint !== undefined ? foldWords(hint) : '';
      match = hintKey !== '' ? byKey.get(hintKey) : undefined;
      if (match === undefined) {
        let best: { at: number; len: number; c: Record<string, unknown> } | undefined;
        for (const [key, c] of byKey) {
          const at1 = folded.indexOf(' ' + key + ' ');
          const at2 = folded.indexOf(' ' + key + 's ');
          const at = at1 < 0 ? at2 : at2 < 0 ? at1 : Math.min(at1, at2);
          if (at < 0) continue;
          if (best === undefined || at < best.at || (at === best.at && key.length > best.len)) best = { at, len: key.length, c };
        }
        match = best?.c;
      }
    }

    if (match !== undefined) {
      for (const k of COUNTERPART_FILL_KEYS) {
        if (o[k] !== undefined || !Object.hasOwn(match, k)) continue;
        if (k === 'damage' && (noDamage || ownDamage)) continue;
        o[k] = match[k];
      }
      o.counterpart = String(match.name).slice(0, MAX_METADATA_NAME_CHARS);
      derived.add('counterpart');
    }
    if (match === undefined || noDamage || ownDamage) listUnresolved(o);

    const printed = folded.includes(' excellent quality ') ? 'excellent'
      : folded.includes(' poor quality ') ? 'poor' : undefined;
    if (printed !== undefined) {
      if (o.quality !== printed) derived.add('quality');
      o.quality = printed;
    } else if (o.quality !== 'average') { // #598: only what is printed makes it another quality (Core PDF p.343)
      o.quality = 'average';
      derived.add('quality');
    }
    return o;
  });
  return { rows: out, derivedFields: [...derived], unresolvedNames };
}
