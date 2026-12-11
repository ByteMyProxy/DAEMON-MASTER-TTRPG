/**
 * Cyberware install state shared by server and renderer (issue #288).
 *
 * Installed = `equipped = 1`; side = `slot` ('left' | 'right' | NULL). An option's parent is derived
 * from its catalog `requires` plus its side; nothing else is persisted. Rules come from the catalog
 * (via `makeCyberwareLookup`), else from validated row `item_data` fields.
 *
 * Every name- or key-indexed structure here is a Map, so a row named `constructor` or `__proto__`
 * is just a name. Names are compared and keyed by `canonicalCyberwareName` (NFKC, trim, lowercase),
 * the same form the Humanity Loss lookup uses. All functions are pure.
 */
import { FOUNDATION_SLOTS, canonicalCyberwareName as canon } from '../utils/cyberware.js';
import { isMedicalGradeRow, readCyberwareCondition } from './cyberwareCondition.js';
import { isUnpricedKey } from './unpricedKey.js';

export interface CyberwareRowInput {
  id: string;
  item_name: string;
  /** #473: an `unpriced:` key never takes catalog install rules by name (only its own item_data). */
  item_key?: string | null;
  item_data: string | null;
  equipped: number;
  slot: string | null;
  acquired_at?: string;
}

export type Side = 'left' | 'right';

export type InactiveReason =
  | 'needs_pair' | 'parent_missing' | 'parent_not_working' | 'cross_slot_missing' | 'destroyed' | 'invalid_placement';

export type InstallError =
  | 'already_installed' | 'side_required' | 'side_not_allowed' | 'side_taken' | 'max_per_character'
  | 'parent_missing' | 'no_free_slots' | 'cross_slot_missing' | 'pair_needs_two' | 'already_on_side'
  | 'duplicate_in_parent' | 'limb_options_overflow' | 'destroyed' | 'parent_destroyed' | 'parent_medical_grade';

/** Validated rule fields. `name` is the canonical catalog spelling (first entry wins), else the row name. */
interface CyberwareRules {
  name: string;
  foundational?: true;
  paired?: true;
  meat_limb?: true;
  chipware_socket?: true;
  chipware?: true;
  slot_cost?: number;
  slots_provided?: number;
  max_per_character?: number;
  requires?: string;
  cross_slots?: string[];
}

export type CyberwareLookup = (name: string) => CyberwareRules | undefined;

export interface CyberwareState {
  id: string;
  /** Canonical name (`rules.name`). */
  name: string;
  rules: CyberwareRules;
  installed: boolean;
  side: Side | null;
  /** True when this item must carry a side (sided foundation, option of a sided parent, meat_limb option). */
  needsSide: boolean;
  /** Key of the parent instance this option resolves to (also set for overflow children), else null. */
  parentKey: string | null;
  /** Key of the foundation instance this row owns or pools into, else null. */
  instanceKey: string | null;
  /** Keys of foundation instances in which a cross slot was taken. */
  crossKeys: string[];
  working: boolean;
  inactiveReason?: InactiveReason;
  acquired_at: string;
  /** `item_data.destroyed === true` (own key), or the `isDestroyed` option (#293). */
  destroyed: boolean;
  /** `isMedicalGradeRow`: 0 option slots, hosts no option (#293, Core p.893). */
  medicalGrade: boolean;
}

export interface FoundationInstance {
  key: string;
  name: string;
  side: Side | null;
  capacity: number;
  used: number;
  free: number;
  children: CyberwareState[];
  ownerIds: string[];
  /** True for a Chipware Socket pool (exempt from the duplicate-in-parent rule). */
  pooled: boolean;
  /** True when an owner is medical-grade (0 option slots, hosts no option). */
  medicalGrade: boolean;
  /** True when EVERY owner is destroyed (a pooled socket degrades only when all sockets are). */
  destroyed: boolean;
}

type InstallResult = { ok: true; side: Side | null } | { ok: false; reason: InstallError };

const FOUNDATION_SLOT_MAP: ReadonlyMap<string, number> = new Map(
  Object.entries(FOUNDATION_SLOTS).map(([k, v]) => [canon(k), v]),
);

interface RawObject { readonly [field: string]: unknown }

function isRawObject(v: unknown): v is RawObject {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function intIn(v: unknown, min: number, max: number): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : undefined;
}

