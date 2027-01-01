/**
 * #473: pure resolve of the creation wizard's purchases against the catalog. No DB, no money side effects: the seed
 * (`InventoryService.seedFromCreation`) inserts the rows and checks the budgets, and the #657 backfill can reuse it.
 *
 * Prices come only from the catalog row (`validCost`); the client's `cost` and `money` are never read here.
 * RAW: Core Rulebook PDF p.105 (2550eb equipment budget), p.106 (separate 800eb fashion/fashionware budget),
 * p.97/p.185 (head and body armor are separate purchases), p.350 (a set covers both, one item), p.197/p.209 (programs
 * and hardware share the deck's slots).
 */
import type { Side } from './cyberwareMounts.js';
import { ValidationError } from '../errors.js';
import { validCost } from './catalogGuards.js';
import { CHIP_SKILL_KEY, readChipSkill } from './skillChip.js';
import type { SkillCatalogMap } from '../rules/improvement.js';
import { catalogItemJson, exceedsItemDataCap } from './catalogItemJson.js';
import { isShield } from './shields.js';
import { hasNoPlace, readChosenCyberware, seededInstallColumns, type CyberwareLookup } from './cyberwareInstall.js';
import { statMinimumsMet } from './bodyEffects.js';
import { unpricedKey } from './unpricedKey.js';
import { ammoRoundsPerPurchase } from './ammoUnit.js';
import { isPerRoomVehicle, VEHICLE_ERRORS } from './vehicles.js';
import { CHECKOUT_MAX_QUANTITY } from '../schemas/checkoutLimits.js';
import { allowedArmorSlots, type ArmorSlot } from '../combat/armorSources.js';
import { EQUIPMENT_BUDGET, FASHION_BUDGET, GUIDED_CASH, PATRON_CYBERWARE_BUDGET } from '../schemas/moneyLimits.js';
import { isPatronInstall } from './patron.js';
import { guidedMethod } from './creationMethods.js';
import { canonicalCyberwareName } from '../utils/cyberware.js';
import { humanityLossAverage } from '../rules/humanity.js';
import { deckSlots, fitsSuit, isArmDeckOption, slotCostOf, wearsSuit } from '../netrunning/deck.js';
import type { EconomyRow, NetrunnerProgram } from '../types/gamedata.js';
import { inQuality, isBoughtQuality, unpricedQuality, type BoughtQuality } from './weaponQuality.js';
import type { KitItem } from './roleKits.js';
import type { CharacterArmor, CyberpunkCharacter, GearItem } from '../types/character.js';

/** Catalog lookup by `<category>:<name>` key (GameDataService.getItemByKey). */
export type CreationLookup = (key: string) => { item: Record<string, unknown>; catalogCategory: string } | undefined;

export type PurchasePool = 'equipment' | 'fashion';
export type PurchaseBucket = 'weapons' | 'armor' | 'shield' | 'cyberware' | 'gear' | 'fashion';

export interface ResolvedPurchase {
  /** Inventory item_key: a catalog key, or an `unpriced:` key that never resolves (#252). */
  key: string;
  name: string;
  /** Inventory item_category (`weapons` is stored as `'weapon'`, the seed's historical shape). */
  category: string;
  itemJson: string;
  /** Catalog cost charged at creation; null when unpriced. */
  price: number | null;
  pool: PurchasePool;
  equipped: 0 | 1;
  slot: string | null;
  /** The payload list the entry came from. */
  bucket: PurchaseBucket;
  /** The matched catalog row (read-only), null when unpriced. */
  catalogItem: Record<string, unknown> | null;
  /** #474: purchases this row holds (inventory `quantity`); `price` is per purchase. 1 except catalog ammunition and gear. */
  quantity: number;
  /** #486: how many of `quantity` came with the role's starting kit; absent = none. */
  kitQuantity?: number;
  /** #483: eb of this row (all its purchases) a patron pays; absent = none. */
  patronPaid?: number;
  /** #567: the index of the deck this program or hardware is installed on. */
  onDeck?: number;
  /** #567: a deck built into this Cyberarm. */
  inArm?: Side;
  /** #607: a weapon of this quality. `notSold`: the catalog has no price for it, so nothing is charged and the seed refuses it. */
  quality?: BoughtQuality;
  notSold?: true;
}

