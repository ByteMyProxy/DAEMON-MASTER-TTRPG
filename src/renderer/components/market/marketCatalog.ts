import { exoticRuleLines } from '@shared/combat/exoticRules';
import {
  getAmmunition, getArmor, getCyberware, getEconomy, getFashion, getGear, getNetrunnerPrograms, getVehicles, getWeaponAttachments, getWeapons,
} from '@shared/data/GameDataLoader';
import { ammoFamily, ammoRoundsPerPurchase, ammoUnitText, isAmmoType, purchasableAmmoTypes } from '@shared/data/ammoUnit';
import { firesRound, loadsOf, namedWeapon } from '@shared/data/cyberweapon';
import { underbarrelOf } from '@shared/data/attachments';
import { feedOf, type Feed } from '@shared/data/magazine';
import { upgradeOf } from '@shared/data/vehicleUpgrades';
import { onboardWeapon, readVehicleWeapon } from '@shared/data/vehicleWeapons';
import { otherQualities, type BoughtQuality } from '@shared/data/weaponQuality';
import { isUnpricedKey } from '@shared/data/unpricedKey';
import { canonicalCyberwareName } from '@shared/utils/cyberware';
import { isMedicalGradeRow } from '@shared/data/cyberwareCondition';
import type { CyberwareLookup } from '@shared/data/cyberwareInstall';
import { isPerRoomVehicle, minRooms, withRooms } from '@shared/data/vehicles';
import type { CartItem } from '@/state/cartStore';

export interface CatalogEntry {
  itemKey: string;
  /** Unique per list line: `itemKey|ammoType` for ammunition (#474), `itemKey|quality` for a Poor or Excellent weapon (#607), else itemKey. */
  lineKey: string;
  /** #607: a weapon of this quality, with its price and price category; absent = standard. */
  quality?: BoughtQuality;
  /** #474: ammunition type of an ammo entry. */
  ammoType?: string;
  /** #474: fixed unit text of an ammo entry ('per 10 rounds' or 'each'). */
  unitText?: string;
  name: string;
  cost: number;
  category: string;
  availability?: string;
  covers?: ('head' | 'body')[];
  is_set?: boolean;
  // stat fields (category-dependent)
  description?: string;
  damage?: string;
  rof?: number;
  /** #598: what is special about an exotic weapon. */
  rules?: string[];
  sp?: number;
  hp?: number;
  humanity_loss?: string;
  install?: string;
  cyberware_type?: string;
  foundational?: boolean;
  slots_provided?: number;
  slot_cost?: number;
  requires?: string;
  max_per_character?: number;
  paired?: boolean;
  /** Catalog source tag; 'template' marks a #258 example row. */
  source?: string;
  /** #587: what a vehicle can do, as printed, one part each. */
  vehicle?: string[];
  sdp?: number;
  /** #587: a craft priced per room; `cost` is then the price of its fewest rooms. */
  craft?: CartItem['craft'];
  /** #587: why it cannot be bought at all. */
  refused?: string;
}

export interface CatalogData {
  [category: string]: Array<Record<string, unknown>>;
}

// Catalog categories that have a cost field and are purchaseable
export const PURCHASEABLE_CATEGORIES = [
  'weapons', 'armor', 'gear', 'cyberware', 'programs', 'fashion', 'ammunition', 'weapon-attachments', 'vehicles',
];

/** #254: the purchasable categories of the shared, validated catalog snapshot (no separate /api/catalog fetch). */
export function snapshotCategories(): CatalogData {
  const rows = (items: readonly object[]) => items as unknown as Array<Record<string, unknown>>;
  return {
    weapons: rows(getWeapons()),
    armor: rows(getArmor()),
    gear: rows(getGear()),
    cyberware: rows(getCyberware()),
    programs: rows(getNetrunnerPrograms()),
    fashion: rows(getFashion()),
    ammunition: rows(getAmmunition()),
    'weapon-attachments': rows(getWeaponAttachments()),
    vehicles: rows(getVehicles()),
  };
}

/* ── Data utilities ─────────────────────────────────────────────────────────── */

function normalizeCost(item: Record<string, unknown>): number {
  const cost = item.cost;
  if (typeof cost === 'number' && Number.isFinite(cost)) return cost;
  return 0;
}

