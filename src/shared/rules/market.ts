/**
 * #619: what a character can buy, and through whom (Core Rulebook PDF p.386, p.161-162, FAQ p.7). Pure, server and UI.
 * On the street everybody gets items up to Premium. A Fixer sources more, by the Operator ranks they have reached.
 */
import { hasRole, rankIn } from './roleRanks.js';
import type { EconomyRow, OperatorRow, PriceCategory } from '../types/gamedata.js';
import { PRICE_CATEGORIES } from '../types/gamedata.js';
import { priceCategoryForCost } from '../data/priceCategory.js';

export const STREET_LIMIT: PriceCategory = 'premium';

export const MARKET_ERRORS = Object.freeze({
  STREET: 'Without a Fixer or a Night Market, only items up to the Premium price category can be bought',
  FIXER: 'This is beyond what the Fixer can source at their Operator rank',
  NO_RANK: 'The Operator rank of this Fixer is not entered yet, so only items up to the Premium price category can be bought',
  NO_TABLE: 'What a Fixer can source is not in the catalog: import the Core Rulebook first',
  NOT_A_FIXER: 'This contact is not a Fixer',
});

/** `limit`: the highest price category to be had; `beyond`: why nothing above it is. */
export interface MarketAccess {
  limit: PriceCategory;
  beyond: string;
}

/** A character (every Role counts) or an NPC, with the Role Ability rank. */
export interface Dealer { role?: unknown; role_ability_rank?: unknown; role_ranks?: unknown }

const order = (c: PriceCategory): number => PRICE_CATEGORIES.indexOf(c);
export const higherCategory = (a: PriceCategory, b: PriceCategory): PriceCategory => (order(b) > order(a) ? b : a);

/** The category of an item: the one its price belongs to, or the one the catalog names when that is higher; null without a price. */
export function marketCategory(item: { cost?: unknown; availability?: unknown }): PriceCategory | null {
  const byCost = priceCategoryForCost(item.cost);
  const named = PRICE_CATEGORIES.find((c) => c === item.availability);
  return byCost === null || named === undefined ? byCost : higherCategory(byCost, named);
}

export function canBuy(item: { cost?: unknown; availability?: unknown }, access: MarketAccess): boolean {
  const category = marketCategory(item);
  return category !== null && order(category) <= order(access.limit);
}

/** What the rows of the ranks reached say; a rank that adds nothing keeps what the lower ones gave. */
export function operatorReached(rank: number, rows: readonly EconomyRow[]): OperatorRow[] {
  return rows.filter((r): r is OperatorRow => r.kind === 'operator' && r.from <= rank).sort((a, b) => a.from - b.from);
}

/** Who buys by themselves (a Fixer by their own rank) or through a Fixer. Never less than what the street has. */
export function marketAccess(dealer: Dealer, rows: readonly EconomyRow[]): MarketAccess {
  if (!hasRole(dealer, 'Fixer')) return { limit: STREET_LIMIT, beyond: MARKET_ERRORS.STREET };
  if (!rows.some((r) => r.kind === 'operator')) return { limit: STREET_LIMIT, beyond: MARKET_ERRORS.NO_TABLE };
  const rank = rankIn(dealer, 'Fixer');
  if (rank === null) return { limit: STREET_LIMIT, beyond: MARKET_ERRORS.NO_RANK };
  const limit = operatorReached(rank, rows).reduce((best, r) => (r.reach ? higherCategory(best, r.reach) : best), STREET_LIMIT);
  return { limit, beyond: MARKET_ERRORS.FIXER };
}