/** The fixed 400 for a wizard shield the catalog does not list (the create is refused, never dropped). */
export const UNKNOWN_SHIELD_ERROR = 'Selected shield is not in the catalog. Choose the shield again.';

/**
 * Bucket table: the catalog categories a gear/fashion entry is tried in, in order. The first
 * category whose `getItemByKey` resolves wins; the row is stored under that category.
 */
const GEAR_ORDER = ['gear', 'programs', 'weapons', 'armor', 'cyberware', 'fashion', 'vehicles'] as const;
const PROGRAM_ORDER = ['programs', 'gear', 'weapons', 'armor', 'cyberware', 'fashion', 'vehicles'] as const;
const FASHION_ORDER = ['fashion', ...GEAR_ORDER.filter(c => c !== 'fashion')] as const;

/** #474: wizard gear-entry categories of the two new purchasable catalog categories. */
export const CREATION_AMMO_CATEGORY = 'Ammunition';
export const CREATION_ATTACHMENT_CATEGORY = 'Weapon Attachment';
/** #474: own lists (not appended to GEAR_ORDER, so existing gear names never re-route). */
export const AMMO_ORDER = ['ammunition'] as const;
export const ATTACHMENT_ORDER = ['weapon-attachments'] as const;
/** An attachment the attachment list lacks is tried as plain gear (A2). */
const ATTACHMENT_FALLBACK_ORDER = [...ATTACHMENT_ORDER, ...GEAR_ORDER] as const;

const ownField = (e: object, k: string): unknown =>
  (Object.prototype.hasOwnProperty.call(e, k) ? (e as Record<string, unknown>)[k] : undefined);

/** An `Ammunition` entry that carries a type takes the ammunition path; without one it is plain gear (A2). */
const isAmmoEntry = (e: GearItem): boolean => e.category === CREATION_AMMO_CATEGORY && ownField(e, 'ammo_type') !== undefined;

/**
 * Purchases of a wizard gear entry (#474 S1, #481): only an own integer 1-10 counts, anything else is 1. A program
 * entry is always 1.
 */
export function creationQty(e: GearItem): number {
  if (e.category === 'Program') return 1;
  const q = ownField(e, 'quantity');
  return typeof q === 'number' && Number.isInteger(q) && q >= 1 && q <= CHECKOUT_MAX_QUANTITY ? q : 1;
}

/** Inventory item_category of a catalog category. */
const rowCategory = (catalogCategory: string): string => (catalogCategory === 'weapons' ? 'weapon' : catalogCategory);

const priceOf = (item: Record<string, unknown>): number | null => (validCost(item.cost) ? item.cost : null);

const catalogName = (item: Record<string, unknown>, fallback: string): string =>
  (typeof item.name === 'string' ? item.name : fallback);

/** Fashion and fashionware are paid from the separate fashion budget (p.106). */
function poolOf(catalogCategory: string, item: Record<string, unknown> | null): PurchasePool {
  if (catalogCategory === 'fashion') return 'fashion';
  if (catalogCategory === 'cyberware' && item && item.type === 'fashionware') return 'fashion';
  return 'equipment';
}

const parsed = (json: string): Record<string, unknown> => JSON.parse(json) as Record<string, unknown>;

/** S4: only the three install fields the seed reads (`seededInstallColumns`), own and type-checked. */
function cyberwareInstallFields(cw: object): Record<string, unknown> {
  const own = (k: string): unknown => (Object.prototype.hasOwnProperty.call(cw, k) ? (cw as Record<string, unknown>)[k] : undefined);
  const out: Record<string, unknown> = {};
  const active = own('active');
  if (typeof active === 'boolean') out.active = active;
  const location = own('location');
  if (location === 'left' || location === 'right') out.location = location;
  const installedIn = own('installed_in');
  if (typeof installedIn === 'string' && installedIn.length <= 200) out.installed_in = installedIn;
  return out;
}

