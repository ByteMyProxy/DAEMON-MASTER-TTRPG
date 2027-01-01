/**
 * #592: a Nomad's Family vehicles and the upgrades of a vehicle (Core Rulebook PDF p.162-166, FAQ p.2). Pure, server and UI.
 *
 * An upgrade is an inventory row of its own (`gear`, by the name of its `vehicle-upgrade` row) that says which vehicle it is on
 * (`item_data.on_vehicle`, the vehicle's row id). It stays on it for good: the book has no way to take one off. What belongs to the Family
 * carries `item_data.family`; the character uses it and never sells it. Both keys are server-only. What an upgrade needs and where it fits
 * comes from its live catalog row (#252); what it does is #593 to #595.
 */
import { CORE_SLUG, type EconomyRow, type MotorpoolRow, type UpgradeClass, type Vehicle, type VehicleUpgradeRow } from '../types/gamedata.js';
import { canonicalCyberwareName as canon } from '../utils/cyberware.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { CATALOG_VALIDATORS } from './catalogGuards.js';
import { vehicleTech } from './vehicleState.js';

export const ON_VEHICLE_KEY = 'on_vehicle';
export const FAMILY_KEY = 'family';
/** The gear category of the derived rows. */
export const UPGRADE_CATEGORY = 'Vehicle Upgrade';

export const UPGRADE_ERRORS = {
  INVALID: 'Invalid request',
  NO_UPGRADE: 'That is no vehicle upgrade the catalog knows',
  ON_IT: 'That upgrade is on a vehicle already',
  FIXED: 'An upgrade stays on its vehicle',
  CLASS_UNKNOWN: 'The catalog does not say whether this vehicle moves on land, at sea or in the air, so nobody knows whether the upgrade fits',
  WRONG_CLASS: 'This upgrade is not made for this kind of vehicle',
  REPEAT: 'This vehicle cannot have that upgrade once more',
  FULL: 'There are too many upgrades on this vehicle',
  EQUIP: 'An upgrade is fitted to a vehicle, not worn',
  NOT_A_NOMAD: 'Only a Nomad can ask their Family for that',
  NOT_FAMILY: 'The Family only upgrades its own vehicles',
  RANK: 'The Moto rank is too low for that',
  NO_PICKS: 'The Nomad has had a vehicle or an upgrade for every Moto rank already',
  NO_TABLE: 'What the Family lends is not in the catalog: import the Core Rulebook or extract it again',
  NO_VEHICLE: 'The catalog does not know this vehicle: import its book or extract it again',
  FAMILY: 'This belongs to the Nomad Family: it is not sold, traded or thrown away',
} as const;
/** Invented: the book sets no limit for what can be had several times. */
export const MAX_PER_VEHICLE = 30;
export const needsText = (upgrade: string): string => `The vehicle needs this upgrade first: ${upgrade}`;

type Row = Record<string, unknown>;
export interface UpgradeItem { id: string; item_key: string; item_category: string; item_data: unknown }

export const isUpgradeRow = (r: EconomyRow): r is VehicleUpgradeRow => r.kind === 'vehicle-upgrade';
export const isFamily = (itemData: unknown): boolean => ownValue(asObject(itemData), FAMILY_KEY) === true;
export const upgradeKey = (name: string): string => `gear:${canon(name)}`;
/** The catalog row of an owned upgrade; undefined for anything else. */
export const upgradeOf = (row: Pick<UpgradeItem, 'item_key' | 'item_category'>, rows: readonly EconomyRow[]): VehicleUpgradeRow | undefined =>
  (row.item_category === 'gear' ? rows.filter(isUpgradeRow).find((r) => upgradeKey(r.name) === canon(row.item_key)) : undefined);

/** The vehicle an upgrade is on. A link to a row that is gone, or is no vehicle, counts as none. */
export function onVehicle<T extends UpgradeItem>(row: Pick<UpgradeItem, 'item_category' | 'item_data'>, rows: readonly T[]): T | null {
  const id = row.item_category === 'gear' ? ownValue(asObject(row.item_data), ON_VEHICLE_KEY) : undefined;
  return typeof id === 'string' ? rows.find((r) => r.id === id && r.item_category === 'vehicles') ?? null : null;
}
export const upgradesOn = <T extends UpgradeItem>(vehicleId: string, rows: readonly T[]): T[] =>
  rows.filter((r) => r.item_category === 'gear' && ownValue(asObject(r.item_data), ON_VEHICLE_KEY) === vehicleId);

