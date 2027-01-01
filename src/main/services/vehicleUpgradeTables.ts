/**
 * #592: deterministic parser of the Nomad tables of the Core Rulebook: the Family Motorpool (PDF p.163) and the vehicle upgrades
 * (p.164-166). No LLM and no book data here. Each of the two is read whole or not at all (#252): an upgrade that is missing would
 * change what the others need. `tables` have their lines as printed, `headings` the line before each.
 */
import { CATALOG_VALIDATORS, ECONOMY_LIMITS } from '../../shared/data/catalogGuards.js';
import { marketPriceOf } from '../../shared/data/priceCategory.js';
import { PRICE_CATEGORIES, type MotorpoolRow, type PriceCategory, type UpgradeClass, type UpgradeRepeat, type UpgradeRequirement, type VehicleUpgradeRow } from '../../shared/types/gamedata.js';
import { MAX_EVIDENCE_LINE_CHARS, SEPARATOR_ROW_RE, splitCells } from './extractorRules.js';

const letters = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const wordList = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w !== '');

export const MOTORPOOL_COUNT = 4;
export const VEHICLE_UPGRADE_COUNT = 19;
const MAX_TABLE_LINES = 32;

function bodyOf(table: readonly string[], header: string): string[][] | undefined {
  if (table.length < 3 || table.length > MAX_TABLE_LINES || table.some((l) => l.length > MAX_EVIDENCE_LINE_CHARS) || !SEPARATOR_ROW_RE.test(table[1].trim())) return undefined;
  const [head, , ...body] = table.map((l) => splitCells(l).map((c) => c.replace(/\s+/g, ' ').trim()));
  return head.map(letters).join('|') === header && body.every((cells) => cells.length === head.length) ? body : undefined;
}

const BAND_RE = /^(\d{1,2}) to (\d{1,2})$/;
export function motorpoolRows(tables: readonly (readonly string[])[]): MotorpoolRow[] {
  for (const table of tables) {
    const body = bodyOf(table, 'rank|familyvehicle');
    if (!body) continue;
    const rows = body.map(([ranks, names]) => {
      const [from, to] = (BAND_RE.exec(ranks) ?? []).slice(1).map(Number);
      return { name: `Family Motorpool, Moto Rank ${from}-${to}`, kind: 'motorpool' as const, from, to, vehicles: names.split(',').map((n) => n.trim()).filter((n) => n !== '') };
    });
    if (rows.every((r, i) => CATALOG_VALIDATORS.economy(r) && r.from === (i === 0 ? 1 : rows[i - 1].to + 1)) && rows.at(-1)?.to === 10) return rows;
  }
  return [];
}

/** How a heading or a sentence can call a class of vehicles. Two words before one. */
const CLASS_WORDS: readonly (readonly [RegExp, UpgradeClass])[] = [
  [/^av 4s?$/, 'av4'], [/^cabin cruisers?$/, 'cabin_cruiser'],
  [/^land$/, 'land'], [/^sea$/, 'sea'], [/^air$/, 'air'],
  [/^bikes?$/, 'bike'], [/^jetski(?:e?s)?$/, 'jetski'], [/^gyrocopters?$/, 'gyrocopter'], [/^groundcar(?:d?s)?$/, 'groundcar'], [/^aerozeps?$/, 'aerozep'], [/^yachts?$/, 'yacht'],
];
const FILLER: ReadonlySet<string> = new Set(['all', 'and', 'vehicle', 'vehicles']);

/** The classes a list names, in its order; undefined when a word of it is none. */
function classesIn(text: string): UpgradeClass[] | undefined {
  const words = wordList(text);
  const found: UpgradeClass[] = [];
  for (let i = 0; i < words.length; i++) {
    if (FILLER.has(words[i])) continue;
    const two = CLASS_WORDS.find(([re]) => i + 1 < words.length && re.test(`${words[i]} ${words[i + 1]}`));
    const hit = two ?? CLASS_WORDS.find(([re]) => re.test(words[i]));
    if (!hit) return undefined;
    if (two) i++;
    if (!found.includes(hit[1])) found.push(hit[1]);
  }
  return found;
}

/** `All land and sea vehicles except bikes`. */
function readHeading(line: string): { fits: UpgradeClass[]; except?: UpgradeClass[] } | undefined {
  if (!line.startsWith('#') || line.length > 200) return undefined;
  const parts = line.toLowerCase().split(/\bexcept\b/);
  const [fits, except] = [classesIn(parts[0]), parts.length === 2 ? classesIn(parts[1]) : []];
  if (parts.length > 2 || !fits || !except || (parts.length === 2 && except.length === 0)) return undefined;
  if (fits.length === 0 && !wordList(parts[0]).includes('all')) return undefined;
  return { fits: fits.length > 0 ? fits : ['all'], ...(except.length > 0 ? { except } : {}) };
}