/**
 * Core Rulebook: a character has two eyes, two arms and two legs. The extracted catalog can omit
 * `max_per_character` on these foundations (the base JSON carries it), which would make them unsided
 * and pool both copies into one slot counter, so the sided foundations get a default of 2.
 */
const SIDED_FOUNDATION_NAMES: ReadonlySet<string> = new Set(['cybereye', 'cyberarm', 'cyberleg']);

function defaultMaxPerCharacter(name: string, foundational: boolean): number | undefined {
  return foundational && SIDED_FOUNDATION_NAMES.has(canon(name)) ? 2 : undefined;
}

/** Copies only valid rule fields; an invalid field counts as absent. */
function sanitizeRules(name: string, src: RawObject): CyberwareRules {
  const r: CyberwareRules = { name };
  if (src.foundational === true) r.foundational = true;
  if (src.paired === true) r.paired = true;
  if (src.meat_limb === true) r.meat_limb = true;
  if (src.chipware_socket === true) r.chipware_socket = true;
  if (src.chipware === true) r.chipware = true;
  const slotCost = intIn(src.slot_cost, 0, 10);
  if (slotCost !== undefined) r.slot_cost = slotCost;
  const slotsProvided = intIn(src.slots_provided, 0, 10);
  if (slotsProvided !== undefined) r.slots_provided = slotsProvided;
  const max = intIn(src.max_per_character, 1, 10) ?? defaultMaxPerCharacter(name, r.foundational === true);
  if (max !== undefined) r.max_per_character = max;
  const requires = src.requires;
  if (typeof requires === 'string' && requires.length > 0 && requires.length <= 200) r.requires = requires;
  const cross = src.cross_slots;
  if (Array.isArray(cross) && cross.length <= 5 && cross.every(e => typeof e === 'string' && e.length <= 200)) {
    r.cross_slots = [...(cross as string[])];
  }
  return r;
}

/** Catalog lookup by canonical name; first entry per canonical name wins; junk entries are skipped. */
export function makeCyberwareLookup(items: readonly unknown[]): CyberwareLookup {
  const map = new Map<string, CyberwareRules>();
  for (const item of items) {
    if (!isRawObject(item) || typeof item.name !== 'string') continue;
    const key = canon(item.name);
    if (!map.has(key)) map.set(key, sanitizeRules(item.name, item));
  }
  return (name: string) => (typeof name === 'string' ? map.get(canon(name)) : undefined);
}

/** Wizard/creation shape: numeric `humanity_cost` and no `humanity_loss`. */
export function isSeededCyberwareShape(itemData: unknown): boolean {
  return isRawObject(itemData)
    && typeof itemData.humanity_cost === 'number'
    && !Object.prototype.hasOwnProperty.call(itemData, 'humanity_loss');
}

/** Install columns for a seeded row: installed unless `active === false`; an uninstalled row has no side. */
export function seededInstallColumns(itemData: unknown): { equipped: 0 | 1; slot: Side | null } {
  if (!isRawObject(itemData)) return { equipped: 0, slot: null };
  if (itemData.active === false) return { equipped: 0, slot: null };
  const location = itemData.location;
  if (location === 'left' || location === 'right') return { equipped: 1, slot: location };
  const installedIn = itemData.installed_in;
  if (typeof installedIn === 'string') {
    if (installedIn.endsWith(':left')) return { equipped: 1, slot: 'left' };
    if (installedIn.endsWith(':right')) return { equipped: 1, slot: 'right' };
  }
  return { equipped: 1, slot: null };
}

function capacityOf(r: CyberwareRules): number {
  return r.slots_provided ?? FOUNDATION_SLOT_MAP.get(canon(r.name)) ?? (r.chipware_socket ? 1 : 0);
}

function costOf(r: CyberwareRules): number {
  return r.slot_cost ?? 1;
}

function isSidedFoundation(r: CyberwareRules | undefined): boolean {
  return r !== undefined && r.foundational === true && (r.max_per_character ?? 0) >= 2;
}

function isParent(r: CyberwareRules): boolean {
  return r.foundational === true || r.chipware_socket === true;
}

function isOption(r: CyberwareRules): boolean {
  return r.foundational !== true && (r.requires !== undefined || r.meat_limb === true);
}

