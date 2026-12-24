/**
 * What a NET Architecture of one's own costs (#585, Core PDF p.218-219, p.373-374). Every price and limit comes from the catalog of
 * the player's rulebook; what it does not say is not for sale (#252). Pure: server and window use the same rule.
 */
import { validCost } from '../data/catalogGuards.js';
import { catalogIceStatsComplete } from '../data/iceStats.js';
import type { NetArchitectureRow, NetPriceFloorsRow, NetrunnerProgram } from '../types/gamedata.js';
import { ICE_TYPES } from '../types/netrun.js';
import { plainText } from './abilities.js';
import { defenseRow, loadoutOptions, readDefenseRow, type ArmLookup } from './defenseStats.js';
import { demonRow } from './demons.js';
import { iceReadable } from './programEffects.js';

export const SHOP_FLOOR_TYPES = ['empty', 'password', 'file', 'control_node', 'ice', 'demon'] as const;
export type ShopFloorType = typeof SHOP_FLOOR_TYPES[number];

/** One floor of the design, in order from the entry down. One Defense takes a Control Node of its own (p.214-217). */
export interface ShopFloor {
  type: ShopFloorType;
  dv?: number;
  name?: string;
  names?: string[];
  defense?: { name: string; weapons?: string[] };
}

export const MAX_SHOP_FLOORS = 20;
export const MAX_SHOP_ICE = 3;

export const SHOP_ERRORS = {
  DESIGN: 'Invalid NET Architecture design',
  NO_PRICES: 'The prices of NET Architectures are not in the catalog. Import or re-extract the Core Rulebook.',
  FLOORS: 'No NET Architecture with that many floors is sold',
  CONTROL_NODES: 'Too many Control Nodes for that many floors',
  DV: 'There is no price for that DV',
  ICE: 'The catalog has no price and stats for that Black ICE',
  DEMON: 'The catalog has no price and stats for that Demon',
  DEMON_COUNT: 'Only one Demon for every six floors',
  DEFENSE: 'The catalog has no price for that Defense',
  WEAPONS: 'Choose exactly as many different weapons as that Defense carries, or none',
  PRICE_CHANGED: 'The price has changed. Check it and buy again.',
  NAME_TAKEN: 'There is already a NET Architecture with that name',
  OWNED: 'That NET Architecture was bought and cannot be replaced. Use another name.',
  NO_CHARACTER: 'Buying a NET Architecture needs a character with an inventory in this campaign',
} as const;

export interface ShopPrices { bands: NetPriceFloorsRow[]; feature: ReadonlyMap<number, number>; defense: ReadonlyMap<number, number> }

/** The three price tables, or null when one is missing. A later band (another book's) never overlaps an earlier one. */
export function readShopPrices(rows: readonly NetArchitectureRow[]): ShopPrices | null {
  const bands: NetPriceFloorsRow[] = [];
  const feature = new Map<number, number>();
  const defense = new Map<number, number>();
  for (const r of rows) {
    if (r.kind === 'price-floors' && !bands.some((b) => r.min_floors <= b.max_floors && b.min_floors <= r.max_floors)) bands.push(r);
    if (r.kind === 'price-feature' && !feature.has(r.dv)) feature.set(r.dv, r.cost);
    if (r.kind === 'price-defense' && !defense.has(r.dv)) defense.set(r.dv, r.cost);
  }
  return bands.length > 0 && feature.size > 0 && defense.size > 0 ? { bands, feature, defense } : null;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const only = (o: Rec, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));
const isName = (v: unknown): v is string => typeof v === 'string' && v.length <= 200 && plainText(v, 100) !== '';
const isNames = (v: unknown, max: number): v is string[] => Array.isArray(v) && v.length >= 1 && v.length <= max && v.every(isName);
const FIELDS: Record<ShopFloorType, readonly string[]> = {
  empty: ['type'], password: ['type', 'dv'], file: ['type', 'dv', 'name'],
  control_node: ['type', 'dv', 'name', 'defense'], ice: ['type', 'names'], demon: ['type', 'name'],
};

/** A design from a request, read strictly: null when anything in it is unknown or missing. */
export function readShopFloors(raw: unknown): ShopFloor[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_SHOP_FLOORS) return null;
  const floors = (raw as unknown[]).map((f): ShopFloor | null => {
    if (!isRec(f)) return null;
    const type = SHOP_FLOOR_TYPES.find((t) => t === f.type);
    if (!type || !only(f, FIELDS[type])) return null;
    const { dv, name, names, defense } = f;
    if (type === 'ice') return isNames(names, MAX_SHOP_ICE) ? { type, names } : null;
    if (type === 'demon') return isName(name) ? { type, name } : null;
    if (type === 'empty') return { type };
    if (!Number.isInteger(dv) || (name !== undefined && !isName(name))) return null;
    if (defense !== undefined && !(isRec(defense) && only(defense, ['name', 'weapons']) && isName(defense.name)
      && (defense.weapons === undefined || isNames(defense.weapons, 5)))) return null;
    return {
      type, dv: dv as number, ...(name === undefined ? {} : { name: plainText(name, 100) }),
      ...(defense === undefined ? {} : { defense: defense as ShopFloor['defense'] }),
    };
  });
  return floors.includes(null) ? null : (floors as ShopFloor[]);
}