const CATEGORY = `(${[...PRICE_CATEGORIES].sort((a, b) => b.length - a.length).map((c) => c.replace('_', ' ')).join('|')})`;
const PRICE_RE = new RegExp(`\\bopen market, at ${CATEGORY} for those attainable at Moto Rank 1, and at ${CATEGORY} for those not attainable at Rank 1\\b`, 'i');
const categoryOf = (text: string | undefined): PriceCategory | undefined => PRICE_CATEGORIES.find((c) => c.replace('_', ' ') === text?.toLowerCase());

const SECTION = '[^.:]{1,120}';
const REQUIRES_RE = new RegExp(`\\bRequires (?:an? )?([A-Za-z][A-Za-z0-9 -]{0,59}?)(?: on (${SECTION}))? ?\\.`);
const ONLY_RE = new RegExp(`\\bMultiple upgrades can only be installed on (${SECTION}?) that already have the ([A-Za-z][A-Za-z0-9 -]{0,59}?) Upgrade installed\\b`);
const EXCEPT_RE = new RegExp(`\\bThis upgrade can be taken multiple times (?:for|with) all vehicles except:? (${SECTION})\\.`);
const MANY_RE = /\bMultiple upgrades can be installed\b|\bEach additional upgrade adds\b|\bMultiple upgrades increase\b/;
const TWICE_RE = /\bIf upgraded a second time\b/;
/** Words that speak of more than one; without a pattern above nobody knows what they say. */
const SEVERAL_RE = /\bmultiple (?:upgrades|times)\b|\badditional upgrades?\b|\bsecond time\b|\btwice\b/i;

/** How often it can be had; undefined: once, null: not read. */
function readRepeat(text: string): UpgradeRepeat | undefined | null {
  const only = ONLY_RE.exec(text);
  if (only) {
    const classes = classesIn(only[1]);
    // "... and Groundcars that already have": the condition is the last one's
    return classes && classes.length > 0 ? { only: classes.map((c, i) => ({ class: c, ...(i === classes.length - 1 ? { with: only[2] } : {}) })) } : null;
  }
  const but = EXCEPT_RE.exec(text);
  if (but) {
    const except = classesIn(but[1]);
    return except && except.length > 0 ? { except } : null;
  }
  if (MANY_RE.test(text)) return {};
  if (TWICE_RE.test(text)) return { max: 2 };
  return SEVERAL_RE.test(text) ? null : undefined;
}

/** What has to be on the vehicle before; `on`: only for these vehicles. undefined: nothing, null: not read. */
function readRequires(text: string): UpgradeRequirement | undefined | null {
  const found = REQUIRES_RE.exec(text);
  if (!found) return /\bRequires\b/i.test(text) ? null : undefined;
  const on = found[2]?.split(/,| and /).map((n) => n.trim()).filter((n) => n !== '');
  return { upgrade: found[1].trim(), ...(on ? { on } : {}) };
}

export function vehicleUpgradeTableRows(lines: readonly string[], tables: readonly (readonly string[])[], headings: readonly string[]): VehicleUpgradeRow[] {
  const priced = lines.find((l) => l.length <= MAX_EVIDENCE_LINE_CHARS && PRICE_RE.test(l));
  const [early, late] = (PRICE_RE.exec(priced ?? '') ?? []).slice(1).map(categoryOf);
  if (!early || !late) return [];
  const rows: VehicleUpgradeRow[] = [];
  for (let t = 0; t < tables.length; t++) {
    const body = bodyOf(tables[t], 'rankrequired|upgrade');
    if (!body) continue;
    const classes = readHeading(headings[t]);
    if (!classes) return [];
    for (const [rankCell, cell] of body) {
      const colon = cell.indexOf(':');
      const [name, description] = [cell.slice(0, Math.max(0, colon)).trim(), cell.slice(colon + 1).trim()];
      const [requires, repeat] = [readRequires(description), readRepeat(description)];
      if (requires === null || repeat === null || rows.length >= ECONOMY_LIMITS.entriesMax) return [];
      const rank = /^\d{1,2}$/.test(rankCell) ? Number(rankCell) : NaN;
      const availability = rank === 1 ? early : late;
      const row: VehicleUpgradeRow = {
        name, kind: 'vehicle-upgrade', rank, ...classes, ...(requires ? { requires } : {}), ...(repeat ? { repeat } : {}),
        cost: marketPriceOf(availability), availability, description,
      };
      if (!CATALOG_VALIDATORS.economy(row)) return [];
      rows.push(row);
    }
  }
  const names = new Set(rows.map((r) => letters(r.name)));
  const known = rows.every((r) => (r.requires === undefined || names.has(letters(r.requires.upgrade))) && (r.repeat?.only ?? []).every((o) => o.with === undefined || names.has(letters(o.with))));
  return known && names.size === rows.length ? rows : [];
}
