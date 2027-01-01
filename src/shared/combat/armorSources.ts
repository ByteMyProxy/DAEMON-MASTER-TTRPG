/**
 * Armor SP sources (#270), shared by server and renderer. Pure: callers pass parsed rows and live catalog items.
 *
 * Rules: Core p.343/p.821 (per location the highest SP source counts; a hit that gets through ablates every
 * source covering the location) and p.409 (cyberware armor covers head and body, ablates, recovers with rest).
 *
 * Trust order for a worn row (first match wins):
 *   1. live catalog row: it alone decides SP and coverage (item_data only gives `current_sp` and a slot hint);
 *   2. stored `sp` in item_data (server-written at checkout from a catalog row since gone);
 *   3. legacy wizard snapshot (`head_sp`/`body_sp`, written only by seeds before #270);
 *   4. anything else: no SP; coverage from item_data `covers`/`is_set`, else its `slot`.
 * Each location has an SP of its own (#613, Core PDF p.350, p.362-368): a row that covers head and body gives one source per
 * location, and its `current_sp` is a number while both are the same, `{head, body}` once they differ.
 * Every item_data input is untrusted: read only through `asObject`/`ownValue`.
 */
import { isShield } from '../data/shields.js';
import { readCyberwareCondition } from '../data/cyberwareCondition.js';
import { asObject, ownValue } from '../utils/rawObject.js';

export type ArmorLocation = 'head' | 'body';
export type ArmorSlot = 'head' | 'body' | 'set';

export interface ArmorSource {
  kind: 'worn' | 'cyberware' | 'legacy' | 'npc';
  inventoryId: string | null;
  name: string;
  covers: readonly ArmorLocation[];
  current: number;
  max: number;
  penalty?: number;
}

export interface WornRowInput {
  itemData: unknown;
  slot: string | null;
  catalogItem: Record<string, unknown> | null;
}

export const MAX_ARMOR_SP = 50;

const MAX_DESCRIPTION_CHARS = 2000;
const ARMOUR_WORD = /\barmou?r/i;
const DESCRIPTION_SP = /\bSP\s?(\d{1,2})\b/gi;

type Obj = Record<string, unknown>;

const isArmorSlot = (v: unknown): v is ArmorSlot => v === 'head' || v === 'body' || v === 'set';
const isPlain = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
const validSp = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_ARMOR_SP;

/** item_data (object or JSON string) as a plain object; anything else is `{}`. */
const readObj = (itemData: unknown): object => asObject(itemData) ?? {};

/** A stored `current_sp`: floored and clamped to [0, max]; non-numeric or non-finite means full. */
export function clampCurrentSp(value: unknown, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return max;
  return Math.min(max, Math.max(0, Math.floor(value)));
}

/** SP of one armor row at one location. */
export interface ArmorPart { loc: ArmorLocation; current: number; max: number }

const partsOf = (stored: unknown, max: number, covers: readonly ArmorLocation[]): ArmorPart[] =>
  covers.map((loc) => ({ loc, current: clampCurrentSp(isPlain(stored) ? ownValue(stored, loc) : stored, max), max }));

/** What is stored as `current_sp` for ALL locations of a row: one number while they are the same. */
export function storedSp(parts: readonly ArmorPart[]): number | Partial<Record<ArmorLocation, number>> {
  if (parts.every((p) => p.current === parts[0].current)) return parts[0].current;
  return Object.fromEntries(parts.map((p) => [p.loc, p.current]));
}

/** "SP 8/11", or both locations by name once they differ; null when nothing is lost. */
export function lostSpText(parts: readonly ArmorPart[]): string | null {
  if (parts.every((p) => p.current >= p.max)) return null;
  if (parts.every((p) => p.current === parts[0].current)) return `SP ${parts[0].current}/${parts[0].max}`;
  return `SP ${parts.map((p) => `${p.loc} ${p.current}/${p.max}`).join(', ')}`;
}