/** The same for many vehicles at once. */
export function upgradesByVehicle<T extends UpgradeItem>(rows: readonly T[]): Map<string, T[]> {
  const by = new Map<string, T[]>();
  for (const row of rows) {
    const id = row.item_category === 'gear' ? ownValue(asObject(row.item_data), ON_VEHICLE_KEY) : undefined;
    if (typeof id === 'string') by.set(id, [...(by.get(id) ?? []), row]);
  }
  return by;
}
/** Names with how often each is there: `Brass Horn (2)`. */
export function countedNames(names: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, n]) => (n > 1 ? `${name} (${n})` : name));
}

export type Medium = 'land' | 'sea' | 'air';
/** `craft`: one of the kinds the upgrades name; null: none of them. */
export interface VehicleClass { medium: Medium | null; craft: Exclude<UpgradeClass, 'all' | Medium> | null }
const MEDIUM: Readonly<Record<NonNullable<ReturnType<typeof vehicleTech>>, Medium>> = { 'Land Vehicle Tech': 'land', 'Sea Vehicle Tech': 'sea', 'Air Vehicle Tech': 'air' };
const wordsOf = (text: string): string => ` ${text.slice(0, 200).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w !== '').join(' ')} `;
const CRAFT: readonly (readonly [RegExp, NonNullable<VehicleClass['craft']>])[] = [
  [/ av 4 /, 'av4'], [/ cabin cruisers? /, 'cabin_cruiser'], [/ (?:road|super|motor)?bikes? /, 'bike'], [/ motorcycles? /, 'bike'], [/ jetskis? /, 'jetski'],
  [/ gyrocopters? /, 'gyrocopter'], [/ (?:ground)?cars? /, 'groundcar'], [/ aerozeps? /, 'aerozep'], [/ yachts? /, 'yacht'],
];
/** What kind of vehicle it is: derived from its name and category (the live row first), never stored. */
export function vehicleClass(name: string, itemData: unknown, catalogItem: object | null): VehicleClass {
  const tech = vehicleTech(name, itemData, catalogItem);
  const category = [ownValue(catalogItem, 'category'), ownValue(asObject(itemData), 'category')].find((c): c is string => typeof c === 'string') ?? '';
  const craft = [wordsOf(name), wordsOf(category)].map((text) => CRAFT.find(([re]) => re.test(text))?.[1]).find((c) => c !== undefined);
  return { medium: tech === null ? null : MEDIUM[tech], craft: craft ?? null };
}
const CLASS_TEXT: Readonly<Record<UpgradeClass, string>> = {
  all: 'all vehicles', land: 'land vehicles', sea: 'sea vehicles', air: 'air vehicles', bike: 'bikes', jetski: 'jetskis', gyrocopter: 'gyrocopters',
  groundcar: 'groundcars', av4: 'AV-4', aerozep: 'aerozeps', cabin_cruiser: 'cabin cruisers', yacht: 'yachts',
};
export const classText = ({ medium, craft }: VehicleClass): string => (craft ? CLASS_TEXT[craft].replace(/s$/, '') : medium ? `${medium} vehicle` : 'kind unknown');
export const upgradeFitsText = ({ fits, except }: Pick<VehicleUpgradeRow, 'fits' | 'except'>): string =>
  `${fits.map((c) => CLASS_TEXT[c]).join(', ')}${except ? ` except ${except.map((c) => CLASS_TEXT[c]).join(', ')}` : ''}`;