function resolveWeapons(data: CyberpunkCharacter, lookup: CreationLookup, out: ResolvedPurchase[], economy: readonly EconomyRow[]): void {
  for (const weapon of data.weapons ?? []) {
    if (typeof weapon === 'string') continue;
    const key = `weapons:${weapon.name}`;
    const hit = lookup(key);
    const standard = hit && hit.catalogCategory === 'weapons' ? hit.item : null;
    const wanted = ownField(weapon, 'quality');
    const quality = standard && isBoughtQuality(wanted) ? wanted : undefined;
    const sold = standard && quality ? inQuality(standard, 'weapons', quality, economy) : standard;
    const notSold = typeof sold === 'string';
    const match = notSold ? unpricedQuality(standard!, quality!) : sold;
    // A catalog match stores the catalog row; otherwise only the name and equip flag, never the client's stats.
    const equipped = weapon.equipped === true;
    const itemJson = match
      ? JSON.stringify({ ...parsed(catalogItemJson(match)), equipped })
      : JSON.stringify({ name: weapon.name, equipped });
    if (exceedsItemDataCap(itemJson)) continue;
    out.push({
      key: match ? key : unpricedKey('weapons', weapon.name), name: weapon.name, category: 'weapon', itemJson,
      price: match ? priceOf(match) : null, pool: 'equipment', equipped: equipped ? 1 : 0, slot: null, bucket: 'weapons',
      catalogItem: match, quantity: 1, ...(quality ? { quality } : {}), ...(notSold ? { notSold: true as const } : {}),
    });
  }
}

function resolveArmor(data: CyberpunkCharacter, lookup: CreationLookup, out: ResolvedPurchase[]): void {
  if (!data.armor || typeof data.armor !== 'object') return;
  // #270: only the names are read; the client's `*_sp` values are never stored.
  const { head_name: headName, body_name: bodyName, shield_name: shieldName } = data.armor as CharacterArmor;
  const armorHit = (name: string) => {
    const hit = lookup(`armor:${name}`);
    return hit && hit.catalogCategory === 'armor' ? hit.item : null;
  };

  // An is_set row is one item covering both slots, charged once (p.350). Same name without a catalog row: the legacy
  // set heuristic (one unpriced row). Any other same-name pair is two purchases (p.97, p.185).
  const isSet = (() => {
    if (!headName || headName !== bodyName) return false;
    const item = armorHit(headName);
    return item ? item.is_set === true : true;
  })();
  type SeedEntry = { slot: ArmorSlot; name: string };
  const entries: SeedEntry[] = isSet && headName
    ? [{ slot: 'set', name: headName }]
    : [headName ? { slot: 'head', name: headName } : null, bodyName ? { slot: 'body', name: bodyName } : null]
      .filter((e): e is SeedEntry => e !== null);

  // Slots already held by a row seeded above (wizard armor is worn at creation).
  const heldSlots: ArmorSlot[] = [];
  for (const entry of entries) {
    const item = armorHit(entry.name);
    let slot: ArmorSlot = entry.slot;
    let itemJson: string;
    if (item) {
      // The shield comes only from shield_name: a head/body entry naming a catalog shield is not seeded.
      if (isShield(item)) continue;
      const allowed = allowedArmorSlots({ itemData: {}, slot: null, catalogItem: item });
      if (allowed.length === 0) continue;
      slot = allowed.includes(entry.slot) ? entry.slot : allowed[0];
      itemJson = JSON.stringify({ ...parsed(catalogItemJson(item)), slot });
      if (exceedsItemDataCap(itemJson)) {
        const subset: Record<string, unknown> = {};
        for (const k of ['name', 'sp', 'covers', 'is_set', 'penalty', 'cost'] as const) {
          if (Object.prototype.hasOwnProperty.call(item, k)) subset[k] = item[k];
        }
        itemJson = JSON.stringify({ ...subset, slot });
      }
    } else {
      itemJson = JSON.stringify({ name: entry.name, slot });
    }
    if (exceedsItemDataCap(itemJson)) continue;
    const held = heldSlots.some(h => h === slot || h === 'set' || slot === 'set');
    if (!held) heldSlots.push(slot);
    out.push({
      key: item ? `armor:${entry.name}` : unpricedKey('armor', entry.name), name: entry.name, category: 'armor', itemJson,
      price: item ? priceOf(item) : null, pool: 'equipment', equipped: held ? 0 : 1, slot, bucket: 'armor',
      catalogItem: item, quantity: 1,
    });
  }

  // Wizard shield: owned, not equipped (equipping is an Action, p.723). A catalog row that is not a shield is neither
  // seeded nor charged; a name the catalog lacks refuses the create (its cost is unknown).
  if (typeof shieldName === 'string' && shieldName.length > 0) {
    const hit = lookup(`armor:${shieldName}`);
    if (!hit) throw new ValidationError(UNKNOWN_SHIELD_ERROR);
    const shieldJson = catalogItemJson(hit.item);
    if (hit.catalogCategory === 'armor' && isShield(hit.item) && !exceedsItemDataCap(shieldJson)) {
      const name = catalogName(hit.item, shieldName);
      out.push({
        key: `armor:${name}`, name, category: 'armor', itemJson: shieldJson, price: priceOf(hit.item), pool: 'equipment',
        equipped: 0, slot: null, bucket: 'shield', catalogItem: hit.item, quantity: 1,
      });
    }
  }
}