/** Valid `covers` as head/body in that order, or null (not an array, empty, or a non-location member). */
function validCovers(v: unknown): ArmorLocation[] | null {
  if (!Array.isArray(v) || v.length === 0) return null;
  if (!v.every(m => m === 'head' || m === 'body')) return null;
  const out: ArmorLocation[] = [];
  if (v.includes('head')) out.push('head');
  if (v.includes('body')) out.push('body');
  return out;
}

/** Allowed slots from an object's own `is_set`/`covers`; [] when neither is valid. */
function slotsFromShape(o: object): ArmorSlot[] {
  if (ownValue(o, 'is_set') === true) return ['set'];
  return validCovers(ownValue(o, 'covers')) ?? [];
}

type RowFacts =
  | { tier: 'catalog' | 'stored'; facts: object; data: object }
  | { tier: 'snapshot'; data: object; snapshotSlot: ArmorSlot | null }
  | { tier: 'other'; data: object };

function rowFacts(r: WornRowInput): RowFacts {
  const data = readObj(r.itemData);
  if (r.catalogItem) return { tier: 'catalog', facts: r.catalogItem, data };
  if (ownValue(data, 'sp') !== undefined) return { tier: 'stored', facts: data, data };
  if (ownValue(data, 'head_sp') !== undefined || ownValue(data, 'body_sp') !== undefined) {
    const itemSlot = ownValue(data, 'slot');
    const snapshotSlot = isArmorSlot(r.slot) ? r.slot : isArmorSlot(itemSlot) ? itemSlot : null;
    return { tier: 'snapshot', data, snapshotSlot };
  }
  return { tier: 'other', data };
}

function allowedFromFacts(f: RowFacts): ArmorSlot[] {
  switch (f.tier) {
    case 'catalog':
    case 'stored':
      return isShield(f.facts) ? [] : slotsFromShape(f.facts);
    case 'snapshot':
      if (isShield(f.data)) return [];
      return f.snapshotSlot ? [f.snapshotSlot] : [];
    case 'other': {
      if (isShield(f.data)) return [];
      const shaped = slotsFromShape(f.data);
      if (shaped.length > 0) return shaped;
      const itemSlot = ownValue(f.data, 'slot');
      return isArmorSlot(itemSlot) ? [itemSlot] : [];
    }
  }
}

/** Slots the row may be worn in (empty: not wearable as worn armor, e.g. a shield). */
export function allowedArmorSlots(r: WornRowInput): ArmorSlot[] {
  return allowedFromFacts(rowFacts(r));
}

/**
 * The slot the row is worn in. A forced slot is returned only when allowed (else null; the caller refuses it).
 * Without one: a single allowed slot; for an either-slot row the column slot, then item_data `slot`, then a single
 * stored item_data `covers` member, then body.
 */
export function resolveArmorSlot(r: WornRowInput, forced?: string): ArmorSlot | null {
  const f = rowFacts(r);
  const allowed = allowedFromFacts(f);
  if (forced !== undefined) return (allowed as string[]).includes(forced) ? (forced as ArmorSlot) : null;
  if (allowed.length === 0) return null;
  if (allowed.length === 1) return allowed[0];
  const ok = (v: unknown): v is ArmorSlot => isArmorSlot(v) && allowed.includes(v);
  if (ok(r.slot)) return r.slot;
  const itemSlot = ownValue(f.data, 'slot');
  if (ok(itemSlot)) return itemSlot;
  const storedCovers = ownValue(f.data, 'covers');
  if (Array.isArray(storedCovers) && storedCovers.length === 1 && ok(storedCovers[0])) return storedCovers[0];
  return 'body';
}

/** Locations the worn row covers, from its one resolved slot (`set` = head and body). */
export function wornArmorCovers(r: WornRowInput): ArmorLocation[] {
  const slot = resolveArmorSlot(r);
  if (slot === null) return [];
  return slot === 'set' ? ['head', 'body'] : [slot];
}

