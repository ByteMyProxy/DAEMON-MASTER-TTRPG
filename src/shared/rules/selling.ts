/**
 * #621: selling gear (Core Rulebook PDF p.386, p.184, FAQ p.7-8). Pure, server and UI. A working item sells for its listed cost, and
 * it is a Fixer who buys it: directly, after an opposed COOL + Trading check, or on consignment for a fee. What the Fixer takes is the
 * GM's; the app holds it to what the rows of the player's import allow. Trading gear for gear is barter (#122).
 */
import { isDeviceBroken } from '../combat/stasis.js';
import { isDropped } from '../combat/aimedShot.js';
import type { EconomyRow, ServiceRow } from '../types/gamedata.js';
import { ammoHoldingText, ammoRoundsPerPurchase, isLotRounds } from '../data/ammoUnit.js';
import { validCost } from '../data/catalogGuards.js';
import { repairCost } from '../data/itemRepair.js';
import { fittedOn } from '../data/attachments.js';
import { isLoose, type AmmoRow } from '../data/magazine.js';
import { chipSkillOf } from '../data/skillChip.js';
import { boughtQuality, qualityName } from '../data/weaponQuality.js';
import { storedSdp } from '../data/vehicleState.js';
import { craftPrice, roomsName, roomsOf } from '../data/vehicles.js';
import { readCyberwareCondition } from '../data/cyberwareCondition.js';
import { shieldRowHp } from '../data/shields.js';
import { isFamily, onVehicle, upgradesOn, type UpgradeItem } from '../data/vehicleUpgrades.js';
import { mountOf } from '../data/vehicleWeapons.js';
import { keptByWearing } from '../data/wornHosts.js';
import { deckPlace, deckSide } from '../netrunning/deck.js';
import { readFence, withoutFences } from '../utils/chatFence.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { asObject, ownValue, parseJsonObject } from '../utils/rawObject.js';
import { isValidUUID } from '../utils/uuid.js';
import { operatorReached } from './market.js';
import { services } from './services.js';

export const SALE_ROUTES = ['direct', 'consignment', 'discard'] as const;
export type SaleRoute = typeof SALE_ROUTES[number];

/** Invented caps: the hours a Fixer spends on a sale, in quarters, and what the GM can say an unlisted item is worth. */
export const SALE_LIMITS = Object.freeze({ hours: 24, value: 1_000_000, quantity: 10_000 });

export const SALE_ERRORS = Object.freeze({
  INVALID: 'Invalid sale',
  NO_CAMPAIGN: 'Gear is sold to a Fixer or through one, so the character has to be in a campaign',
  BROKEN: 'This is broken, so nobody pays for it',
  NO_PRICE: 'The catalog has no price for this: the GM has to say what it is worth',
  WORTHLESS: 'This is worth nothing on the market',
  QUANTITY: 'The character does not have that many',
  PRICED: 'The catalog has a price for this, so the GM sets none',
  NO_TABLE: 'What a Fixer takes is not in the catalog: import the Core Rulebook first',
  NO_RANK: 'The Operator rank of this Fixer is not entered yet',
  CUT: 'The cut is outside what a Fixer of this rank takes',
  RATE: 'This hourly rate is not in the catalog',
  FEE: 'The fee is higher than what the item sells for',
});

/** What a row is worth: the listed cost, whatever was paid for it; null when nothing says. */
export interface SaleRow { item_name: string; item_category: string; item_data: string; purchase_price: number | null; quantity: number }
export function listPrice(row: SaleRow, catalogItem: Record<string, unknown> | null): number | null {
  const data = parseJsonObject(row.item_data);
  if (row.item_category !== 'ammunition') {
    const craft = row.item_category === 'vehicles' ? craftPrice(data, catalogItem) : undefined; // #587
    const each = craft !== undefined ? craft : repairCost({ ...row, item_data: data }, catalogItem);
    return each === null ? null : each * row.quantity;
  }
  // #553: an opened lot is worth the rounds that are left
  const [rounds, cost] = [ownValue(data, 'rounds_per_unit'), ownValue(catalogItem, 'cost')];
  const lot = catalogItem && ammoRoundsPerPurchase(catalogItem, ownValue(data, 'ammo_type'));
  if (lot && isLotRounds(rounds) && validCost(cost)) return Math.floor((cost * Math.min(rounds, lot)) / lot) * row.quantity;
  return row.purchase_price === null ? null : row.purchase_price * row.quantity;
}

