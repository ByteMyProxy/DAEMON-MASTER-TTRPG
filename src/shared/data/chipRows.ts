/**
 * Chipware rows of the cyberware catalog (#547, Core Rulebook PDF p.113, p.360-361): every chip needs a Chipware Socket,
 * also when an import left that out, and a chip the book prices twice (dearer for a Skill with (x2) cost) is two rows.
 * Pure and idempotent; used by the extractor (new files) and by the catalog load (files written before). Prices are only
 * ever read from the book's or the row's own text (#252).
 */
import { meaningNameKey } from '../types/gamedata.js';

type Row = Record<string, unknown>;

export const CHIP_SOCKET = 'Chipware Socket';
/** The note of the dearer row, in place of the printed text about both prices. */
export const X2_NOTE = 'For a Skill with (x2) cost.';

const SOCKET_KEY = meaningNameKey(CHIP_SOCKET);
const CORE_CHIP_KEYS: ReadonlySet<string> = new Set(
  ['Chemical Analyzer', 'Memory Chip', 'Olfactory Boost', 'Pain Editor', 'Skill Chip', 'Tactile Boost'].map(meaningNameKey),
);

const TEXT_MAX = 2000;
const LINE_MAX = 4000;
const MAX_TIERS = 20;
const X2 = '(x2)';
/** A printed price: digits, thousands commas allowed, then `eb`. */
const PRICE = String.raw`(\d{1,3}(?:,\d{3})+|\d{1,6})\s?eb\b`;
/** Two prices joined by "or", each may have its price category in brackets, e.g. `7eb (A) or 9eb (B)`. */
const EITHER_RE = new RegExp(String.raw`(?<![\d,.])${PRICE}(?: ?\([^()|]{1,30}\))? or ${PRICE}`, 'i');
/** The first price after "(x2)" in the same sentence, e.g. `with (x2): 9eb`. */
const NAMED_RE = new RegExp(String.raw`\(x2\)[^.;|\d]{0,40}(?<![\d,.])${PRICE}`, 'i');

const ANY_PRICE_RE = new RegExp(String.raw`(?<![\d,.])${PRICE}`, 'gi');

const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v.slice(0, TEXT_MAX) : '');
const price = (s: string): number => Number(s.replace(/,/g, ''));

/** A Core chip by name, its dearer (x2) row included. */
const isCoreChip = (name: string): boolean => CORE_CHIP_KEYS.has(meaningNameKey(name.slice(0, 200).replace(/ ?\(x2[^()]{0,40}\)$/i, '')));

function isChipRow(v: unknown): v is Row & { name: string } {
  if (!isRow(v) || typeof v.name !== 'string' || v.type !== 'neuralware') return false;
  if (v.foundational === true || v.chipware_socket === true) return false;
  return !/\bsocket\b/i.test(v.name)
    && (v.chipware === true || isCoreChip(v.name) || /^\s{0,10}chipware\b/i.test(text(v.description)));
}

const isSocketRow = (v: unknown): v is Row => isRow(v) && typeof v.name === 'string' && v.type === 'neuralware' && meaningNameKey(v.name) === SOCKET_KEY;

/**
 * Each chip is marked as one and needs a Chipware Socket: always for the Core chips, else unless the row names another
 * requirement. The socket itself is marked too, since that mark is what limits it to one chip.
 */
export function requireSockets(rows: readonly unknown[]): unknown[] {
  return rows.map((row) => {
    if (isSocketRow(row)) return row.chipware_socket === true ? row : { ...row, chipware_socket: true };
    if (!isChipRow(row)) return row;
    const own = typeof row.requires === 'string' && row.requires.trim() !== '' && !isCoreChip(row.name);
    const requires = own ? row.requires : CHIP_SOCKET;
    return row.chipware === true && row.requires === requires ? row : { ...row, chipware: true, requires };
  });
}

/** The price for a Skill with (x2) cost in one printed text that also names the chip's own price, or undefined. */
function dearerPrice(printed: string, own: number): number | undefined {
  if (!printed.toLowerCase().includes(X2)) return undefined;
  const either = EITHER_RE.exec(printed);
  if (either && [either[1], either[2]].some((p) => price(p) === own)) return Math.max(price(either[1]), price(either[2]));
  if (![...printed.matchAll(ANY_PRICE_RE)].some((m) => price(m[1]) === own)) return undefined;
  const named = NAMED_RE.exec(printed);
  return named ? price(named[1]) : undefined;
}

/** `meaningNameKey(name)` -> the dearer price, from table rows with two prices in one cell. */
export function chipPriceTiers(markdown: string): Map<string, number> {
  const tiers = new Map<string, number>();
  for (const line of markdown.split('\n')) {
    if (tiers.size >= MAX_TIERS) break;
    if (line.length > LINE_MAX || !line.startsWith('|') || !line.toLowerCase().includes(X2)) continue;
    const cells = line.split('|').map((c) => c.trim());
    const name = cells[1] ?? '';
    const cell = cells.slice(2).find((c) => c.length <= 100 && EITHER_RE.test(c));
    if (name === '' || name.length > 200 || cell === undefined) continue;
    const both = EITHER_RE.exec(cell)!;
    const key = meaningNameKey(name);
    if (key !== '' && !tiers.has(key)) tiers.set(key, Math.max(price(both[1]), price(both[2])));
  }
  return tiers;
}

/** A chip with a second, dearer price gets a row of its own for it, `<name> (x2)`, right after it. */
export function splitChipTiers(rows: readonly unknown[], tiers: ReadonlyMap<string, number> = new Map()): unknown[] {
  const x2Names = rows.flatMap((r) => (isRow(r) && typeof r.name === 'string' && /x2/i.test(r.name) ? [r.name.toLowerCase()] : []));
  const done = new Set<string>();
  return rows.flatMap((row) => {
    if (!isChipRow(row) || typeof row.cost !== 'number') return [row];
    const own = row.name.toLowerCase();
    if (own.includes('x2') || row.name.length > 190) return [row];
    const cost = tiers.get(meaningNameKey(row.name)) ?? dearerPrice(text(row.notes), row.cost) ?? dearerPrice(text(row.description), row.cost);
    if (cost === undefined || !Number.isFinite(cost) || !(cost > row.cost)) return [row];
    if (done.has(own) || x2Names.some((n) => n.startsWith(own))) return [row];
    done.add(own);
    const { availability: _tier, ...rest } = row;
    return [row, { ...rest, name: `${row.name} ${X2}`, cost, notes: X2_NOTE }];
  });
}

/** A Skill Chip is listed, but not its dearer row, and its text does not say the price either: read the book again. */
export function lacksChipTier(rows: readonly unknown[]): boolean {
  const chips = rows.filter((r) => isRow(r) && typeof r.name === 'string' && /^skill chip\b/i.test(r.name));
  return chips.length > 0 && splitChipTiers(chips).length < 2;
}