export interface ShopCatalog { programs: readonly NetrunnerProgram[]; rows: readonly NetArchitectureRow[]; arms: ArmLookup }

const priced = (cost: unknown): cost is number => validCost(cost) && Number.isInteger(cost) && cost > 0;

/** The Black ICE that is for sale: a type the app can run, with stats and a price. */
export const shopIce = (programs: readonly NetrunnerProgram[]): NetrunnerProgram[] => programs.filter((p) =>
  p.type === 'black_ice' && (ICE_TYPES as readonly string[]).includes(p.name.toLowerCase()) && p.source !== 'template'
  && iceReadable(p) && catalogIceStatsComplete(p.stats) && priced(p.cost));

export const shopDemons = (programs: readonly NetrunnerProgram[]): NetrunnerProgram[] => programs.filter((p) =>
  p.type === 'demon' && p.source !== 'template' && p.demon_stats !== undefined && priced(p.cost));

export interface ShopLine { label: string; eb: number }
export type ShopQuote = { lines: ShopLine[]; total: number; portable: boolean } | { problem: string };

/** What the design costs, floor by floor, or the first thing that keeps it from being sold. */
export function quoteArchitecture(floors: readonly ShopFloor[], prices: ShopPrices, { programs, rows, arms }: ShopCatalog): ShopQuote {
  const band = prices.bands.find((b) => floors.length >= b.min_floors && floors.length <= b.max_floors);
  if (!band) return { problem: SHOP_ERRORS.FLOORS };
  if (band.max_control_nodes !== undefined && floors.filter((f) => f.type === 'control_node').length > band.max_control_nodes) return { problem: SHOP_ERRORS.CONTROL_NODES };
  if (floors.filter((f) => f.type === 'demon').length > Math.floor(floors.length / 6)) return { problem: SHOP_ERRORS.DEMON_COUNT };
  const lines: ShopLine[] = [{ label: `${floors.length} floors`, eb: floors.length * band.cost }];
  for (const [i, floor] of floors.entries()) {
    const at = `Floor ${i + 1}: `;
    if (floor.type === 'empty') continue;
    if (floor.type === 'ice') {
      const names = floor.names ?? [];
      if (names.length < 1 || names.length > MAX_SHOP_ICE) return { problem: SHOP_ERRORS.DESIGN };
      for (const name of names) {
        const row = shopIce(programs).find((p) => p.name.toLowerCase() === name.trim().toLowerCase());
        if (!row) return { problem: SHOP_ERRORS.ICE };
        // Two on a floor cost double each, three triple each (p.219)
        lines.push({ label: `${at}${row.name}${names.length > 1 ? ` (x${names.length})` : ''}`, eb: row.cost * names.length });
      }
      continue;
    }
    if (floor.type === 'demon') {
      const row = demonRow(shopDemons(programs), floor.name ?? '');
      if (!row) return { problem: SHOP_ERRORS.DEMON };
      lines.push({ label: `${at}${row.name}`, eb: row.cost });
      continue;
    }
    const cost = prices.feature.get(floor.dv ?? NaN);
    if (cost === undefined) return { problem: SHOP_ERRORS.DV };
    lines.push({ label: `${at}${SHOP_LABELS[floor.type]} DV${floor.dv}`, eb: cost });
    if (!floor.defense) continue;
    const row = defenseRow(rows, floor.defense.name);
    const eb = row && prices.defense.get(readDefenseRow(row).counter_dv ?? NaN);
    if (!row || eb === undefined) return { problem: SHOP_ERRORS.DEFENSE };
    const { weapons } = floor.defense;
    const { choose, options } = loadoutOptions(row, arms);
    if (weapons && (weapons.length !== choose || new Set(weapons).size !== choose || !weapons.every((w) => options.includes(w)))) return { problem: SHOP_ERRORS.WEAPONS };
    lines.push({ label: `${at}${row.name}`, eb });
  }
  return { lines, total: lines.reduce((sum, l) => sum + l.eb, 0), portable: band.portable };
}

export const SHOP_LABELS: Record<ShopFloorType, string> = {
  empty: 'Empty', password: 'Password', file: 'File', control_node: 'Control Node', ice: 'Black ICE', demon: 'Demon',
};

/** The design in the form the GM's written-out floors have. A Defense brings the DV of its own row to counter it. */
export function shopToFloors(floors: readonly ShopFloor[], rows: readonly NetArchitectureRow[]): Record<string, unknown>[] {
  return floors.map(({ type, dv, name, names, defense }) => {
    if (type === 'file') return { type, dv, name: name ?? 'File' };
    if (!defense) return { type, dv, name, names };
    const row = defenseRow(rows, defense.name);
    return { type, dv, name, defenses: [{ ...defense, counter_dv: row && readDefenseRow(row).counter_dv }] };
  });
}