/** #550: `{chip_skill}` of a Skill Chip whose chosen Skill it can be made for, else nothing. The payload is untrusted. */
function chosenChipSkill(cw: object, name: string, rules?: CyberwareLookup, skills?: SkillCatalogMap): Record<string, string> {
  if (!skills || rules?.(name)?.chip_level === undefined) return {};
  const chosen = readChipSkill(ownField(cw, CHIP_SKILL_KEY), name, skills);
  return 'skill' in chosen ? { [CHIP_SKILL_KEY]: chosen.skill } : {};
}

function resolveCyberware(
  data: CyberpunkCharacter, lookup: CreationLookup, out: ResolvedPurchase[], installRules?: CyberwareLookup, checkPlacement = false, skills?: SkillCatalogMap,
): void {
  const chosen = (data.cyberware ?? []).flatMap((cw) => {
    if (typeof cw === 'string') return [];
    const hit = lookup(`cyberware:${cw.name}`);
    return [{ cw, match: hit && hit.catalogCategory === 'cyberware' ? hit.item : null }];
  });
  // #544, #559: a piece that finds no place (a full body location or foundation, a surplus copy, no foundation or partner) is bought, not installed.
  const listed = chosen.filter(({ match }) => match !== null);
  const unplaced = new Set(installRules && checkPlacement
    ? readChosenCyberware(listed.map(({ cw, match }) => ({ ...cyberwareInstallFields(cw), name: catalogName(match!, cw.name) })), installRules)
      .flatMap((s, i) => (hasNoPlace(s) ? [listed[i].cw] : []))
    : []);
  // #477 (R-S4, AS14), #487: the STAT minimums against the payload's own `stats`, BODY as raised by the other pieces.
  const met = installRules
    ? statMinimumsMet(chosen.map(({ cw, match }) => (match && !unplaced.has(cw) ? catalogName(match, cw.name) : '')), ownField(data, 'stats'), installRules)
    : null;
  for (const [i, { cw, match }] of chosen.entries()) {
    const key = `cyberware:${cw.name}`;
    // S4: the catalog row plus the allowlisted install fields; the client's humanity_cost/type are never stored.
    // #477 (R-S4): a catalog row whose STAT minimum the payload's stats do not meet is bought but seeded uninstalled.
    const uninstalled = unplaced.has(cw) || (match !== null && met !== null && !met[i]);
    const install = uninstalled ? {} : cyberwareInstallFields(cw);
    const itemJson = match
      ? JSON.stringify({ ...parsed(catalogItemJson(match)), ...install, ...chosenChipSkill(cw, catalogName(match, cw.name), installRules, skills) })
      : JSON.stringify({ name: cw.name, ...install });
    if (exceedsItemDataCap(itemJson)) continue;
    // #288: install state lives in the columns.
    const columns = uninstalled ? { equipped: 0 as const, slot: null } : seededInstallColumns(install);
    out.push({
      key: match ? key : unpricedKey('cyberware', cw.name), name: cw.name, category: 'cyberware', itemJson,
      price: match ? priceOf(match) : null, pool: poolOf('cyberware', match), equipped: columns.equipped,
      slot: columns.slot, bucket: 'cyberware', catalogItem: match, quantity: 1,
    });
  }
}

