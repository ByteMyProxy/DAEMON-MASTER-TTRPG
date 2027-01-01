/**
 * #122: trading gear for what a Night Market has (FAQ p.8). Pure, server and UI. Everything counts at its full listed value and nobody takes a cut;
 * whether the trade is worth it is up to the host, whom the GM plays. The app reads the answer strictly and moves the items.
 */
import type { NightMarket } from './nightMarket.js';
import { ammoTypeText, isAmmoType } from '../data/ammoUnit.js';
import { isBoughtQuality, qualityName, type BoughtQuality } from '../data/weaponQuality.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { isValidUUID } from '../utils/uuid.js';

/** Invented caps. `offers`: what one market listens to, `shown`: goods the host is told about. */
export const BARTER_LIMITS = Object.freeze({ give: 20, goods: 4, offers: 20, line: 600, name: 300, shown: 150, quantity: 10_000 });

export const BARTER_ERRORS = Object.freeze({
  INVALID: 'Invalid trade',
  NO_MARKET: 'Gear is traded at a Night Market, and none is open',
  BROKEN: 'Nobody takes broken gear in trade',
  NO_ANSWER: 'The host did not answer. Nothing was traded; try again',
  UNCLEAR: 'The answer of the host was unclear. Nothing was traded; try again',
  BUSY: 'The host is still thinking about your last offer',
  ENOUGH: 'The host has heard enough offers for tonight',
  GONE: 'This offer is no longer open',
  CHANGED: 'What was offered has changed. Make the offer again',
});

/** `quality`: a weapon that is not of standard quality (#607). */
export interface Good { key: string; name: string; ammo_type?: string; quality?: BoughtQuality }
type GoodKey = Pick<Good, 'key' | 'ammo_type' | 'quality'>;
export interface Given { inventoryId: string; quantity: number }
export interface TradeOffer { give: Given[]; want: GoodKey }
export const DECISIONS = ['accept', 'counter', 'decline'] as const;
export interface HostAnswer { decision: typeof DECISIONS[number]; line: string; goods?: Good[] }
/** An offer with its answer, kept with the market: the only thing a trade is made from. `goods`: what the host would give instead. `offered`: what was given, by
 * name with its rounds, as the host saw it: a lot that is used up in part since is not what they agreed to. */
export interface Trade extends HostAnswer { id: string; give: Given[]; offered: string[]; want: Good; done?: true }

export const sameGood = (a: GoodKey, b: GoodKey): boolean => a.key === b.key && a.ammo_type === b.ammo_type && a.quality === b.quality;

/** As it is stored: without a price, which is the catalog's. */
export const bareGood = ({ key, name, ammo_type, quality }: Good): Good => ({ key, name, ...(ammo_type === undefined ? {} : { ammo_type }), ...(quality === undefined ? {} : { quality }) });

const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= BARTER_LIMITS.quantity;

/** A request body: null for anything that is no offer. */
export function readTradeOffer(body: unknown): TradeOffer | null {
  const raw = asObject(body);
  const [give, want] = [ownValue(raw, 'give'), asObject(ownValue(raw, 'want'))];
  if (!raw || Object.keys(raw).length !== 2 || !want || !Array.isArray(give) || give.length < 1 || give.length > BARTER_LIMITS.give) return null;
  const [key, ammo, quality] = [ownValue(want, 'key'), ownValue(want, 'ammo_type'), ownValue(want, 'quality')];
  if (typeof key !== 'string' || key === '' || key.length > 256 || Object.keys(want).some((k) => k !== 'key' && k !== 'ammo_type' && k !== 'quality')) return null;
  if (Object.hasOwn(want, 'ammo_type') && !isAmmoType(ammo)) return null;
  if (Object.hasOwn(want, 'quality') && !isBoughtQuality(quality)) return null;
  const items: Given[] = [];
  for (const g of give) {
    const o = asObject(g);
    const [id, quantity] = [ownValue(o, 'inventoryId'), ownValue(o, 'quantity')];
    if (!o || Object.keys(o).length !== 2 || typeof id !== 'string' || !isValidUUID(id) || !count(quantity) || items.some((i) => i.inventoryId === id)) return null;
    items.push({ inventoryId: id, quantity });
  }
  return { give: items, want: { key, ...(isAmmoType(ammo) ? { ammo_type: ammo } : {}), ...(isBoughtQuality(quality) ? { quality } : {}) } };
}

const signature = (t: TradeOffer): string => JSON.stringify([t.want.key, t.want.ammo_type ?? '', t.want.quality ?? '', t.give.map((g) => [g.inventoryId, g.quantity]).sort()]);
/** What the items are, in any order, short enough to be stored. */
export const offeredNames = (gave: readonly { name: string }[]): string[] => gave.map((w) => capCodePoints(w.name, BARTER_LIMITS.name)).sort();
export const sameItems = (trade: Pick<Trade, 'offered'>, names: readonly string[]): boolean => JSON.stringify(trade.offered) === JSON.stringify(names);
/** The answer this very offer got already: asking again changes nobody's mind. */
export const answered = (market: Pick<NightMarket, 'trades'>, offer: TradeOffer, names: readonly string[]): Trade | undefined =>
  market.trades?.find((t) => !t.done && signature(t) === signature(offer) && sameItems(t, names));

/** One line of plain text. The brackets go last: NFKC in `stripInvisible` makes them from their full-width forms. */
const plain = (raw: unknown, max: number): string => (typeof raw !== 'string' ? '' : capCodePoints(stripInvisible(raw.slice(0, max * 8).replace(/\s+/g, ' ')).replace(/[<>]/g, '').trim(), max).trim());

/** The host's answer as the model wrote it (untrusted); `goods` are numbers of the list it was shown. Null when anything is unclear: nothing is repaired. */
export function readHostAnswer(raw: unknown, shown: readonly Good[], want: GoodKey): HostAnswer | null {
  const o = asObject(raw);
  const decision = DECISIONS.find((d) => d === ownValue(o, 'decision'));
  const line = plain(ownValue(o, 'line'), BARTER_LIMITS.line);
  if (!decision || line === '') return null;
  if (decision !== 'counter') return { decision, line };
  const numbers = ownValue(o, 'goods');
  if (!Array.isArray(numbers) || numbers.length < 1 || numbers.length > BARTER_LIMITS.goods || new Set(numbers).size !== numbers.length) return null;
  const goods = numbers.map((n) => (typeof n === 'number' && Number.isInteger(n) ? shown[n - 1] : undefined));
  if (!goods.every((g): g is Good => g !== undefined)) return null;
  // What was asked for and nothing else is no other offer
  return goods.length === 1 && sameGood(goods[0], want) ? null : { decision, line, goods: goods.map(bareGood) };
}

export const goodName = (g: Omit<Good, 'key'>): string => (g.ammo_type === undefined ? qualityName(g.name, g.quality) : `${g.name} (${ammoTypeText(g.ammo_type)})`);
/** One sentence for the ledger, the sheet and the GM. */
export function tradeText(gave: readonly string[], got: readonly Omit<Good, 'key'>[]): string {
  const list = (names: readonly string[]): string => {
    const all = names.map((n) => capCodePoints(n, 60));
    return all.length > 2 ? `${all.slice(0, 2).join(', ')} and ${all.length - 2} more` : all.join(' and ');
  };
  return `${list(gave)} for ${list(got.map(goodName))}`;
}