function normalizeAvailability(item: Record<string, unknown>): string | undefined {
  const av = item.availability;
  return typeof av === 'string' ? av : undefined;
}

/** #587: a vehicle priced per room, as it is sold with its fewest rooms, or why it is not; undefined for any other item. */
function craftOf(item: Record<string, unknown>, category: string): { sold: Record<string, unknown>; craft: NonNullable<CartItem['craft']> } | string | undefined {
  const hit = { item, catalogCategory: category };
  if (!isPerRoomVehicle(hit)) return undefined;
  const sold = withRooms(hit, minRooms(item) ?? undefined);
  return typeof sold === 'string' ? sold : { sold: sold.item, craft: { row: item, rooms: sold.rooms } };
}

/** The printed numbers of a vehicle (Core PDF p.191-192), those there are. */
function vehicleFacts(item: Record<string, unknown>): string[] {
  const n = (k: string): number | undefined => (typeof item[k] === 'number' ? item[k] : undefined);
  const [seats, move, mph, kph] = [n('seats'), n('combat_move'), n('narrative_mph'), n('narrative_kph')];
  return [
    ...(seats === undefined ? [] : [`Seats: ${seats}${item.per_room === true ? ' per room' : ''}`]),
    ...(move === undefined ? [] : [`MOVE in combat: ${move}`]),
    ...(mph === undefined || kph === undefined ? [] : [`Speed: ${mph} MPH / ${kph} KPH`]),
  ];
}