/** A gear/fashion entry in the Market row shape (unequipped, no slot, no install), tried across categories. */
function resolveListed(
  name: string, order: readonly string[], bucket: 'gear' | 'fashion', lookup: CreationLookup,
): ResolvedPurchase | null {
  for (const category of order) {
    const hit = lookup(`${category}:${name}`);
    if (!hit || hit.catalogCategory !== category) continue;
    const itemJson = catalogItemJson(hit.item);
    if (exceedsItemDataCap(itemJson)) return null;
    const rowName = catalogName(hit.item, name);
    return {
      key: `${category}:${rowName}`, name: rowName, category: rowCategory(category), itemJson, price: priceOf(hit.item),
      pool: poolOf(category, hit.item), equipped: 0, slot: null, bucket, catalogItem: hit.item, quantity: 1,
    };
  }
  const first = order[0];
  return {
    key: unpricedKey(first, name), name, category: rowCategory(first), itemJson: JSON.stringify({ name }), price: null,
    pool: poolOf(first, null), equipped: 0, slot: null, bucket, catalogItem: null, quantity: 1,
  };
}

/**
 * #474: an ammunition entry (with a type) as one row holding `creationQty` purchases, item data plus `ammo_type` and
 * `rounds_per_unit` (as the Market checkout stores it). A row the catalog lacks, or a type the row cannot be bought as
 * (`ammoRoundsPerPurchase` null, #252), is one unpriced row.
 */
function resolveAmmo(entry: GearItem, lookup: CreationLookup): ResolvedPurchase | null {
  const hit = lookup(`${AMMO_ORDER[0]}:${entry.name}`);
  const rounds = hit && hit.catalogCategory === 'ammunition' ? ammoRoundsPerPurchase(hit.item, entry.ammo_type) : null;
  if (hit && rounds !== null) {
    const itemJson = JSON.stringify({ ...parsed(catalogItemJson(hit.item)), ammo_type: entry.ammo_type, rounds_per_unit: rounds });
    if (exceedsItemDataCap(itemJson)) return null;
    const rowName = catalogName(hit.item, entry.name);
    return {
      key: `ammunition:${rowName}`, name: rowName, category: 'ammunition', itemJson, price: priceOf(hit.item),
      pool: 'equipment', equipped: 0, slot: null, bucket: 'gear', catalogItem: hit.item, quantity: creationQty(entry),
    };
  }
  return {
    key: unpricedKey('ammunition', entry.name), name: entry.name, category: 'ammunition',
    itemJson: JSON.stringify({ name: entry.name }), price: null, pool: 'equipment', equipped: 0, slot: null,
    bucket: 'gear', catalogItem: null, quantity: 1,
  };
}

/**
 * Every wizard purchase resolved against the catalog, in payload order (weapons, armor, shield, cyberware, gear,
 * fashion). Pure: throws only the fixed unknown-shield and per-room-vehicle ValidationErrors.
 * `installRules` (#477, server seed only): cyberware install rules; a row whose STAT minimum is unmet is seeded
 * uninstalled (`equipped 0`, `slot` null, no install fields) and still bought.
 * `kit` (#486): the role's starting kit; the rows it covers cost nothing.
 * `checkPlacement` (#544): cyberware that finds no free Option Slots is seeded uninstalled too.
 * `skills` (#550, server seed only): a Skill Chip keeps the Skill chosen for it when it can be made for it, else it has none yet.
 * `economy` (#607): the rows that price a weapon of Poor or Excellent quality.
 */