/** Where it fits, what it needs and how often a vehicle can have it. */
export function upgradeRuleText(row: VehicleUpgradeRow): string {
  const { requires, repeat } = row;
  const list = (classes: readonly UpgradeClass[]): string => classes.map((c) => CLASS_TEXT[c]).join(', ');
  const often = !repeat ? 'once per vehicle' : repeat.max !== undefined ? `up to ${repeat.max} times` : repeat.except ? `several times, but once on ${list(repeat.except)}`
    : repeat.only ? `once per vehicle, several times only on ${repeat.only.map((o) => `${CLASS_TEXT[o.class]}${o.with ? ` with ${o.with}` : ''}`).join(', ')}` : 'several times';
  return `${upgradeFitsText(row)}; ${requires ? `needs ${requires.upgrade}${requires.on ? ` on ${requires.on.join(', ')}` : ''}; ` : ''}${often}`;
}

const isOne = (kind: VehicleClass, c: UpgradeClass): boolean => c === 'all' || c === kind.medium || c === kind.craft;
const same = (a: string, b: string): boolean => canon(a) === canon(b);

/** Why this upgrade does not go on this vehicle, or null. `installed`: the names of the ones on it. */
export function upgradeProblem(upgrade: VehicleUpgradeRow, vehicle: { name: string; kind: VehicleClass }, installed: readonly string[]): string | null {
  const { kind, name } = vehicle;
  // Nobody knows what it is: only what fits every vehicle goes on it (#252)
  const unknown = kind.medium === null && kind.craft === null;
  if (unknown && (!upgrade.fits.includes('all') || upgrade.except)) return UPGRADE_ERRORS.CLASS_UNKNOWN;
  if (!upgrade.fits.some((c) => isOne(kind, c))) return UPGRADE_ERRORS.WRONG_CLASS;
  if (upgrade.except?.some((c) => isOne(kind, c))) return UPGRADE_ERRORS.WRONG_CLASS;
  if (installed.length >= MAX_PER_VEHICLE) return UPGRADE_ERRORS.FULL;
  const has = (what: string): number => installed.filter((n) => same(n, what)).length;
  const needs = upgrade.requires;
  if (needs && (!needs.on || needs.on.some((n) => same(n, name))) && has(needs.upgrade) === 0) return needsText(needs.upgrade);
  if (unknown && has(upgrade.name) > 0 && (upgrade.repeat?.except || upgrade.repeat?.only)) return UPGRADE_ERRORS.CLASS_UNKNOWN;
  return has(upgrade.name) < mostOf(upgrade, kind, has) ? null : UPGRADE_ERRORS.REPEAT;
}
/** How many of an upgrade one vehicle can have. */
function mostOf({ repeat }: VehicleUpgradeRow, kind: VehicleClass, has: (name: string) => number): number {
  if (!repeat) return 1;
  if (repeat.max !== undefined) return repeat.max;
  if (repeat.except) return repeat.except.some((c) => isOne(kind, c)) ? 1 : Infinity;
  if (repeat.only) return repeat.only.some((o) => isOne(kind, o.class) && (o.with === undefined || has(o.with) > 0)) ? Infinity : 1;
  return Infinity;
}

// ── The Family ─────────────────────────────────────────────────────────────

/** The Moto rank of a character (untrusted data); null: no Nomad. */
export function motoRank(character: unknown): number | null {
  const data = asObject(character);
  const rank = ownValue(data, 'role_ability_rank');
  return ownValue(data, 'role') === 'Nomad' && typeof rank === 'number' && Number.isInteger(rank) && rank >= 1 && rank <= 10 ? rank : null;
}

/** Every rank brought a vehicle or an upgrade (the starting rank counts as that many, FAQ p.2). */
export const familyPicks = (rank: number, rows: readonly Pick<UpgradeItem, 'item_data'>[]): { used: number; left: number } => {
  const used = rows.filter((r) => isFamily(r.item_data)).length;
  return { used, left: Math.max(0, rank - used) };
};

/** The one vehicle a printed name means: that name, else the only one that begins with its words. */
function nameIn<T extends Pick<Vehicle, 'name'>>(printed: string, vehicles: readonly T[]): T | null {
  const exact = vehicles.find((v) => same(v.name, printed));
  if (exact) return exact;
  const begins = vehicles.filter((v) => wordsOf(v.name).startsWith(wordsOf(printed)));
  return begins.length === 1 ? begins[0] : null;
}
/** The book's own vehicle before one of another book. */
const namedVehicle = <T extends Pick<Vehicle, 'name' | 'source'>>(printed: string, source: string | undefined, vehicles: readonly T[]): T | null =>
  nameIn(printed, vehicles.filter((v) => v.source === source)) ?? nameIn(printed, vehicles);
