/**
 * #620: what a Night Market has on its shelves (Core Rulebook PDF p.339-340, FAQ p.7). Pure, server and UI. The tables come
 * from the catalog's economy rows, the goods from its other rows; an entry nothing in the catalog answers to stays as printed
 * and is the GM's to sell (#252).
 */
import type { Trade } from './barter.js';
import type { CatalogCategory, EconomyRow, MarketStockEntry, MarketStockRow, MarketTypeRow } from '../types/gamedata.js';
import { meaningNameKey } from '../types/gamedata.js';
import { hostsOf, makeCyberwareLookup, type CyberwareLookup } from '../data/cyberwareInstall.js';
import { rollD10, rollD6, type RngFn } from '../dice/index.js';
import { readFence, withoutFences } from '../utils/chatFence.js';
import { stripInvisible } from '../utils/displayText.js';
import { ownValue } from '../utils/rawObject.js';

export const NIGHT_MARKET_ERRORS = Object.freeze({
  NO_TABLES: 'The Night Market tables are not in the catalog: import the Core Rulebook first',
  NONE: 'No Night Market is open',
  NOT_ON_SHELVES: 'The Night Market does not have this',
  NOT_NEWEST: 'Only the Night Market in the newest message of the GM can be entered',
  NO_OFFER: 'This message leads to no Night Market',
  BEEN: 'You have already been to this Night Market',
  NO_WAY_IN: 'Nobody gets in without a friendly Fixer, an invitation or the password',
  NO_CHARACTER: 'This campaign has no character with an inventory. Assign the character again.',
});

/** The kinds of goods a Night Market has (p.339). */
export const MARKET_GOODS = 2;
/** Invented cap: a style of clothes is the longest entry. */
export const MARKET_ENTRY_ITEMS_MAX = 40;

/** `with`: brought along because an item of the entry needs it (p.339). */
export interface StockedItem { key: string; name: string; with?: true }
/** One d100 result. No `items`: the catalog has nothing for it. */
export interface ShelfEntry { roll: number; text: string; items: StockedItem[] }
/** `roll` of the d6, `count` of the d10. `note` is what the book says about these goods. */
export interface Shelf { goods: string; note: string; roll: number; count: number; entries: ShelfEntry[] }
/** `host`, `place` and the in-game `hours_left` are what the GM said (#121). */
export interface NightMarket { id: string; opened_at: string; host: string; place: string; hours_left: number; shelves: Shelf[]; /** #122: what the host was offered, with the answers. */ trades?: Trade[] }

type Row = Record<string, unknown>;
export type StockCatalog = Partial<Record<CatalogCategory, readonly unknown[]>>;

/** Where a printed name is looked for, in this order: the cyberaudio piece of the same name is not the handheld one. */
const NAMED_IN: readonly CatalogCategory[] = ['gear', 'programs', 'weapons', 'armor', 'ammunition', 'weapon-attachments', 'cyberware'];

export const stockKey = (category: string, name: string): string => `${category}:${name.toLowerCase()}`;

const letters = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const typeIs = (...types: string[]) => (r: Row): boolean => types.includes(text(r.type));
const optionOf = (type: string) => (r: Row): boolean => r.type === type && r.foundational !== true;

/** The groups of items the tables name in place of one item. */
const GROUPS: ReadonlyMap<string, { category: CatalogCategory; has: (r: Row) => boolean }> = new Map([
  ['programsorhardware', { category: 'programs' as const, has: (r: Row) => !typeIs('cyberdeck', 'demon')(r) }],
  ['streetdrugs', { category: 'gear' as const, has: (r: Row) => /^\W{0,4}Primary Effect\b/i.test(text(r.description)) }],
  ['externalcyberware', { category: 'cyberware' as const, has: typeIs('external') }],
  ['internalcyberware', { category: 'cyberware' as const, has: typeIs('internal') }],
  ['cybereyeoption', { category: 'cyberware' as const, has: optionOf('cyberoptics') }],
  ['cyberaudiooption', { category: 'cyberware' as const, has: optionOf('cyberaudio') }],
  ['neuralwareoption', { category: 'cyberware' as const, has: optionOf('neuralware') }],
  ['cyberlimboption', { category: 'cyberware' as const, has: optionOf('cyberlimbs') }],
  ['fashionware', { category: 'cyberware' as const, has: typeIs('fashionware') }],
  ['borgware', { category: 'cyberware' as const, has: typeIs('borgware') }],
  ['cyberware', { category: 'cyberware' as const, has: () => true }],
  ['ammunition', { category: 'ammunition' as const, has: () => true }],
  ['armor', { category: 'armor' as const, has: () => true }],
  ['weaponattachments', { category: 'weapon-attachments' as const, has: () => true }],
  ['exoticweapon', { category: 'weapons' as const, has: typeIs('exotic') }],
]);