/** Snapshot max SP at one location (`{current, max}` object), floored and clamped 0-50; null when unusable. */
function snapshotMax(data: object, loc: ArmorLocation): number | null {
  const entry = ownValue(data, `${loc}_sp`);
  if (!isPlain(entry)) return null;
  const max = ownValue(entry, 'max');
  if (typeof max !== 'number' || !Number.isFinite(max)) return null;
  return Math.min(MAX_ARMOR_SP, Math.max(0, Math.floor(max)));
}

/** SP of a worn armor row per location it covers; empty when it is no SP source (shield, no valid SP). */
export function wornArmorParts(r: WornRowInput): ArmorPart[] {
  const f = rowFacts(r);
  let max: number | null = null;
  switch (f.tier) {
    case 'catalog':
    case 'stored': {
      if (isShield(f.facts)) return [];
      const sp = ownValue(f.facts, 'sp');
      max = validSp(sp) ? sp : null;
      break;
    }
    case 'snapshot': {
      if (isShield(f.data)) return [];
      if (f.snapshotSlot === 'set') {
        const head = snapshotMax(f.data, 'head');
        const body = snapshotMax(f.data, 'body');
        max = head !== null && head === body ? head : null;
      } else if (f.snapshotSlot) {
        max = snapshotMax(f.data, f.snapshotSlot);
      }
      break;
    }
    case 'other':
      return [];
  }
  return max === null ? [] : partsOf(ownValue(f.data, 'current_sp'), max, wornArmorCovers(r));
}

/** Max SP from an object's valid `sp`, else an armour-mentioning description with exactly one distinct SP value. */
function cyberwareMaxSp(o: object): number | null {
  const sp = ownValue(o, 'sp');
  if (validSp(sp)) return sp;
  const raw = ownValue(o, 'description');
  if (typeof raw !== 'string') return null;
  const text = raw.slice(0, MAX_DESCRIPTION_CHARS);
  if (!ARMOUR_WORD.test(text)) return null;
  const values = new Set<number>();
  for (const m of text.matchAll(DESCRIPTION_SP)) values.add(Number(m[1]));
  if (values.size !== 1) return null;
  const [value] = values;
  return validSp(value) ? value : null;
}

/**
 * SP of a cyberware row at head and body (it covers both), empty when it is not armor. A live catalog row alone decides max SP; only
 * without one is item_data read for it. `current_sp` and `destroyed` always come from item_data.
 */
export function cyberwareArmorParts(itemData: unknown, catalogItem?: Record<string, unknown> | null): ArmorPart[] {
  const data = readObj(itemData);
  if (readCyberwareCondition(data).destroyed) return [];
  const max = cyberwareMaxSp(catalogItem ?? data);
  return max === null ? [] : partsOf(ownValue(data, 'current_sp'), max, ['head', 'body']);
}

const kindRank = (s: ArmorSource): number => (s.kind === 'cyberware' ? 1 : 0);

/** Order: higher current, worn before cyberware, higher max, then name. */
function better(a: ArmorSource, b: ArmorSource): boolean {
  if (a.current !== b.current) return a.current > b.current;
  if (kindRank(a) !== kindRank(b)) return kindRank(a) < kindRank(b);
  if (a.max !== b.max) return a.max > b.max;
  return a.name < b.name;
}

/** The SP at a location: the best covering source (sources at 0 count); none -> 0 with no source. */
export function effectiveSp(
  sources: readonly ArmorSource[],
  loc: ArmorLocation,
): { current: number; max: number; source: ArmorSource | null } {
  let best: ArmorSource | null = null;
  for (const s of sources) {
    if (!s.covers.includes(loc)) continue;
    if (best === null || better(s, best)) best = s;
  }
  return best ? { current: best.current, max: best.max, source: best } : { current: 0, max: 0, source: null };
}