function compareRows(a: CyberwareRowInput, b: CyberwareRowInput): number {
  const ta = a.acquired_at ?? '';
  const tb = b.acquired_at ?? '';
  if (ta !== tb) return ta < tb ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

function sideKey(name: string, side: Side | null): string {
  return side ? `${name}:${side}` : name;
}

/** Map key of an instance: the canonical name plus the side. */
function instKey(name: string, side: Side | null): string {
  return sideKey(canon(name), side);
}

function otherSide(side: Side): Side {
  return side === 'left' ? 'right' : 'left';
}

interface Work {
  /** Rules before the medical-grade slot override (parent rules by name). */
  baseRules: CyberwareRules;
  state: CyberwareState;
  invalid: boolean;
  badSlot: boolean;
  parentMissing: boolean;
  crossMissing: boolean;
  parent: Inst | null;
}

interface Inst {
  key: string;
  owners: Work[];
  capacity: number;
  used: number;
  children: Work[];
  pooled: boolean;
  working: boolean;
  medicalGrade: boolean;
}

/**
 * Reads every cyberware row into install state. Input order is ignored: rows are sorted by
 * (acquired_at, id) and the earliest keeps a valid placement; later ones overflow.
 */
export function readCyberware(
  rows: readonly CyberwareRowInput[],
  lookup: CyberwareLookup,
  opts: { isDestroyed?: (id: string) => boolean } = {},
): CyberwareState[] {
  const isDestroyed = opts.isDestroyed ?? (() => false);
  const sorted = [...rows].sort(compareRows);

  const works: Work[] = sorted.map(row => {
    let parsed: unknown = null;
    if (typeof row.item_data === 'string') {
      try { parsed = JSON.parse(row.item_data); } catch { parsed = null; }
    }
    let rules = isUnpricedKey(row.item_key) ? undefined : lookup(row.item_name);
    if (!rules) rules = sanitizeRules(row.item_name, isRawObject(parsed) ? parsed : {});
    const medicalGrade = isMedicalGradeRow(row.item_name, parsed);
    const side: Side | null = row.slot === 'left' || row.slot === 'right' ? row.slot : null;
    return {
      baseRules: rules,
      state: {
        id: row.id,
        name: rules.name,
        // A COPY: the lookup returns one shared rules object per name.
        rules: medicalGrade ? { ...rules, slots_provided: 0 } : rules,
        installed: row.equipped === 1,
        side,
        needsSide: false,
        parentKey: null,
        instanceKey: null,
        crossKeys: [],
        working: false,
        acquired_at: row.acquired_at ?? '',
        destroyed: readCyberwareCondition(parsed).destroyed || isDestroyed(row.id),
        medicalGrade,
      },
      invalid: false,
      badSlot: row.slot !== null && row.slot !== undefined && side === null,
      parentMissing: false,
      crossMissing: false,
      parent: null,
    };
  });

  // Rules of a parent by name: catalog first, else the earliest owned row of that name.
  const rowRulesByName = new Map<string, CyberwareRules>();
  for (const w of works) {
    const key = canon(w.state.name);
    if (!rowRulesByName.has(key)) rowRulesByName.set(key, w.baseRules);
  }
  const parentRules = (name: string) => lookup(name) ?? rowRulesByName.get(canon(name));

  for (const w of works) {
    const r = w.state.rules;
    if (isParent(r) && !isOption(r)) w.state.needsSide = isSidedFoundation(r);
    else if (isOption(r)) w.state.needsSide = r.meat_limb === true || (r.requires !== undefined && isSidedFoundation(parentRules(r.requires)));
  }

  const instances = new Map<string, Inst>(); // keyed by instKey
  const validCount = new Map<string, number>(); // keyed by canonical name
  const naturalLimb = new Map<string, Work[]>(); // keyed by side

  const overMax = (w: Work) => {
    const max = w.state.rules.max_per_character;
    return max !== undefined && (validCount.get(canon(w.state.name)) ?? 0) >= max;
  };
  const countValid = (w: Work) => {
    const key = canon(w.state.name);
    validCount.set(key, (validCount.get(key) ?? 0) + 1);
  };
  const addOwner = (w: Work) => {
    const r = w.state.rules;
    const sided = isSidedFoundation(r);
    const side = sided ? w.state.side : null;
    const mapKey = instKey(r.name, side);
    let inst = instances.get(mapKey);
    if (!inst) {
      inst = { key: sideKey(r.name, side), owners: [], capacity: 0, used: 0, children: [], pooled: r.chipware_socket === true, working: false, medicalGrade: false };
      instances.set(mapKey, inst);
    }
    inst.owners.push(w);
    if (w.state.medicalGrade) inst.medicalGrade = true;
    inst.capacity += capacityOf(r);
    w.state.instanceKey = inst.key;
  };

  const parents = works.filter(w => isParent(w.state.rules) && !isOption(w.state.rules));
  const standalone = works.filter(w => !isParent(w.state.rules) && !isOption(w.state.rules));
  const optionParents = works.filter(w => isOption(w.state.rules) && isParent(w.state.rules));
  const options = works.filter(w => isOption(w.state.rules) && !isParent(w.state.rules));

  // Pass A: foundations and sockets.
  for (const w of parents) {
    if (!w.state.installed) continue;
    const s = w.state;
    if (w.badSlot) { w.invalid = true; continue; }
    if (s.needsSide) {
      if (s.side === null || overMax(w) || instances.has(instKey(s.name, s.side))) { w.invalid = true; continue; }
    } else if (s.side !== null || overMax(w)) {
      w.invalid = true;
      continue;
    }
    countValid(w);
    addOwner(w);
  }

  // Pass B: standalone items carry no side.
  for (const w of standalone) {
    if (!w.state.installed) continue;
    if (w.badSlot || w.state.side !== null || overMax(w)) { w.invalid = true; continue; }
    countValid(w);
  }

  // Pass C: options (option parents first so their instances exist before their children).
  for (const w of [...optionParents, ...options]) {
    if (!w.state.installed) continue;
    const s = w.state;
    const r = s.rules;
    if (w.badSlot || (s.needsSide && s.side === null) || (!s.needsSide && s.side !== null) || overMax(w)) {
      w.invalid = true;
      continue;
    }
    const found = r.requires !== undefined ? instances.get(instKey(r.requires, s.side)) : undefined;
    // A medical-grade instance hosts no option (Core p.893).
    const inst = found && !found.medicalGrade ? found : undefined;
    if (inst) {
      s.parentKey = inst.key;
      const name = canon(s.name);
      if (inst.used + costOf(r) > inst.capacity) { w.invalid = true; continue; }
      if (!inst.pooled && inst.children.some(c => canon(c.state.name) === name)) { w.invalid = true; continue; }
      inst.children.push(w);
      inst.used += costOf(r);
      w.parent = inst;
    } else if (r.meat_limb === true && s.side !== null) {
      const limb = naturalLimb.get(s.side) ?? [];
      if (limb.some(c => canon(c.state.name) === canon(s.name))) { w.invalid = true; continue; }
      limb.push(w);
      naturalLimb.set(s.side, limb);
    } else {
      w.parentMissing = true;
    }
    countValid(w);
    for (const crossName of r.cross_slots ?? []) {
      const cross = instances.get(instKey(crossName, s.side)) ?? instances.get(canon(crossName));
      if (cross && cross.used + 1 <= cross.capacity) {
        cross.used += 1;
        s.crossKeys.push(cross.key);
      } else {
        w.crossMissing = true;
      }
    }
    if (isParent(r) && !w.parentMissing) addOwner(w);
  }

  // Working state: parents before their children (same order as placement).
  const partnerOk = (w: Work): boolean => {
    const s = w.state;
    if (s.side === null) return false;
    const want = otherSide(s.side);
    const name = canon(s.name);
    return works.some(p => p !== w && p.state.installed && !p.invalid && !p.parentMissing
      && p.state.side === want && canon(p.state.name) === name && !p.state.destroyed
      && (p.parent === null || p.parent.owners.some(o => !o.state.destroyed)));
  };
  const setWorking = (w: Work) => {
    const s = w.state;
    let reason: InactiveReason | undefined;
    if (!s.installed) { s.working = false; return; }
    if (w.invalid) reason = 'invalid_placement';
    else if (s.destroyed) reason = 'destroyed';
    else if (w.parentMissing) reason = 'parent_missing';
    else if (w.parent && !w.parent.working) reason = 'parent_not_working';
    else if (w.crossMissing) reason = 'cross_slot_missing';
    else if (s.rules.paired === true && isOption(s.rules) && !partnerOk(w)) reason = 'needs_pair';
    s.working = reason === undefined;
    if (reason !== undefined) s.inactiveReason = reason;
  };
  const refreshInstances = () => {
    for (const inst of instances.values()) inst.working = inst.owners.some(o => o.state.working);
  };
  for (const w of [...parents, ...standalone]) setWorking(w);
  refreshInstances();
  for (const w of optionParents) setWorking(w);
  refreshInstances();
  for (const w of options) setWorking(w);

  return works.map(w => w.state);
}

function isValidInstalled(s: CyberwareState): boolean {
  return s.installed && s.inactiveReason !== 'invalid_placement';
}

/** Foundation instances (sided per side; non-sided parents pooled by name) in state order. */
export function foundationInstances(states: readonly CyberwareState[]): FoundationInstance[] {
  const byKey = new Map<string, FoundationInstance>();
  for (const s of states) {
    if (s.instanceKey === null) continue;
    let inst = byKey.get(s.instanceKey);
    if (!inst) {
      inst = {
        key: s.instanceKey,
        name: s.name,
        side: isSidedFoundation(s.rules) ? s.side : null,
        capacity: 0,
        used: 0,
        free: 0,
        children: [],
        ownerIds: [],
        pooled: s.rules.chipware_socket === true,
        medicalGrade: false,
        destroyed: true,
      };
      byKey.set(s.instanceKey, inst);
    }
    inst.capacity += capacityOf(s.rules);
    inst.ownerIds.push(s.id);
    if (s.medicalGrade) inst.medicalGrade = true;
    if (!s.destroyed) inst.destroyed = false;
  }
  for (const s of states) {
    if (s.parentKey !== null && isValidInstalled(s)) {
      const inst = byKey.get(s.parentKey);
      if (inst) {
        inst.children.push(s);
        inst.used += costOf(s.rules);
      }
    }
    for (const k of s.crossKeys) {
      const inst = byKey.get(k);
      if (inst) inst.used += 1;
    }
  }
  const list = [...byKey.values()];
  for (const inst of list) inst.free = Math.max(0, inst.capacity - inst.used);
  return list;
}

function instancesByCanonKey(states: readonly CyberwareState[]): Map<string, FoundationInstance> {
  return new Map(foundationInstances(states).map(i => [instKey(i.name, i.side), i]));
}

/** Slot counter for one foundation: two entries (left, right) for a sided foundation, else one. */
export function foundationSlotSummary(
  states: readonly CyberwareState[],
  foundationName: string,
  lookup: CyberwareLookup,
): { key: string; side: Side | null; used: number; capacity: number; installed: boolean }[] {
  const name = canon(foundationName);
  const rules = lookup(foundationName)
    ?? states.find(s => canon(s.name) === name)?.rules
    ?? { name: foundationName };
  const insts = instancesByCanonKey(states);
  const sides: (Side | null)[] = isSidedFoundation(rules) ? ['left', 'right'] : [null];
  return sides.map(side => {
    const key = sideKey(rules.name, side);
    const inst = insts.get(instKey(rules.name, side));
    return inst
      ? { key: inst.key, side, used: inst.used, capacity: inst.capacity, installed: true }
      : { key, side, used: 0, capacity: capacityOf(rules), installed: false };
  });
}

/** Owned, uninstalled, non-destroyed options whose `requires` names the given parent. */
export function installCandidates(
  states: readonly CyberwareState[],
  target: { parentName: string; side: Side | null },
): CyberwareState[] {
  const parent = canon(target.parentName);
  return states.filter(s => !s.installed && !s.destroyed && s.rules.requires !== undefined && canon(s.rules.requires) === parent);
}

/** Checks whether an owned, uninstalled item may be installed (on `side`). */
export function validateInstall(states: readonly CyberwareState[], itemId: string, side?: Side): InstallResult {
  const t = states.find(s => s.id === itemId);
  if (!t) throw new Error('Unknown cyberware item');
  if (t.installed) return { ok: false, reason: 'already_installed' };
  if (t.destroyed) return { ok: false, reason: 'destroyed' };
  const r = t.rules;
  const name = canon(t.name);
  const insts = instancesByCanonKey(states);
  const want: Side | null = side ?? null;

  if (t.needsSide && want === null) return { ok: false, reason: 'side_required' };
  if (!t.needsSide && want !== null) return { ok: false, reason: 'side_not_allowed' };
  const installedCount = states.filter(s => isValidInstalled(s) && canon(s.name) === name).length;
  if (r.max_per_character !== undefined && installedCount >= r.max_per_character) {
    return { ok: false, reason: 'max_per_character' };
  }

  if (!isOption(r)) {
    if (isSidedFoundation(r) && want !== null) {
      if (insts.has(sideKey(name, want))) return { ok: false, reason: 'side_taken' };
      const limbUsed = states
        .filter(s => isValidInstalled(s) && s.rules.meat_limb === true && s.parentKey === null && s.side === want
          && s.rules.requires !== undefined && canon(s.rules.requires) === name)
        .reduce((sum, s) => sum + costOf(s.rules), 0);
      // A medical-grade limb has 0 slots, which is not a limb limit: skip the overflow check (A1).
      if (!t.medicalGrade && limbUsed > capacityOf(r)) return { ok: false, reason: 'limb_options_overflow' };
    }
    return { ok: true, side: want };
  }

  // A sided option resolves to the parent instance on its side, a non-sided one to the pooled parent.
  let inst: FoundationInstance | undefined;
  if (r.requires !== undefined) {
    const reqKey = canon(r.requires);
    inst = insts.get(sideKey(reqKey, want));
    if (inst?.medicalGrade) {
      // A medical-grade host has no option slots; a meat_limb option is placed as on a natural limb.
      if (r.meat_limb !== true) return { ok: false, reason: 'parent_medical_grade' };
      inst = undefined;
    }
    if (!inst && r.meat_limb !== true) return { ok: false, reason: 'parent_missing' };
    if (inst?.destroyed) return { ok: false, reason: 'parent_destroyed' };
    const usable = (which: Side) => {
      const i = insts.get(sideKey(reqKey, which));
      return i !== undefined && !i.medicalGrade && !i.destroyed;
    };
    if (r.paired === true && r.meat_limb !== true && t.needsSide && !(usable('left') && usable('right'))) {
      return { ok: false, reason: 'pair_needs_two' };
    }
  }

  if (inst && inst.free < costOf(r)) return { ok: false, reason: 'no_free_slots' };

  const duplicate = inst
    ? !inst.pooled && inst.children.some(c => canon(c.name) === name)
    : states.some(s => isValidInstalled(s) && s.parentKey === null && s.rules.meat_limb === true
      && s.side === want && canon(s.name) === name);
  if (duplicate) return { ok: false, reason: r.paired === true ? 'already_on_side' : 'duplicate_in_parent' };

  for (const crossName of r.cross_slots ?? []) {
    const crossKey = canon(crossName);
    const cross = (want ? insts.get(sideKey(crossKey, want)) : undefined) ?? insts.get(crossKey);
    const needed = cross === inst ? costOf(r) + 1 : 1;
    if (!cross || cross.free < needed) return { ok: false, reason: 'cross_slot_missing' };
  }
  return { ok: true, side: want };
}

/**
 * Ids to uninstall: the item first, then every installed option whose resolved parent is the removed
 * instance (overflow children included). A pooled parent with owners left cascades only the overflow,
 * latest first. Paired partners are never cascaded.
 */
export function uninstallCascade(states: readonly CyberwareState[], itemId: string): string[] {
  const t = states.find(s => s.id === itemId);
  if (!t) throw new Error('Unknown cyberware item');
  const removed = new Set<string>([itemId]);
  const result = [itemId];
  if (t.instanceKey === null) return result;

  const insts = new Map(foundationInstances(states).map(i => [i.key, i]));
  const byId = new Map(states.map(s => [s.id, s]));
  const queue: string[] = [t.instanceKey];
  while (queue.length > 0) {
    const key = queue.shift() as string;
    const inst = insts.get(key);
    if (!inst) continue;
    const remaining = inst.ownerIds.filter(id => !removed.has(id));
    let cascaded: CyberwareState[];
    if (remaining.length === 0) {
      cascaded = states.filter(s => s.installed && s.parentKey === key && !removed.has(s.id));
    } else {
      const capacity = remaining.reduce((sum, id) => sum + capacityOf((byId.get(id) as CyberwareState).rules), 0);
      const children = inst.children.filter(c => !removed.has(c.id));
      let used = children.reduce((sum, c) => sum + costOf(c.rules), 0);
      cascaded = [];
      for (let i = children.length - 1; i >= 0 && used > capacity; i--) {
        cascaded.unshift(children[i]);
        used -= costOf(children[i].rules);
      }
    }
    for (const c of cascaded) {
      removed.add(c.id);
      result.push(c.id);
      if (c.instanceKey !== null) queue.push(c.instanceKey);
    }
  }
  return result;
}