/** A row by name, with how many or how many rounds it is, and what a Skill Chip was made for. */
export function saleName(row: Pick<SaleRow, 'item_name' | 'item_data' | 'quantity'>): string {
  const data = parseJsonObject(row.item_data);
  const what = ammoHoldingText(data, row.quantity) ?? chipSkillOf(data);
  const name = roomsName(qualityName(row.item_name, boughtQuality(data)), roomsOf(data)); // #607, #587
  const sdp = storedSdp(data); // #588: what a damaged vehicle has left
  if (sdp !== null) return `${name} (${sdp} SDP left)`;
  return what ? `${name} (${what})` : row.quantity > 1 ? `${row.quantity}× ${name}` : name;
}
/** #592: what leaves with a row: a vehicle goes with its upgrades. */
const goesAlong = <T extends UpgradeItem>(row: T, rows: readonly T[]): T[] => (row.item_category === 'vehicles' ? upgradesOn(row.id, rows) : []);
export function saleTitle(row: Parameters<typeof saleName>[0] & UpgradeItem, rows: readonly UpgradeItem[]): string {
  const n = goesAlong<UpgradeItem>(row, rows).length;
  return n === 0 ? saleName(row) : `${saleName(row)} with ${n === 1 ? '1 upgrade' : `${n} upgrades`}`;
}
/** The price of a row with everything that goes along, each at its own; null: something in it has none. */
export const salePrice = <T extends UpgradeItem>(row: T, rows: readonly T[], priceOf: (row: T) => number | null): number | null =>
  [row, ...goesAlong(row, rows)].map(priceOf).reduce((sum, p) => (sum === null || p === null ? null : sum + p), 0);
/** Ammunition is counted in lots: the rounds of one, null for anything that is counted by the piece. */
export function lotSize(row: Pick<SaleRow, 'item_category' | 'item_data'>): number | null {
  const rounds = row.item_category === 'ammunition' ? ownValue(parseJsonObject(row.item_data), 'rounds_per_unit') : null;
  return isLotRounds(rounds) && rounds > 1 ? rounds : null;
}

/** Destroyed cyberware (PDF p.227) and a shield without HP (PDF p.184) or a vehicle without SDP (PDF p.192) do not work any more. */
export function isBroken(row: Pick<SaleRow, 'item_category' | 'item_data'>): boolean {
  if (row.item_category === 'cyberware') return readCyberwareCondition(row.item_data).destroyed;
  if (row.item_category === 'vehicles') return storedSdp(row.item_data) === 0; // #588
  return isDeviceBroken(row.item_data) || (shieldRowHp(row)?.destroyed ?? false);
}

/** Whether a row can leave the inventory as it is: nothing loaded, fitted to a weapon (#604), held by an implant or the mount of a vehicle (#594), on the ground, installed or in something worn (#609), no built-in deck. The server checks the rest. */
export const canLeave = <T extends AmmoRow & { equipped: number; slot?: string | null }>(row: T, rows: readonly T[]): boolean =>
  !isFamily(row.item_data) && onVehicle(row, rows) === null && keptByWearing(row, rows) === null && deckSide(row) === null && deckPlace(row, rows) === null && isLoose(row, rows) && fittedOn(row, rows) === null && mountOf(row, rows) === null && !isDropped(parseJsonObject(row.item_data)) && !(row.item_category === 'cyberware' && row.equipped === 1);