export interface MotorpoolEntry<T> { printed: string; from: number; vehicle: T | null }
/** The whole motorpool, the lowest band first; `vehicle` null: not in the catalog. */
export function motorpool<T extends Pick<Vehicle, 'name' | 'source'>>(rows: readonly EconomyRow[], vehicles: readonly T[]): MotorpoolEntry<T>[] {
  const bands = rows.filter((r): r is MotorpoolRow => r.kind === 'motorpool').sort((a, b) => a.from - b.from);
  // A correction can have changed one: with a gap or an overlap nobody knows what a rank reaches (#252)
  if (bands.at(-1)?.to !== 10 || bands.some((b, i) => b.from !== (i === 0 ? 1 : bands[i - 1].to + 1))) return [];
  return bands.flatMap((band) => band.vehicles.map((printed) => ({ printed, from: band.from, vehicle: namedVehicle(printed, band.source, vehicles) })));
}

/** Why the Family gives nothing of this rank, or null. */
export function familyProblem(character: unknown, needed: number, rows: readonly Pick<UpgradeItem, 'item_data'>[]): string | null {
  const rank = motoRank(character);
  if (rank === null) return UPGRADE_ERRORS.NOT_A_NOMAD;
  if (rank < needed) return UPGRADE_ERRORS.RANK;
  return familyPicks(rank, rows).left > 0 ? null : UPGRADE_ERRORS.NO_PICKS;
}

const field = (row: unknown, key: string): unknown => ownValue(asObject(row), key);
/** The motorpool and the upgrades come from one book: the Core Rulebook when it has them, else the first that does. */
export function oneNomadBook(economy: readonly unknown[]): unknown[] {
  const kinds: readonly unknown[] = ['motorpool', 'vehicle-upgrade'];
  const theirs = economy.filter((r) => kinds.includes(field(r, 'kind')) && field(r, 'source') !== 'template');
  const book = field(theirs.find((r) => field(r, 'source') === CORE_SLUG) ?? theirs[0], 'source');
  return economy.filter((r) => !kinds.includes(field(r, 'kind')) || (theirs.includes(r) && field(r, 'source') === book));
}

/**
 * The upgrades as gear of the catalog, so that they are bought, granted and sold like all gear. Gear of the same name gives way to the Core
 * Rulebook's table and to one of its own book; another book never takes the place of gear.
 */
export function withVehicleUpgrades(gear: readonly unknown[], economy: readonly unknown[]): unknown[] {
  const taken = new Map<string, unknown[]>();
  for (const g of gear) {
    const name = field(g, 'name');
    if (typeof name === 'string') taken.set(canon(name), [...(taken.get(canon(name)) ?? []), field(g, 'source')]);
  }
  const rows = economy.filter((r): r is VehicleUpgradeRow => field(r, 'kind') === 'vehicle-upgrade')
    .filter(({ name, source }) => source === CORE_SLUG || (taken.get(canon(name)) ?? []).every((s) => s === source));
  const made = rows.map((r) => [r, `For ${upgradeRuleText(r)}. ${r.description}`] as const)
    .map(([{ name, cost, availability, source }, description]): Row => ({ name, category: UPGRADE_CATEGORY, cost, availability, description, ...(source === undefined ? {} : { source }) }))
    .filter((r) => CATALOG_VALIDATORS.gear(r));
  const names = new Set(made.map((r) => canon(r.name as string)));
  return [...gear.filter((g) => { const name = field(g, 'name'); return typeof name !== 'string' || !names.has(canon(name)); }), ...made];
}

/** An upgrade whose gear row had to give way is no upgrade either: that name belongs to other gear. `gear` is the result of `withVehicleUpgrades`. */
export function soldUpgrades(economy: readonly unknown[], gear: readonly unknown[]): unknown[] {
  const sold = new Set(gear.filter((g) => field(g, 'category') === UPGRADE_CATEGORY).map((g) => field(g, 'name')));
  return economy.filter((r) => field(r, 'kind') !== 'vehicle-upgrade' || sold.has(field(r, 'name')));
}