const BAND_RE = /^(.{1,60}) of (?:(exactly) )?(\d{1,3}(?:,\d{3})?|\d{1,6}) ?eb(?: or (less|higher))?$/i;
const CHOICE_RE = /^(?:a single |any )?(.{1,60}) of GM['’]s choice$/i;
const PRICE_TAIL_RE = / \d{1,3}(?:,?\d{3})? ?eb(?: \([a-z ]{1,20}\))?$/i;
const QUALITY_RE = / \((?:Poor|Standard|Excellent) Quality\)$/i;

interface Found { category: CatalogCategory; row: Row }
/** Things that go on the shelf together: an item in all its Quality Ratings, or the clothes of one style. */
type Choice = Found[];

const rowsOf = (catalog: StockCatalog, category: CatalogCategory): Row[] => ((catalog[category] ?? []) as Row[]).filter((r) => text(r.name) !== '' && typeof r.cost === 'number');

/**
 * Every name the tables can print, to what it stands for: the first category that has it, then the fashion styles.
 * Built once per market, since an entry of an imported book can list dozens of names (CWE-407).
 */
export function nameIndex(catalog: StockCatalog): ReadonlyMap<string, Choice> {
  const index = new Map<string, Choice>();
  const add = (category: CatalogCategory, nameOf: (r: Row) => string): void => {
    const own = new Map<string, Choice>();
    for (const row of rowsOf(catalog, category)) {
      const key = meaningNameKey(nameOf(row));
      if (key === '' || index.has(key)) continue;
      const same = own.get(key);
      if (same) same.push({ category, row }); else own.set(key, [{ category, row }]);
    }
    for (const [key, choice] of own) index.set(key, choice);
  };
  for (const category of NAMED_IN) add(category, (r) => text(r.name).replace(QUALITY_RE, ''));
  add('fashion', (r) => text(r.style));
  return index;
}

function grouped(noun: string, catalog: StockCatalog, fits: (cost: number) => boolean): Choice[] | undefined {
  const group = GROUPS.get(letters(noun));
  return group && rowsOf(catalog, group.category).filter((r) => group.has(r) && fits(r.cost as number)).map((row) => [{ category: group.category, row }]);
}

/** Everything a printed entry can stand for; the market has one of them. Empty when the catalog has nothing for it. */
export function choicesFor(entry: string, catalog: StockCatalog, names: ReadonlyMap<string, Choice> = nameIndex(catalog)): Choice[] {
  const band = BAND_RE.exec(entry);
  if (band) {
    const eb = Number(band[3].replace(',', ''));
    const bound = (band[4] ?? '').toLowerCase();
    // A price without "exactly", "or less" or "or higher" is not a band anybody can read
    if ((band[2] === undefined) === (bound === '')) return [];
    return grouped(band[1], catalog, bound === 'less' ? (c) => c <= eb : bound === 'higher' ? (c) => c >= eb : (c) => c === eb) ?? [];
  }
  const choice = CHOICE_RE.exec(entry);
  if (choice) return grouped(choice[1], catalog, () => true) ?? [];
  const name = entry.replace(PRICE_TAIL_RE, '').trim();
  const whole = names.get(meaningNameKey(name));
  if (whole) return [whole];
  return name.split(/ or /i).map((part) => names.get(meaningNameKey(part))).filter((c): c is Choice => c !== undefined);
}

/** The foundations (and a chip's socket) a piece of cyberware is installed in, up to the body. */
function foundations(name: string, lookup: CyberwareLookup, rows: readonly Row[]): Row[] {
  const found = new Map<string, Row>();
  const open = [name];
  while (open.length > 0 && found.size < 10) {
    const rules = lookup(open.pop()!);
    if (!rules) continue;
    for (const host of [...hostsOf(lookup, rules.name), ...(rules.cross_slots ?? [])]) {
      const row = rows.find((r) => letters(text(r.name)) === letters(host));
      if (row && !found.has(letters(host))) { found.set(letters(host), row); open.push(text(row.name)); }
    }
  }
  return [...found.values()];
}

/** The two tables, whole or not at all. */
export function readMarketTables(rows: readonly EconomyRow[]): { type: MarketTypeRow; stock: MarketStockRow }[] | null {
  const types = rows.filter((r): r is MarketTypeRow => r.kind === 'market-type').sort((a, b) => a.roll - b.roll);
  const stocks = rows.filter((r): r is MarketStockRow => r.kind === 'market-stock');
  if (types.length !== 6 || types.some((t, i) => t.roll !== i + 1)) return null;
  const pairs = types.map((type) => ({ type, stock: stocks.find((s) => letters(s.goods) === letters(type.name)) }));
  return pairs.every((p): p is { type: MarketTypeRow; stock: MarketStockRow } => p.stock !== undefined) ? pairs : null;
}

const TRIES = 500;
/** Rolls until something new comes up. Gives up after `TRIES`, so that no dice can hang the server. */
function rollNew<T>(all: readonly T[], isNew: (t: T) => boolean, roll: () => { value: number; result: T | undefined }): { value: number; result: T } | undefined {
  if (!all.some(isNew)) return undefined;
  for (let i = 0; i < TRIES; i++) {
    const { value, result } = roll();
    if (result !== undefined && isNew(result)) return { value, result };
  }
  return undefined;
}

const d100 = (rng: RngFn): number => rng(1, 100);

/** Rolls the goods, how many entries each shelf has and which. `wished` item keys come first where an entry leaves a choice (#121). */
export function rollShelves(rows: readonly EconomyRow[], catalog: StockCatalog, rng: RngFn, wished: ReadonlySet<string> = new Set()): Shelf[] | null {
  const tables = readMarketTables(rows);
  if (!tables) return null;
  const cyberware = rowsOf(catalog, 'cyberware');
  const lookup = makeCyberwareLookup(cyberware);
  const names = nameIndex(catalog);
  const stocked = new Set<string>();
  const goods: { value: number; result: (typeof tables)[number] }[] = [];
  while (goods.length < MARKET_GOODS) {
    const next = rollNew(tables, (t) => !goods.some((g) => g.result === t), () => { const value = rollD6(rng); return { value, result: tables[value - 1] }; });
    if (!next) return null;
    goods.push(next);
  }

  const itemsFor = (entry: MarketStockEntry): StockedItem[] => {
    const key = (f: Found): string => stockKey(f.category, text(f.row.name));
    const all = choicesFor(entry.text, catalog, names);
    const fresh = all.filter((c) => c.some((f) => !stocked.has(key(f))));
    const open = fresh.length > 0 ? fresh : all;
    const wanted = open.filter((c) => c.some((f) => wished.has(key(f))));
    const from = wanted.length > 0 ? wanted : open;
    if (from.length === 0) return [];
    const chosen = from.length === 1 ? from[0] : from[rng(1, from.length) - 1];
    const items: StockedItem[] = chosen.map((f) => ({ key: key(f), name: text(f.row.name) }));
    for (const f of chosen) {
      if (f.category !== 'cyberware') continue;
      for (const host of foundations(text(f.row.name), lookup, cyberware)) {
        const hostKey = stockKey('cyberware', text(host.name));
        if (!items.some((i) => i.key === hostKey)) items.push({ key: hostKey, name: text(host.name), with: true });
      }
    }
    for (const i of items) stocked.add(i.key);
    return items.slice(0, MARKET_ENTRY_ITEMS_MAX);
  };

  return goods.map(({ value, result: { type, stock } }) => {
    const count = rollD10(rng);
    const entries: ShelfEntry[] = [];
    while (entries.length < count) {
      const next = rollNew(stock.entries, (e) => !entries.some((x) => x.text === e.text), () => {
        const roll = d100(rng);
        return { value: roll, result: stock.entries.find((e) => roll >= e.from && roll <= e.to) };
      });
      if (!next) break;
      entries.push({ roll: next.value, text: next.result.text, items: itemsFor(next.result) });
    }
    return { goods: type.name, note: type.description, roll: value, count, entries };
  });
}

/** The item keys that can be bought here (FAQ p.7: everything the market has, whatever its price). */
export function stockOf(market: Pick<NightMarket, 'shelves'>): ReadonlySet<string> {
  return new Set(market.shelves.flatMap((s) => s.entries.flatMap((e) => e.items.map((i) => i.key))));
}

/** What the GM reads. `gm_sells`: goods without a catalog row, theirs to describe and price as printed. */
export function nightMarketForGM(market: NightMarket) {
  const goods = market.shelves.map((s) => {
    const gm_sells = s.entries.filter((e) => e.items.length === 0).map((e) => e.text);
    return {
      goods: s.goods, note: s.note,
      for_sale: [...new Set(s.entries.flatMap((e) => (e.items.length > 3 ? [e.text] : e.items.map((i) => i.name))))],
      ...(gm_sells.length > 0 ? { gm_sells } : {}),
    };
  });
  return { host: market.host, place: market.place, hours_left: market.hours_left, goods };
}

/** #121: how a character gets into a market nobody advertises (p.338): a Fixer who vouches, an invitation, or an access code. */
export const WAYS_IN = ['contact', 'invitation', 'password'] as const;
export type WayIn = typeof WAYS_IN[number];
/** A Fixer contact or an invitation; whether the character knows the password is said in the GM's message. */
export interface MarketWay { by: Exclude<WayIn, 'password'>; id: string; name: string }
/** The market the GM's message leads to. */
export interface MarketOffer { host: string; place: string; hours: number; password?: true }
/** World state `night_market_done`: the message whose market was entered last. */
export interface MarketDone { message_id: string; at: string }

const FENCE = 'NIGHT_MARKET';
/** "A few hours, then vanish" (p.338); the caps are invented. */
export const MARKET_OFFER_LIMITS = { text: 100, hours: 72 } as const;

function offerText(block: object, key: string): string | null {
  const raw = ownValue(block, key);
  if (typeof raw !== 'string' || raw.length > 500) return null;
  const clean = stripInvisible(raw.replace(/\s/g, ' ')).replace(/ {2,}/g, ' ').trim();
  return clean === '' || /[<>]/.test(clean) || [...clean].length > MARKET_OFFER_LIMITS.text ? null : clean;
}

/** The first valid `NIGHT_MARKET` fence of a message, null without one. Its text is untrusted. */
export const readMarketOffer = (message: string): MarketOffer | null => readFence(message, FENCE, (block) => {
  const [host, place, hours] = [offerText(block, 'host'), offerText(block, 'place'), ownValue(block, 'hours')];
  if (host === null || place === null || typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > MARKET_OFFER_LIMITS.hours) return null;
  return { host, place, hours, ...(ownValue(block, 'password') === true ? { password: true as const } : {}) };
});
export const withoutMarketOffers = (message: string): string => withoutFences(message, FENCE);

/** A Fixer on good terms with the character. */
export const isMarketContact = (npc: { role: string | null; relationship: string }): boolean =>
  npc.role === 'Fixer' && (npc.relationship === 'friendly' || npc.relationship === 'allied');
/** Not every invitation leads to a Night Market. */
export const isInvitation = (name: string): boolean => /\bnight\s?markets?\b/i.test(name) && /\binvit(?:e|ation)s?\b/i.test(name);

/** Whether this message's market is behind the character; a deleted session can make an old message the newest again. */
export const marketPast = (done: MarketDone | undefined, message: { id: string; created_at: string }): boolean =>
  done !== undefined && (done.message_id === message.id || Date.parse(message.created_at) <= Date.parse(done.at));

/** The market after some in-game hours, undefined once it has packed up. */
export const marketAfterHours = (market: NightMarket, hours: number): NightMarket | undefined =>
  (market.hours_left > hours ? { ...market, hours_left: market.hours_left - hours } : undefined);