export function resolveCreationPurchases(
  data: CyberpunkCharacter, catalogLookup: CreationLookup, installRules?: CyberwareLookup, kit: readonly KitItem[] = [],
  opts: { checkPlacement?: boolean; skills?: SkillCatalogMap; economy?: readonly EconomyRow[] } = {},
): ResolvedPurchase[] {
  // #476 R-S2 (C4), #587: wrapped once, so every bucket and order list refuses a per-room vehicle the same way.
  const lookup: CreationLookup = key => {
    const hit = catalogLookup(key);
    if (hit && isPerRoomVehicle(hit)) throw new ValidationError(VEHICLE_ERRORS.CREATION);
    return hit;
  };
  const out: ResolvedPurchase[] = [];
  resolveWeapons(data, lookup, out, opts.economy ?? []);
  resolveArmor(data, lookup, out);
  resolveCyberware(data, lookup, out, installRules, opts.checkPlacement, opts.skills);
  for (const entry of data.gear ?? []) {
    // String gear has no structured data (like string weapons/cyberware): skipped.
    if (typeof entry === 'string') continue;
    if (isAmmoEntry(entry)) {
      const row = resolveAmmo(entry, lookup);
      if (row) out.push(row);
      continue;
    }
    const order = entry.category === CREATION_ATTACHMENT_CATEGORY ? ATTACHMENT_FALLBACK_ORDER
      : entry.category === 'Program' ? PROGRAM_ORDER : GEAR_ORDER;
    const row = resolveListed(entry.name, order, 'gear', lookup);
    if (!row) continue;
    // #481: gear stacks. Everything else is one row per unit (as the Market does for shields, cyberware and
    // attachments), so each keeps its own HP, install, jam or loadout state. An unpriced entry is one row.
    const quantity = row.catalogItem === null ? 1 : creationQty(entry);
    if (row.category === 'gear') out.push({ ...row, quantity });
    else for (let i = 0; i < quantity; i++) out.push({ ...row });
  }
  for (const entry of data.fashion ?? []) {
    if (!entry || typeof entry !== 'object' || typeof entry.name !== 'string') continue;
    const row = resolveListed(entry.name, FASHION_ORDER, 'fashion', lookup);
    if (row) out.push(row);
  }
  const covered = kit.length > 0 ? applyKit(out, kit) : out;
  return data.patron ? applyPatron(covered) : covered;
}

/**
 * Purchases of the kit each row covers, and whether an item of the kit has no row. Cyberware counts only when installed.
 * An outfit item matches whatever category its gear entry was found in (`resolveListed`).
 */
function allocateKit(purchases: readonly ResolvedPurchase[], kit: readonly KitItem[]): { covered: Map<number, number>; missing: boolean } {
  const covered = new Map<number, number>();
  let missing = false;
  for (const item of kit) {
    const name = canonicalCyberwareName(item.name);
    let left = item.quantity;
    for (const [i, p] of purchases.entries()) {
      if (left === 0) break;
      const free = p.quantity - (covered.get(i) ?? 0);
      if (free <= 0 || canonicalCyberwareName(p.name) !== name) continue;
      if (item.category === 'gear' ? p.bucket !== 'gear' : p.category !== rowCategory(item.category)) continue;
      if (item.category === 'cyberware' && p.equipped !== 1) continue;
      if (p.quality) continue; // #607: the kit has standard weapons
      if (item.category === 'ammunition' && parsed(p.itemJson).ammo_type !== item.ammo_type) continue;
      // An unpriced entry is one row whatever its count; the kit grants the printed count.
      const taken = p.catalogItem === null ? left : Math.min(left, free);
      covered.set(i, (covered.get(i) ?? 0) + taken);
      left -= taken;
    }
    if (left > 0) missing = true;
  }
  return { covered, missing };
}

function applyKit(purchases: readonly ResolvedPurchase[], kit: readonly KitItem[]): ResolvedPurchase[] {
  const { covered } = allocateKit(purchases, kit);
  return purchases.map((p, i) => {
    const kitQuantity = covered.get(i);
    return kitQuantity === undefined ? p : { ...p, kitQuantity, quantity: Math.max(p.quantity, kitQuantity) };
  });
}

/** #486: true when the build lacks an item of its starting kit. */
export const kitMissing = (purchases: readonly ResolvedPurchase[], kit: readonly KitItem[]): boolean =>
  allocateKit(purchases, kit).missing;

/** Catalog price of what a row holds beyond the kit; an unpriced row costs nothing. */
const boughtCost = (p: ResolvedPurchase): number => (p.price ?? 0) * (p.quantity - (p.kitQuantity ?? 0));