/** The least and the most a Fixer of this rank takes when they win, in percent: what the Haggle rows of the ranks reached say. */
export function cutRange(rank: number, rows: readonly EconomyRow[]): [number, number] | null {
  const percents = operatorReached(rank, rows).flatMap((r) => r.haggle_percent ?? []);
  return percents.length > 0 ? [Math.min(...percents), Math.max(...percents)] : null;
}
export const cutText = ([low, high]: readonly [number, number]): string => (low === high ? `${low}%` : `${low}% to ${high}%`);

/** What an hour of a Fixer costs on consignment, the cheapest first: FAQ p.8 counts them as professional services. */
export const consignmentRates = (rows: readonly EconomyRow[]): ServiceRow[] =>
  services(rows).filter((r) => r.per === 'hour' && /^Professional Services\b/i.test(r.name)).sort((a, b) => a.cost - b.cost);

/** For the GM, who sets the cut and the fee; undefined without the rows. */
export function sellingForGM(rows: readonly EconomyRow[]): { fixer_cut_percent: Record<string, string>; fixer_hour: Record<string, number> } | undefined {
  const cuts = new Map<string, number[]>();
  for (let rank = 1; rank <= 10; rank++) {
    const range = cutRange(rank, rows);
    if (range) cuts.set(cutText(range), [...(cuts.get(cutText(range)) ?? []), rank]);
  }
  if (cuts.size === 0) return undefined;
  return {
    fixer_cut_percent: Object.fromEntries([...cuts].map(([text, ranks]) => [`rank ${ranks[0]}-${ranks.at(-1)}`, text])),
    fixer_hour: Object.fromEntries(consignmentRates(rows).map((r) => [r.name, r.cost])),
  };
}

/** The numbers the GM sets for a sale. */
interface SaleTerms {
  /** The Fixer's percentage when they win a direct sale. */
  cut?: number;
  /** Their hours on consignment, and whose hourly rate it is (absent: the cheapest professional). */
  hours?: number;
  rate?: string;
  /** What one of an item without a listed price is worth. */
  value?: number;
  /** The GM's numbers for a Fixer whose own the app does not have (#493). */
  cool?: number;
  trading?: number;
}
/** `quantity`: how many of the row; absent is all of it. */
export type SaleOrder = { inventoryId: string; quantity?: number } & ({ route: 'discard' } | ({ route: 'direct' | 'consignment'; npc_id: string; luck?: number } & SaleTerms));
/** What the GM proposes: names instead of ids. `quantity` absent is one. */
export type SaleOffer = { item: string; fixer: string; route: 'direct' | 'consignment'; quantity?: number } & SaleTerms;

const intIn = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const isQuantity = (v: unknown): v is number => intIn(v, 1, SALE_LIMITS.quantity);
const TERMS: Readonly<Record<keyof SaleTerms, (v: unknown) => boolean>> = {
  cut: (v) => intIn(v, 0, 100),
  hours: (v) => typeof v === 'number' && Number.isInteger(v * 4) && v > 0 && v <= SALE_LIMITS.hours,
  rate: (v) => typeof v === 'string' && v !== '' && v.length <= 200,
  value: (v) => intIn(v, 1, SALE_LIMITS.value),
  cool: (v) => intIn(v, 1, 20),
  trading: (v) => intIn(v, 0, 10),
};