export function buildCatalogEntries(catalogData: CatalogData): CatalogEntry[] {
  const entries: CatalogEntry[] = [];
  const seen = new Set<string>();
  const economy = getEconomy();
  for (const [category, items] of Object.entries(catalogData)) {
    if (!PURCHASEABLE_CATEGORIES.includes(category)) continue;
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      const name = item.name as string;
      if (!name) continue;
      const cost = normalizeCost(item);
      if (cost <= 0) continue;
      const itemKey = `${category}:${name.toLowerCase()}`;
      // #474: an ammo row is one line per purchasable type (none -> no line, #252); any other row is one line.
      const built = craftOf(item, category); // #587
      const lines: Array<Pick<CatalogEntry, 'lineKey' | 'ammoType' | 'unitText' | 'quality'> & { sold?: Record<string, unknown> }> = category === 'ammunition'
        ? purchasableAmmoTypes(item).map(t => ({
            lineKey: `${itemKey}|${t}`, ammoType: t, unitText: ammoUnitText(ammoRoundsPerPurchase(item, t)!),
          }))
        : [{ lineKey: itemKey }, ...otherQualities(item, category, economy).map(({ quality, item: sold }) => ({ lineKey: `${itemKey}|${quality}`, quality, sold }))];
      for (const { sold = typeof built === 'object' ? built.sold : item, ...line } of lines) {
        if (seen.has(line.lineKey)) continue;
        seen.add(line.lineKey);
        const covers = category === 'armor' && Array.isArray(item.covers)
          ? (item.covers as unknown[]).filter((v): v is 'head' | 'body' => v === 'head' || v === 'body')
          : undefined;
        const is_set = category === 'armor' && item.is_set === true ? true : undefined;
        const description = typeof item.description === 'string' ? item.description : undefined;
        entries.push({
          itemKey,
          ...line,
          name,
          cost: normalizeCost(sold),
          category,
          ...(typeof item.source === 'string' ? { source: item.source } : {}),
          availability: normalizeAvailability(sold),
          covers,
          is_set,
          description,
          // weapons
          ...(category === 'weapons' && {
            damage: typeof item.damage === 'string' ? item.damage : undefined,
            rof: typeof item.rof === 'number' ? item.rof : undefined,
            ...(category === 'weapons' && item.type === 'exotic' ? { rules: exoticRuleLines(item) } : {}),
          }),
          // armor
          ...(category === 'armor' && {
            sp: typeof item.sp === 'number' ? item.sp : undefined,
            hp: typeof item.hp === 'number' ? item.hp : undefined,
          }),
          // cyberware
          ...(category === 'cyberware' && {
            humanity_loss: typeof item.humanity_loss === 'string' ? item.humanity_loss : undefined,
            install: typeof item.install === 'string' ? item.install : undefined,
            cyberware_type: typeof item.type === 'string' ? item.type : undefined,
            foundational: item.foundational === true ? true : undefined,
            slots_provided: typeof item.slots_provided === 'number' ? item.slots_provided : undefined,
            slot_cost: typeof item.slot_cost === 'number' ? item.slot_cost : undefined,
            requires: typeof item.requires === 'string' ? item.requires : undefined,
            max_per_character: typeof item.max_per_character === 'number' ? item.max_per_character : undefined,
            paired: item.paired === true ? true : undefined,
          }),
          ...(category === 'vehicles' && {
            sdp: typeof item.sdp === 'number' ? item.sdp : undefined,
            vehicle: vehicleFacts(item),
            ...(typeof built === 'object' && { craft: built.craft }),
            ...(typeof built === 'string' && { refused: built }),
          }),
          // weapon attachments (#474)
          ...(category === 'weapon-attachments' && {
            slot_cost: typeof item.slot_cost === 'number' ? item.slot_cost : undefined,
          }),
        });
      }
    }
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

/** #597: an owned weapon whose ammunition the Market can pick out. */
export interface AmmoWeapon { name: string; feed: Omit<Feed, 'size'> }

/** #597: the owned weapons that are known to be fed, implants with a built-in gun (#553), underbarrels (#606) and the weapons of a vehicle (#594) too, one per catalog row, by name. */
export function ammoWeapons(items: readonly { item_key: string; item_name: string; item_category: string }[], lookup: CyberwareLookup): AmmoWeapon[] {
  const byName = new Map<string, AmmoWeapon>();
  const weapons = getWeapons();
  const economy = getEconomy();
  for (const item of items) {
    if (isUnpricedKey(item.item_key)) continue;
    if (item.item_category === 'cyberware') {
      const holds = lookup(item.item_name)?.holds;
      const feed = holds?.what === 'round' ? loadsOf(namedWeapon(weapons, holds.weapon)) : null;
      if (feed) byName.set(canonicalCyberwareName(item.item_name), { name: item.item_name, feed });
    }
    if (item.item_category === 'weapon-attachments') { // #606: a launcher or shotgun under the barrel
      const under = underbarrelOf(getWeaponAttachments().find((a) => canonicalCyberwareName(a.name) === canonicalCyberwareName(item.item_name)), weapons);
      if (under) byName.set(canonicalCyberwareName(item.item_name), { name: item.item_name, feed: under.feed });
    }
    if (item.item_category === 'gear') { // #594: a weapon that is part of a vehicle
      const upgrade = upgradeOf(item, economy);
      const spec = upgrade ? readVehicleWeapon(upgrade) : null;
      const feed = spec?.kind === 'onboard' ? onboardWeapon(spec, weapons).feed : null;
      if (feed) byName.set(canonicalCyberwareName(item.item_name), { name: item.item_name, feed });
    }
    if (item.item_category !== 'weapons') continue;
    const name = canonicalCyberwareName(item.item_name);
    const weapon = byName.has(name) ? undefined : weapons.find((w) => canonicalCyberwareName(w.name) === name);
    const feed = feedOf(weapon);
    if (weapon && feed) byName.set(name, { name: weapon.name, feed });
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** #597: whether a line of ammunition goes into that weapon, by the rule of the reload. */
export const fitsWeapon = (entry: Pick<CatalogEntry, 'name' | 'ammoType'>, feed: AmmoWeapon['feed']): boolean =>
  isAmmoType(entry.ammoType)
  && firesRound(feed, { name: entry.name, compatible_ammo_types: [ammoFamily(entry.ammoType)] }, { ammo_type: entry.ammoType });

/** A cart line as the cart store takes it (quantity is set by the store). */
export type CartLine = Omit<CartItem, 'quantity'>;

/** A stored wishlist row (`item_data` is the catalog row JSON at the time it was wishlisted). */
export interface WishlistRow {
  item_key: string;
  item_name: string;
  item_data: string;
}

/**
 * #474 A1: the cart line for a wishlist row. The wishlist is per catalog row and has no ammo type, so an ammunition
 * row goes into the cart only when it has exactly one purchasable type; otherwise (0 or 2+ types, or unreadable
 * item_data) the player chooses the type in the Market. Any other row: cost and category from item_data (defaults
 * 0 / 'gear'); paired cyberware as a two-copy pair, as from the catalog (#288). A vehicle is read from the live catalog, and a craft
 * built from rooms goes in with its fewest (#587).
 */
export function wishlistCartLine(item: WishlistRow): { line: CartLine } | { chooseType: true } | { refused: string } {
  let data: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(item.item_data);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
  } catch { /* data stays null */ }
  const cost = data !== null && typeof data.cost === 'number' ? data.cost : 0;
  const availability = data !== null && typeof data.availability === 'string' ? { availability: data.availability } : {};
  if (item.item_key.startsWith('ammunition:')) {
    const types = data === null ? [] : purchasableAmmoTypes(data);
    if (types.length !== 1) return { chooseType: true };
    const t = types[0];
    return {
      line: {
        itemKey: item.item_key, lineKey: `${item.item_key}|${t}`, name: item.item_name, cost, category: 'ammunition', ...availability,
        ammoType: t, unitText: ammoUnitText(ammoRoundsPerPurchase(data!, t)!),
      },
    };
  }
  if (item.item_key.startsWith('vehicles:')) {
    const row = (getVehicles() as unknown as Record<string, unknown>[]).find((v) => `vehicles:${String(v.name).toLowerCase()}` === item.item_key.toLowerCase()) ?? data ?? {};
    const built = craftOf(row, 'vehicles');
    if (typeof built === 'string') return { refused: built };
    const sold = built?.sold ?? row;
    return { line: {
      itemKey: item.item_key, lineKey: item.item_key, name: item.item_name, cost: normalizeCost(sold), category: 'vehicles',
      ...(typeof sold.availability === 'string' ? { availability: sold.availability } : {}), ...(built && { craft: built.craft }),
    } };
  }
  let category = 'gear';
  if (data !== null && typeof data.category === 'string') category = data.category;
  else if (data !== null && typeof data.type === 'string') category = data.type;
  const paired = item.item_key.startsWith('cyberware:') && data !== null && data.paired === true;
  return {
    line: { itemKey: item.item_key, lineKey: item.item_key, name: item.item_name, cost, category, ...availability, ...(paired && { paired: true }) },
  };
}

/** The checkout payload of the cart lines: only itemKey, quantity and what the line is bought as (ammoType, quality, rooms). */
export function checkoutLines(items: readonly Pick<CartItem, 'itemKey' | 'quantity' | 'ammoType' | 'quality' | 'craft'>[]): Array<{ itemKey: string; quantity: number; ammoType?: string; quality?: BoughtQuality; rooms?: number }> {
  return items.map(i => ({ itemKey: i.itemKey, quantity: i.quantity, ...(i.ammoType !== undefined && { ammoType: i.ammoType }), ...(i.quality !== undefined && { quality: i.quality }), ...(i.craft !== undefined && { rooms: i.craft.rooms }) }));
}

/** Owned rows of a catalog item that count toward its `max_per_character`: a medical-grade part does not (#316). */
export function ownedCopies(items: readonly { item_key: string; item_name: string; item_data: string | null }[], itemKey: string): number {
  return items.filter((i) => i.item_key === itemKey && !isMedicalGradeRow(i.item_name, i.item_data)).length;
}

/** `max_per_character` of a catalog item, plus the places an owned mount adds for it (#554). */
export function ownedLimit(
  entry: Pick<CatalogEntry, 'name' | 'category' | 'max_per_character'>,
  items: readonly { item_category: string; item_name: string }[],
  lookup: CyberwareLookup,
): number | undefined {
  if (entry.max_per_character === undefined || entry.category !== 'cyberware') return entry.max_per_character;
  const places = items.map((i) => {
    const mount = i.item_category === 'cyberware' ? lookup(i.item_name)?.mount : undefined;
    return mount?.foundation.toLowerCase() === entry.name.toLowerCase() ? mount.sides.length : 0;
  });
  return entry.max_per_character + Math.max(0, ...places);
}