/** #486: Humanity Loss of the installed catalog cyberware, preset at creation (Core PDF p.112, p.118). */
export function installedHumanityLoss(purchases: readonly ResolvedPurchase[]): number {
  return purchases.reduce((sum, p) => (p.category === 'cyberware' && p.equipped === 1
    ? sum + (humanityLossAverage(p.catalogItem?.humanity_loss) ?? 0) * p.quantity : sum), 0);
}

/** The mandatory install of a patron: the first catalog Neural Link the character has installed; -1 when there is none. */
const patronInstallIndex = (purchases: readonly ResolvedPurchase[]): number => purchases.findIndex(
  (p) => p.bucket === 'cyberware' && p.catalogItem !== null && p.equipped === 1 && isPatronInstall(p.name));

export const patronInstallMissing = (purchases: readonly ResolvedPurchase[]): boolean => patronInstallIndex(purchases) === -1;

/**
 * What a patron pays (#483, Core PDF p.119): the mandatory install in full, then up to `PATRON_CYBERWARE_BUDGET` of
 * the other cyberware in payload order, fashionware last (the fashion money can pay for that too).
 */
function applyPatron(purchases: readonly ResolvedPurchase[]): ResolvedPurchase[] {
  const install = patronInstallIndex(purchases);
  const paid = new Map<number, number>();
  let left = PATRON_CYBERWARE_BUDGET;
  for (const pool of ['equipment', 'fashion'] as const) {
    purchases.forEach((p, i) => {
      if (p.bucket !== 'cyberware' || p.pool !== pool || p.price === null) return;
      const cost = boughtCost(p);
      const amount = i === install ? cost : Math.min(left, cost);
      if (i !== install) left -= amount;
      paid.set(i, amount);
    });
  }
  return purchases.map((p, i) => ({ ...p, patronPaid: paid.get(i) ?? 0 }));
}

/** What came out of the patron budget (the free install is not part of it). */
export function patronSpent(purchases: readonly ResolvedPurchase[]): number {
  const install = patronInstallIndex(purchases);
  const sum = purchases.reduce((total, p, i) => (i === install ? total : total + (p.patronPaid ?? 0)), 0);
  return Math.min(sum, PATRON_CYBERWARE_BUDGET); // fractional prices can add up to a hair over
}

const isProgramsRow = (p: ResolvedPurchase): boolean => p.category === 'programs' && p.catalogItem !== null;
const isDeck = (p: ResolvedPurchase): boolean => isProgramsRow(p) && p.catalogItem!.type === 'cyberdeck';

/** A Cyberdeck option bought for a Cyberarm that has no deck to go in it. */
const isArmDeck = (p: ResolvedPurchase): boolean =>
  p.category === 'cyberware' && p.equipped === 1 && p.slot !== null && p.catalogItem !== null && isArmDeckOption(catalogName(p.catalogItem, p.name));

/**
 * #567: each installed Cyberdeck option takes in the next deck bought (Core PDF p.365: the user provides it). An option
 * without a deck is bought but not installed. Returns a new array.
 */
export function linkArmDecks(purchases: readonly ResolvedPurchase[]): ResolvedPurchase[] {
  const out = purchases.slice();
  const free = out.flatMap((p, i) => (isDeck(p) ? [i] : []));
  out.forEach((p, i) => {
    if (!isArmDeck(p)) return;
    const deck = free.shift();
    if (deck === undefined) {
      // #764: without the install marks, since its price still covers the first installation
      const item = parsed(p.itemJson);
      for (const key of ['active', 'location', 'installed_in']) delete item[key];
      out[i] = { ...p, equipped: 0, slot: null, itemJson: JSON.stringify(item) };
      return;
    }
    const inArm = p.slot as Side;
    out[deck] = { ...out[deck], inArm, itemJson: JSON.stringify({ ...parsed(out[deck].itemJson), in_cyberarm: inArm }) };
  });
  return out;
}

/** Installed Cyberdeck options that have no deck to go in them (the wizard asks for one). */
export function armDecksMissing(purchases: readonly ResolvedPurchase[]): number {
  return Math.max(0, purchases.filter(isArmDeck).length - purchases.filter(isDeck).length);
}