/** A request body: null for anything that is no order. */
export function readSaleOrder(body: unknown): SaleOrder | null {
  const raw = asObject(body);
  const [id, route, npc] = ['inventoryId', 'route', 'npc_id'].map((k) => ownValue(raw, k));
  if (!raw || typeof id !== 'string' || !isValidUUID(id)) return null;
  const others = Object.keys(raw).filter((k) => k !== 'inventoryId' && k !== 'route' && k !== 'quantity');
  const quantity = ownValue(raw, 'quantity');
  if (Object.hasOwn(raw, 'quantity') && !isQuantity(quantity)) return null;
  const what = { inventoryId: id, ...(isQuantity(quantity) ? { quantity } : {}) };
  if (route === 'discard') return others.length === 0 ? { ...what, route } : null;
  if ((route !== 'direct' && route !== 'consignment') || typeof npc !== 'string' || !isValidUUID(npc)) return null;
  if (route === 'direct' ? !Object.hasOwn(raw, 'cut') : !Object.hasOwn(raw, 'hours')) return null;
  const foreign = route === 'direct' ? ['hours', 'rate'] : ['cut', 'cool', 'trading', 'luck_spent'];
  const terms: Record<string, unknown> = {};
  for (const key of others) {
    if (key === 'npc_id' || (key === 'luck_spent' && route === 'direct')) continue; // the route reads the Luck
    if (foreign.includes(key) || !Object.hasOwn(TERMS, key) || !TERMS[key as keyof SaleTerms](ownValue(raw, key))) return null;
    terms[key] = ownValue(raw, key);
  }
  return { ...what, route, npc_id: npc, ...terms };
}

const FENCE = 'SALE';
const name = (raw: unknown): string => (typeof raw === 'string' && raw.length <= 500 ? capCodePoints(stripInvisible(raw.replace(/\s/g, ' ')).trim(), 200) : '');
/** The first valid `SALE` fence of a message, null without one. Untrusted; a number out of range is left out, and the player sees every number before anything is sold. */
export const readSaleOffer = (message: string): SaleOffer | null => readFence(message, FENCE, (block) => {
  const [item, fixer, route] = [name(ownValue(block, 'item')), name(ownValue(block, 'fixer')), ownValue(block, 'route')];
  if (item === '' || fixer === '' || (route !== 'direct' && route !== 'consignment')) return null;
  const terms = Object.fromEntries(Object.entries(TERMS).flatMap(([k, ok]) => (ok(ownValue(block, k)) ? [[k, ownValue(block, k)]] : [])));
  const quantity = ownValue(block, 'quantity');
  return { item, fixer, route, ...(isQuantity(quantity) ? { quantity } : {}), ...terms };
});
export const withoutSaleOffers = (message: string): string => withoutFences(message, FENCE);

/** What the Fixer pays. */
export const lessCut = (base: number, cut: number): number => base - Math.round((base * cut) / 100);
export const consignmentFee = (rate: number, hours: number): number => Math.round(rate * hours);

/** One side of an opposed COOL + Trading check, with the Operator rank of a Fixer (one roll for sales and, later, the Haggle deals of #515). */
export interface HaggleSide { name: string; total: number; d10: number; stat: number; skill: number; operator: number; modifier: number }
export interface Haggle { won: boolean; player: HaggleSide; fixer: HaggleSide }

export interface SaleResult {
  route: SaleRoute;
  /** What the item is worth, and what the seller has of it. */
  base: number;
  eb: number;
  newBalance: number;
  cut?: number;
  fee?: number;
  haggle?: Haggle;
  /** One sentence for the player and the GM. */
  text: string;
}
/** Names are cut, so that the numbers fit into a note of the sheet (`EVENT_NAME_MAX`). */
const eb = (n: number): string => `${n.toLocaleString('en-US')} eb`;
export function saleText(itemName: string, fixerName: string, sale: Pick<SaleResult, 'base' | 'eb' | 'cut' | 'fee' | 'haggle'>): string {
  const [item, fixer] = [capCodePoints(itemName, 60), capCodePoints(fixerName, 40)];
  if (sale.haggle) {
    const { won, player, fixer: other } = sale.haggle;
    return `${item} to ${fixer} for ${eb(sale.eb)} (COOL + Trading ${player.total} against ${other.total}: ${won ? 'the full price' : `${sale.cut}% below the price of ${eb(sale.base)}`})`;
  }
  return `${item} through ${fixer} for ${eb(sale.base)}, less a fee of ${eb(sale.fee ?? 0)}`;
}