/**
 * The first catalog deck bought is equipped; then catalog programs and hardware (not decks, not unpriced), in payload
 * order, are installed on it while they fit its slots (p.197, p.209), one more in a Cyberarm (p.365). A Demon never
 * fits (p.205). A worn Bodyweight Suit holds one 1-slot piece of hardware (p.350). With no deck, or one without slot data, nothing is loaded. Returns a new array.
 */
export function loadDeck(purchases: readonly ResolvedPurchase[]): ResolvedPurchase[] {
  const deckIndex = purchases.findIndex(isDeck);
  if (deckIndex === -1) return purchases.slice();
  const deck = purchases[deckIndex];
  const slots = deckSlots(deck.catalogItem as unknown as NetrunnerProgram, deck.inArm !== undefined) ?? 0;
  let used = 0;
  let suit = wearsSuit(purchases.map((p) => ({ item_category: p.category, item_key: p.key, item_name: p.name, item_data: p.itemJson, equipped: p.equipped })));
  return purchases.map((p, i) => {
    if (i === deckIndex) return { ...p, equipped: 1 };
    if (!isProgramsRow(p) || isDeck(p) || p.catalogItem!.type === 'demon') return p;
    const held = suit && fitsSuit(p.catalogItem!);
    if (held) suit = false;
    const cost = held ? 0 : slotCostOf(p.catalogItem!);
    if (used + cost > slots) return p;
    used += cost;
    return { ...p, equipped: 1, onDeck: deckIndex };
  });
}

export interface CreationTotals { equipment: number; fashion: number }

/** Catalog spend per budget pool: price per purchase x quantity, less the starting kit and what a patron pays (unpriced rows cost nothing). */
export function creationTotals(purchases: readonly ResolvedPurchase[]): CreationTotals {
  let equipment = 0;
  let fashion = 0;
  for (const p of purchases) {
    if (p.price === null) continue;
    const cost = boughtCost(p) - (p.patronPaid ?? 0);
    if (p.pool === 'fashion') fashion += cost;
    else equipment += cost;
  }
  return { equipment, fashion };
}

/**
 * The creation money by method: the Complete Package has the equipment and the fashion budget (p.105, p.106), a guided
 * character only the extra cash on top of the kit (#486, p.99).
 */
export function creationBudget(method: unknown): CreationTotals {
  return guidedMethod(method) ? { equipment: GUIDED_CASH, fashion: 0 } : { equipment: EQUIPMENT_BUDGET, fashion: FASHION_BUDGET };
}

/**
 * What each budget pays (#481): the fashion money pays fashion first, and what it does not cover (`spill`) comes out
 * of the equipment money, which may buy fashion too (Core PDF p.43). Unspent fashion money is lost (p.106).
 */
export function creationCharge(totals: CreationTotals, budget: CreationTotals): CreationTotals & { spill: number } {
  const spill = Math.max(0, totals.fashion - budget.fashion);
  return { equipment: totals.equipment + spill, fashion: totals.fashion - spill, spill };
}

/** Hard creation budgets (p.99, p.105, p.106): a build the budgets cannot pay together is refused. */
export function exceedsCreationBudget(totals: CreationTotals, budget: CreationTotals): boolean {
  return creationCharge(totals, budget).equipment > budget.equipment;
}

/**
 * Equipment money paid per purchase of each row, which is what a sale gives back (#481). The fashion money is used up
 * in payload order and never becomes cash, and neither does a patron's (#483) or the starting kit (#486): a row they pay
 * in full is null, a row they pay in part keeps the rest.
 */
export function cashPaid(purchases: readonly ResolvedPurchase[], budget: CreationTotals): (number | null)[] {
  let pool = budget.fashion;
  return purchases.map((p) => {
    const patron = p.patronPaid ?? 0;
    if (p.price === null || (p.pool !== 'fashion' && patron === 0 && !p.kitQuantity)) return p.price;
    let rest = boughtCost(p) - patron;
    if (p.pool === 'fashion') {
      const covered = Math.min(pool, rest);
      pool -= covered;
      rest -= covered;
    }
    return rest === 0 ? null : Math.floor(rest / p.quantity);
  });
}
