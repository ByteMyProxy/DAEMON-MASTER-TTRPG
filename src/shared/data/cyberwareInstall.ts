/**
 * Cyberware install state shared by server and renderer (issue #288).
 *
 * Installed = `equipped = 1`; side = `slot` (`Side` of cyberwareMounts.ts, or NULL). An option's parent is derived
 * from its catalog `requires` plus its side; nothing else is persisted. Rules come from the catalog
 * (via `makeCyberwareLookup`), else from validated row `item_data` fields.
 *
 * Every name- or key-indexed structure here is a Map, so a row named `constructor` or `__proto__`
 * is just a name. Names are compared and keyed by `canonicalCyberwareName` (NFKC, trim, lowercase),
 * the same form the Humanity Loss lookup uses. All functions are pure.
 */
import {
  BODY_LOCATIONS, BODY_SLOT_LIMIT, FOUNDATION_SLOTS, canonicalCyberwareName as canon, type BodyLocation,
} from '../utils/cyberware.js';
import type { CprStat } from '../combat/combatants.js';
import { meaningNameKey } from '../types/gamedata.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { injuryKeepsOut, isMedicalGradeRow, readCyberwareCondition, readEmpShield, readShorted } from './cyberwareCondition.js';
import {
  limbKindOf, makeNameResolver, parseRequires, RESOLVER_BUDGET_SPENT, REQUIRES_MAX_RESOLVER_CALLS,
  type CatalogNameResolver, type LimbKind, type NameResolver, type NeedEntry, type ResolvedName, type StatMin,
} from './cyberwarePrereqs.js';
import { isUnpricedKey } from './unpricedKey.js';
import { readBodyEffect, type BodyEffect } from '../rules/derived.js';
import { readSkillBonuses, readWorksAs, type SkillBonus } from './skillBonus.js';
import { readChipLevel, readPainEditor } from './skillChip.js';
import { readAttackBonus, readsSmartgun, type AttackBonus } from './attackBonus.js';
import { readCyberweapon, readHolds, readTakes, type Cyberweapon, type CyberwareHolds } from './cyberweapon.js';
import { readSpeedware, type Speedware } from './speedware.js';
import {
  MOUNT_ERRORS, NATURAL_SIDES, SIDES, isNaturalSide, isSide, readExtraSlots, readMount, type Mount, type Side,
} from './cyberwareMounts.js';

export { limbKindOf, makeNameResolver, PREREQ_RESOLVER_BUDGET } from './cyberwarePrereqs.js';
export type { LimbKind } from './cyberwarePrereqs.js';

export interface CyberwareRowInput {
  id: string;
  item_name: string;
  /** #473: an `unpriced:` key never takes catalog install rules by name (only its own item_data). */
  item_key?: string | null;
  item_data: string | null;
  equipped: number;
  slot: string | null;
  acquired_at?: string;
  /** Absent: cyberware. Rows of other categories are only read for what the character wears over or in place of a part (#609). */
  item_category?: string;
}

/** #609: a piece in something that is worn (a Battleglove, Smart Glasses) carries the row id of that item. It is not in the body. */
export const WORN_IN_KEY = 'worn_in';

export function readWornIn(itemData: unknown): string | null {
  const id = ownValue(asObject(itemData), WORN_IN_KEY);
  return typeof id === 'string' && id !== '' && id.length <= 100 ? id : null;
}

/** What can hold such pieces: gloves are weapons, glasses gear. */
const WORN_CATEGORIES: ReadonlySet<string> = new Set(['weapons', 'weapon', 'gear']);

const isCyberwareRow = (r: CyberwareRowInput): boolean => r.item_category === undefined || r.item_category === 'cyberware';

export type { Side } from './cyberwareMounts.js';

export type InactiveReason =
  | 'needs_pair' | 'parent_missing' | 'parent_not_working' | 'cross_slot_missing' | 'destroyed' | 'shorted' | 'invalid_placement'
  | 'requirement_missing' | 'covered' | 'not_worn';

export type InstallError =
  | 'already_installed' | 'side_required' | 'side_not_allowed' | 'side_taken' | 'max_per_character'
  | 'parent_missing' | 'no_free_slots' | 'cross_slot_missing' | 'pair_needs_two' | 'already_on_side'
  | 'duplicate_in_parent' | 'limb_options_overflow' | 'destroyed' | 'parent_destroyed' | 'parent_medical_grade'
  | 'host_required' | 'host_not_allowed' | 'natural_limb_taken' | 'requirement_missing' | 'stat_too_low' | 'stat_unknown'
  | 'requirement_unreadable' | 'injury_active' | 'location_full' | 'speedware_limit' | 'mount_missing' | 'in_worn_item';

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
  /** Raw prerequisite text, for display only; logic reads the derived fields below (#477). */
  requires?: string;
  cross_slots?: string[];
  /** Derived (#477): 1-4 alternative parents (catalog spellings); compare with `canon` on both sides. */
  hosts?: string[];
  /** Derived (#477): may be the one piece in the natural limb of this kind when no host is installed on its side. */
  natural_limb?: LimbKind;
  /** Derived (#477, AS6): Standard Hand/Foot, slot cost 0, never counted toward a natural limb's one piece. */
  standard_end?: true;
  /** Derived (#477): other cyberware that must be installed (no slot). */
  needs?: NeedEntry[];
  /** Derived (#477): STAT minimums, checked at install time only (AS11). */
  stat_min?: StatMin[];
  /** Derived (#477): compound prerequisite text that did not fully parse; never installs (fail closed). */
  requires_unreadable?: true;
  /** Derived (#487): what the description says the piece does to BODY, HP and the Death Save. */
  body_effect?: BodyEffect;
  /** Derived (#544): the body location whose Option Slots a piece without a foundation takes. */
  location?: BodyLocation;
  /** Derived (#545): several copies may be installed, by its text or because the body holds several. */
  repeatable?: true;
  /** Derived (#548): what a piece of Speedware does; a body takes only one. */
  speedware?: Speedware;
  /** Derived (#549): what its text adds to Skills. */
  skill_bonuses?: SkillBonus[];
  /** #608: the piece of gear this is, as printed (an Agent in the head). */
  works_as?: string;
  /** Derived (#550): the level a Skill Chip gives the Skill it was made for. */
  chip_level?: number;
  /** Derived (#550): the Pain Editor. */
  ignores_serious?: true;
  /** Derived (#551): what a cyberoptic adds to an attack, and when. */
  attack_bonus?: AttackBonus;
  /** Derived (#551): the piece connects its user to a Smartgun. */
  smartgun?: true;
  /** Derived (#552, #553): the piece is a Melee Weapon, or a gun of the catalog, itself. */
  cyberweapon?: Cyberweapon;
  /** Derived (#552): the piece holds one owned item (a popup weapon or shield, the round of a built-in gun, the vial of the fangs). */
  holds?: CyberwareHolds;
  /** Derived (#872): the one weapon attachment a built-in gun takes, by name. */
  takes?: string;
  /** Derived (#554): the places it adds for arms or eyes. */
  mount?: Mount;
  /** Derived (#554): the Option Slots it adds to the foundation it is in. */
  extra_slots?: number;
  /** Derived (#559): it keeps the limb it is in from being shorted out. */
  emp_shield?: true;
}

/** Read-only view of the rules (raw fields plus the #477 derived ones) for the renderer. */
export type CyberwareInstallRules = Readonly<CyberwareRules>;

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
  /** #554: row id of the mount this arm or eye is on, or of the array whose extra slots this option is in; else null. */
  carrierId: string | null;
  working: boolean;
  /** #609: in the arm under a worn glove, whatever else is the matter with it. */
  covered?: true;
  inactiveReason?: InactiveReason;
  acquired_at: string;
  /** `item_data.destroyed === true` (own key), or the `isDestroyed` option (#293). */
  destroyed: boolean;
  /** #555: out of order for a minute after an EMP. It keeps its place and slots, and counts for `needs`. */
  shorted: boolean;
  /** #559: a limb with a shielding that is not destroyed, or a piece in it: a stored outage is ignored. */
  shielded: boolean;
  /** `isMedicalGradeRow`: 0 option slots, hosts no option (#293, Core p.893). */
  medicalGrade: boolean;
  /** #609: row id of the worn item this piece is in. Then `installed` is false, since nothing is in the body, and it can still be `working`. */
  wornIn?: string;
}

/** #609: in the body or in something worn. For what a piece does; what it costs the body (Humanity, slots, limits) goes by `installed`. */
export const isFitted = (s: Pick<CyberwareState, 'installed' | 'wornIn'>): boolean => s.installed || s.wornIn !== undefined;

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
  /** True when EVERY owner is destroyed or on a destroyed mount (a pooled socket degrades only when all sockets are). */
  destroyed: boolean;
}

/**
 * `host` (#477) is the canonical instance name for a cyberlimb or multi-host placement; absent otherwise (the server
 * writes `item_data.installed_in` only when it is set).
 */
export type InstallResult = { ok: true; side: Side | null; host?: string } | { ok: false; reason: InstallError };

export interface InstallOptions {
  /** The chosen host foundation for an item with more than one possible host (canonical match). */
  host?: string;
  /** Stored character STATs (integers 1-20; anything else is unknown, #252). */
  stats?: Readonly<Partial<Record<CprStat, unknown>>>;
  /** The character's Critical Injuries: an untreated one keeps related cyberware out (Core PDF p.111, #315). Untrusted. */
  injuries?: unknown;
}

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

/**
 * #545: pieces of which several may be installed although their short catalog text does not say so. First the ones
 * whose own rules text speaks of multiple installations (Core PDF p.112, p.115, p.360-368), then the ones of which the
 * body plainly holds several.
 */
const REPEATABLE_NAMES: ReadonlySet<string> = new Set([
  'Interface Plugs', 'Image Enhance', 'Targeting Scope', 'TeleOptics', 'Amplified Hearing', 'Voice Stress Analyzer',
  'AudioVox', 'Radar/Sonar Implant', 'Toxin Binders', 'Medscanner', 'Techscanner', 'Grafted Muscle and Bone Lace',
  'Light Tattoo',
  'Subdermal Pocket', 'Hidden Holster', 'Popup Melee Weapon', 'Popup Ranged Weapon', 'Popup Grenade Launcher',
].map(meaningNameKey));

const REPEATABLE_TEXT_RE = /\bmultiple install(?:ation|ment)s\b|\b(?:can|may) be installed multiple times\b/i;
const REFUSED_BEFORE_RE = /\b(?:no|not|cannot|never|only)\b|n't\b/i;
const REFUSED_AFTER_RE = /(?:\b(?:not|cannot|never)|n't)\b[^.]{0,20}\b(?:allowed|possible|permitted|installed|taken)\b/i;

/** The first sentence about several installations, unless it forbids them (then not repeatable, fail closed). */
function textAllowsSeveral(text: string): boolean {
  const at = REPEATABLE_TEXT_RE.exec(text);
  if (at === null) return false;
  const end = text.indexOf('.', at.index);
  const before = text.slice(text.lastIndexOf('.', at.index) + 1, at.index);
  const after = text.slice(at.index + at[0].length, end < 0 ? undefined : end);
  return !REFUSED_BEFORE_RE.test(before) && !REFUSED_AFTER_RE.test(after);
}

function isRepeatable(r: CyberwareRules, description: unknown): boolean {
  return r.chipware_socket === true || REPEATABLE_NAMES.has(meaningNameKey(r.name))
    || (typeof description === 'string' && textAllowsSeveral(description.slice(0, 4000)));
}

/** Standard Hand / Standard Foot (AS6): slot cost 0 and not counted toward a natural limb's one piece. */
const STANDARD_END_NAMES: ReadonlySet<string> = new Set(['standard hand', 'standard foot']);

const LIMB_TYPES: ReadonlySet<string> = new Set(['arm', 'leg', 'both', 'covering']);

/** Host foundations a limb option defaults to by `limb_type` (AS7). */
const LIMB_DEFAULT_HOSTS: ReadonlyMap<string, readonly string[]> = new Map([
  ['arm', ['Cyberarm']], ['leg', ['Cyberleg']], ['both', ['Cyberarm', 'Cyberleg']], ['covering', ['Cyberarm', 'Cyberleg']],
]);

const MAX_CROSS_SLOTS = 5;

/**
 * What the body allows when the catalog gives no number (#545): one of each foundation (the sided ones: one per side)
 * and one of each piece without a foundation, unless it is `repeatable`. `known`: the rules come from a catalog row; the
 * text of any other row is not known, so only its foundations are limited.
 */
function defaultMaxPerCharacter(r: CyberwareRules, type: unknown, known: boolean): number | undefined {
  if (r.foundational === true) return SIDED_FOUNDATION_NAMES.has(canon(r.name)) ? 2 : r.repeatable ? undefined : 1;
  const standalone = r.location !== undefined || (type === 'borgware' && !isOption(r));
  return known && standalone && r.repeatable !== true ? 1 : undefined;
}

/**
 * Limb placement rules (#477, AS2/AS7/AS8) for a non-foundational cyberlimb (`type` cyberlimbs) or meat-limb row:
 * a host default from `limb_type`; a parsed host that is a non-limb foundation (Neural Link) becomes a cross slot
 * and the item goes into the limb at slot cost 0; `natural_limb` from `limb_type`, else from a single limb host.
 */
function applyLimbRules(r: CyberwareRules, src: RawObject, resolve: NameResolver): void {
  if (r.foundational === true) return;
  const type = ownValue(src, 'type');
  const isCyberlimb = typeof type === 'string' && type.length <= 50 && canon(type) === 'cyberlimbs';
  if (!isCyberlimb && r.meat_limb !== true) return;
  const lt = ownValue(src, 'limb_type');
  const limbType = typeof lt === 'string' && LIMB_TYPES.has(lt) ? lt : undefined;
  const spell = (n: string) => resolve.exact(n)?.name ?? n;
  const defaults = limbType !== undefined ? LIMB_DEFAULT_HOSTS.get(limbType)?.map(spell) : undefined;

  if (r.hosts === undefined) {
    if (defaults !== undefined) r.hosts = defaults;
  } else if (r.hosts.length === 1 && defaults !== undefined) {
    const parsed = resolve.exact(r.hosts[0]);
    if (parsed !== undefined && parsed.foundational && limbKindOf(parsed.name) === undefined) {
      const cross = r.cross_slots ?? [];
      if (!cross.some(c => canon(c) === canon(parsed.name))) {
        if (cross.length >= MAX_CROSS_SLOTS) {
          r.requires_unreadable = true;
          delete r.hosts;
          return;
        }
        r.cross_slots = [...cross, parsed.name];
      }
      r.slot_cost = 0;
      r.hosts = defaults;
    }
  }
  if (r.meat_limb === true) {
    const kind: LimbKind | undefined = limbType === 'arm' || limbType === 'leg'
      ? limbType
      : r.hosts?.length === 1 ? limbKindOf(r.hosts[0]) : undefined;
    if (kind !== undefined) r.natural_limb = kind;
  }
}

/** Copies only valid rule fields; an invalid field counts as absent. Derives the #477 prerequisite fields. */
function sanitizeRules(name: string, src: RawObject, resolve: NameResolver, known: boolean): CyberwareRules {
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
  const requires = src.requires;
  if (typeof requires === 'string' && requires.length > 0 && requires.length <= 200) r.requires = requires;
  const cross = src.cross_slots;
  if (Array.isArray(cross) && cross.length <= 5 && cross.every(e => typeof e === 'string' && e.length <= 200)) {
    r.cross_slots = [...(cross as string[])];
  }
  if (r.requires !== undefined) {
    const parsed = parseRequires(r.requires, resolve);
    if (parsed.unreadable === true) r.requires_unreadable = true;
    else {
      if (parsed.hosts) r.hosts = parsed.hosts;
      if (parsed.needs) r.needs = parsed.needs;
      if (parsed.stat_min) r.stat_min = parsed.stat_min;
      if (parsed.paired) r.paired = true;
    }
  }
  if (r.requires_unreadable !== true) applyLimbRules(r, src, resolve);
  if (r.foundational !== true && STANDARD_END_NAMES.has(canon(name))) {
    r.standard_end = true;
    r.slot_cost = 0;
  }
  const bodyEffect = readBodyEffect(ownValue(src, 'description'));
  if (bodyEffect) r.body_effect = bodyEffect;
  const speedware = readSpeedware(name, ownValue(src, 'description'));
  if (speedware) r.speedware = speedware;
  const skillBonuses = readSkillBonuses(name, ownValue(src, 'description'));
  if (skillBonuses.length > 0) r.skill_bonuses = skillBonuses;
  const worksAs = readWorksAs(ownValue(src, 'description'));
  if (worksAs !== undefined) r.works_as = worksAs;
  const chipLevel = r.chipware === true ? readChipLevel(ownValue(src, 'description')) : undefined;
  if (chipLevel !== undefined) r.chip_level = chipLevel;
  if (readPainEditor(ownValue(src, 'description'))) r.ignores_serious = true;
  const attackBonus = readAttackBonus(ownValue(src, 'description'));
  if (attackBonus) r.attack_bonus = attackBonus;
  if (readsSmartgun(ownValue(src, 'description'))) r.smartgun = true;
  const cyberweapon = readCyberweapon(ownValue(src, 'description'));
  if (cyberweapon) r.cyberweapon = cyberweapon;
  const holds = readHolds(ownValue(src, 'description'));
  if (holds) r.holds = holds;
  const takes = cyberweapon && 'weapon' in cyberweapon ? readTakes(ownValue(src, 'description')) : undefined;
  if (takes !== undefined) r.takes = takes;
  const mount = r.foundational === true || isOption(r) ? undefined : readMount(ownValue(src, 'description'));
  if (mount) r.mount = mount;
  const extra = r.foundational !== true && r.hosts?.length === 1 ? readExtraSlots(ownValue(src, 'description')) : undefined;
  if (extra && canon(r.hosts![0]).startsWith(extra.kind)) {
    r.extra_slots = extra.count;
    if (extra.free) r.slot_cost = 0;
  }
  if (r.hosts?.some((h) => limbKindOf(h) !== undefined) && readEmpShield(ownValue(src, 'description'))) r.emp_shield = true;
  const type = ownValue(src, 'type');
  const location = isParent(r) || isOption(r) ? undefined : BODY_LOCATIONS.find((l) => l === type);
  if (location) r.location = location;
  if (isRepeatable(r, ownValue(src, 'description'))) r.repeatable = true;
  const max = intIn(src.max_per_character, 1, 10) ?? defaultMaxPerCharacter(r, type, known);
  if (max !== undefined) r.max_per_character = max;
  return r;
}

/** The catalog resolver of each lookup `makeCyberwareLookup` built (for the `readCyberware` row fallback, C5). */
const lookupResolvers = new WeakMap<CyberwareLookup, CatalogNameResolver>();

/** Fixed log text when a lookup build spends its prerequisite budget (no names). */
export const PREREQ_BUDGET_LOG = '[cyberware] prerequisite budget spent';

/**
 * Catalog lookup by canonical name; first entry per canonical name wins; junk entries are skipped.
 * Two passes (#477): the name resolver indexes every row first, then each row's `requires` is parsed against it.
 * `opts.budget` lowers `PREREQ_RESOLVER_BUDGET` (tests only).
 */
export function makeCyberwareLookup(items: readonly unknown[], opts: { budget?: number } = {}): CyberwareLookup {
  const resolver = makeNameResolver(items, { budget: opts.budget, onSpent: () => console.warn(PREREQ_BUDGET_LOG) });
  const map = new Map<string, CyberwareRules>();
  for (const item of items) {
    if (!isRawObject(item) || typeof item.name !== 'string') continue;
    const key = canon(item.name);
    if (!map.has(key)) map.set(key, sanitizeRules(item.name, item, resolver, true));
  }
  const lookup: CyberwareLookup = (name: string) => (typeof name === 'string' ? map.get(canon(name)) : undefined);
  lookupResolvers.set(lookup, resolver);
  return lookup;
}

/** Meaning-key calls charged by a lookup's build and whether its budget was spent (log and test seam, R-S1). */
export function lookupResolverStats(lookup: CyberwareLookup): { meaningCalls: number; spent: boolean } | undefined {
  const r = lookupResolvers.get(lookup);
  return r === undefined ? undefined : { meaningCalls: r.meaningCalls, spent: r.spent };
}

const cachedLookups = new WeakMap<readonly unknown[], CyberwareLookup>();

/**
 * Server lookup memoised per catalog array (R-S1): `GameDataService.getCyberware()` returns its stable cached array
 * and a reload replaces it, so the array identity is an exact key.
 */
export function cachedCyberwareLookup(items: readonly unknown[]): CyberwareLookup {
  let lookup = cachedLookups.get(items);
  if (lookup === undefined) {
    lookup = makeCyberwareLookup(items);
    cachedLookups.set(items, lookup);
  }
  return lookup;
}

function resolvedFromRules(r: CyberwareRules): ResolvedName {
  const foundational = r.foundational === true;
  const out: ResolvedName = { name: r.name, foundational, parent: isParent(r) };
  const kind = foundational ? limbKindOf(r.name) : undefined;
  if (kind !== undefined) out.limbKind = kind;
  return out;
}

/** Rules' hosts as given by the lookup (empty when none). */
export function hostsOf(lookup: CyberwareLookup, name: string): readonly string[] {
  return lookup(name)?.hosts ?? [];
}

/** True when the entry goes into the foundation (canonical comparison on both sides). */
export function fitsFoundation(lookup: CyberwareLookup, entryName: string, foundationName: string): boolean {
  const target = canon(foundationName);
  return hostsOf(lookup, entryName).some(h => canon(h) === target);
}

/** True when every `needs` entry is met by `counts` (installed rows by `meaningNameKey`, see `countByMeaning`). */
export function needsMet(needs: readonly NeedEntry[] | undefined, counts: ReadonlyMap<string, number>): boolean {
  return (needs ?? []).every(n => (counts.get(meaningNameKey(n.name)) ?? 0) >= n.count);
}

/** Installed row names (medical-grade parts left out, #316) counted by `meaningNameKey` (R-A4), the input of `needsMet`. */
export function countByMeaning(names: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const n of names) {
    const k = meaningNameKey(n);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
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
  if (isSide(location)) return { equipped: 1, slot: location };
  const installedIn = itemData.installed_in;
  if (typeof installedIn === 'string') {
    const suffix = installedIn.slice(installedIn.lastIndexOf(':') + 1);
    if (installedIn.includes(':') && isSide(suffix)) return { equipped: 1, slot: suffix };
  }
  return { equipped: 1, slot: null };
}

function capacityOf(r: CyberwareRules): number {
  return r.slots_provided ?? FOUNDATION_SLOT_MAP.get(canon(r.name)) ?? (r.chipware_socket ? 1 : 0);
}

/** Option slots a foundation provides (catalog value, else the `FOUNDATION_SLOTS` name fallback). */
export function foundationCapacity(rules: CyberwareInstallRules): number {
  return capacityOf(rules);
}

function costOf(r: CyberwareRules): number {
  return r.slot_cost ?? 1;
}

/** Option slots an item takes in its host (derived rules: Standard Hand/Foot and a cross-slot limb option cost 0). */
export function optionSlotCost(rules: CyberwareInstallRules): number {
  return costOf(rules);
}

function isSidedFoundation(r: CyberwareRules | undefined): boolean {
  return r !== undefined && r.foundational === true && (r.max_per_character ?? 0) >= 2;
}

function isParent(r: CyberwareRules): boolean {
  return r.foundational === true || r.chipware_socket === true;
}

/**
 * An option goes into a host (or a natural limb). A row with only `needs`/`stat_min` (a frame) is standalone.
 * An unreadable row is an option of nothing (never installs); a meat-limb row with no derivable kind or host is an
 * option that reads `parent_missing` (AS8, fail closed).
 */
function isOption(r: CyberwareRules): boolean {
  return r.foundational !== true
    && (r.hosts !== undefined || r.natural_limb !== undefined || r.requires_unreadable === true || r.meat_limb === true);
}

function uniqueHosts(r: CyberwareRules): string[] {
  const out: string[] = [];
  for (const h of r.hosts ?? []) if (!out.some(o => canon(o) === canon(h))) out.push(h);
  return out;
}

/**
 * `item_data.installed_in` of a multi-host row (R-S5): split at the LAST ':'; a side as suffix gives the side,
 * which must equal the row's side; otherwise the whole string is a bare host name and the row must be unsided.
 */
function installedInHost(installedIn: string | undefined, side: Side | null, hostNames: readonly string[] = []): string | undefined {
  if (installedIn === undefined) return undefined;
  // #477 security review: an unsided row whose whole token is one of its host names is that host, even when the
  // name itself contains ':' (a split would misread a ':left'/':right' ending as a side).
  if (side === null && hostNames.some(h => canon(h) === canon(installedIn))) return installedIn;
  const i = installedIn.lastIndexOf(':');
  const suffix = i >= 0 ? installedIn.slice(i + 1) : '';
  const tokenSide: Side | null = isSide(suffix) ? suffix : null;
  if (tokenSide !== side) return undefined;
  return tokenSide === null ? installedIn : installedIn.slice(0, i);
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

interface Work {
  /** Rules before the medical-grade slot override (parent rules by name). */
  baseRules: CyberwareRules;
  state: CyberwareState;
  invalid: boolean;
  badSlot: boolean;
  parentMissing: boolean;
  crossMissing: boolean;
  /** `requires_unreadable`: skips placement entirely and reads `requirement_missing` (R-A3, C4). */
  unreadable: boolean;
  needsMissing: boolean;
  /** Own `item_data.installed_in` string (<= 200), the host choice of a multi-host row. */
  installedIn: string | undefined;
  parent: Inst | null;
  /** #554: the mount this arm or eye is on, or the array whose extra slots this option is in. */
  carrier: Work | null;
  /** #609: it is in an item that is worn. */
  worn: boolean;
}

/**
 * #609 (Core PDF p.348, p.355): what is worn, oldest first. A glove (a weapon row) needs the arm it is on, one per arm; of the other
 * items with pieces in them only one is worn.
 */
function wornHosts(others: readonly CyberwareRowInput[], linked: ReadonlySet<string>): { worn: Set<string>; known: Map<string, CyberwareRowInput>; covered: Set<Side> } {
  const known = new Map(others.map(h => [h.id, h]));
  const worn = new Set<string>();
  const covered = new Set<Side>();
  let face = false;
  for (const h of others) {
    if (h.equipped !== 1) continue;
    const works = readShorted(h.item_data) === null;
    if (h.item_category === 'weapons' || h.item_category === 'weapon') {
      if (!isSide(h.slot) || covered.has(h.slot)) continue;
      covered.add(h.slot);
      if (works) worn.add(h.id);
    } else if (linked.has(h.id) && !face) {
      face = true;
      if (works) worn.add(h.id);
    }
  }
  return { worn, known, covered };
}

interface Inst {
  key: string;
  /** Canonical catalog spelling of the foundation. */
  name: string;
  owners: Work[];
  capacity: number;
  used: number;
  /** Slots an array adds (#554): counted for placement even while it is destroyed. */
  extra: { by: Work; count: number } | null;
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
  const all = [...rows].sort(compareRows);
  const sorted = all.filter(isCyberwareRow);
  const parsedRows = sorted.map(row => {
    let parsed: unknown = null;
    if (typeof row.item_data === 'string') {
      try { parsed = JSON.parse(row.item_data); } catch { parsed = null; }
    }
    return { row, parsed };
  });

  // Fallback rules (catalog miss or `unpriced:` row): names resolve through the catalog first, then owned rows.
  const ownedRaw = new Map<string, ResolvedName>();
  for (const { row, parsed } of parsedRows) {
    const key = canon(row.item_name);
    if (ownedRaw.has(key)) continue;
    const foundational = isRawObject(parsed) && ownValue(parsed, 'foundational') === true;
    const parent = foundational || (isRawObject(parsed) && ownValue(parsed, 'chipware_socket') === true);
    const r: ResolvedName = { name: row.item_name, foundational, parent };
    const kind = foundational ? limbKindOf(row.item_name) : undefined;
    if (kind !== undefined) r.limbKind = kind;
    ownedRaw.set(key, r);
  }
  let ownedMeaning: Map<string, ResolvedName> | undefined;
  const catalogResolver = lookupResolvers.get(lookup);
  // C5: a per-row cap (the parser's own call bound), never the lookup build's budget.
  const fallbackResolver = (): NameResolver => {
    let calls = 0;
    return {
      exact: run => {
        const hit = lookup(run);
        return hit !== undefined ? resolvedFromRules(hit) : ownedRaw.get(canon(run));
      },
      meaning: run => {
        if (++calls > REQUIRES_MAX_RESOLVER_CALLS) return RESOLVER_BUDGET_SPENT;
        const hit = catalogResolver?.meaningUncharged(run);
        if (hit !== undefined) return hit;
        if (ownedMeaning === undefined) {
          ownedMeaning = new Map();
          for (const r of ownedRaw.values()) {
            const k = meaningNameKey(r.name);
            if (!ownedMeaning.has(k)) ownedMeaning.set(k, r);
          }
        }
        return ownedMeaning.get(meaningNameKey(run));
      },
    };
  };

  // #609: a piece in the body is there, whatever else its row says; a link to a row that is gone counts as none
  const linkOf = ({ row, parsed }: (typeof parsedRows)[number]): string | null => (row.equipped === 1 ? null : readWornIn(parsed));
  const worn = wornHosts(all.filter(r => WORN_CATEGORIES.has(r.item_category ?? '')), new Set(parsedRows.flatMap(p => linkOf(p) ?? [])));

  const works: Work[] = parsedRows.map(({ row, parsed }) => {
    const host = worn.known.get(linkOf({ row, parsed }) ?? '');
    let rules = isUnpricedKey(row.item_key) ? undefined : lookup(row.item_name);
    if (!rules) rules = sanitizeRules(row.item_name, isRawObject(parsed) ? parsed : {}, fallbackResolver(), false);
    const medicalGrade = isMedicalGradeRow(row.item_name, parsed);
    const place = host ? host.slot : row.slot;
    const side: Side | null = isSide(place) ? place : null;
    const installedIn = isRawObject(parsed) ? ownValue(parsed, 'installed_in') : undefined;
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
        parentKey: host ? `worn:${host.id}` : null,
        instanceKey: null,
        crossKeys: [],
        carrierId: null,
        working: false,
        acquired_at: row.acquired_at ?? '',
        destroyed: readCyberwareCondition(parsed).destroyed || isDestroyed(row.id),
        shorted: readShorted(parsed) !== null,
        shielded: false,
        medicalGrade,
        ...(host ? { wornIn: host.id } : {}),
      },
      invalid: false,
      badSlot: row.slot !== null && row.slot !== undefined && side === null,
      parentMissing: false,
      crossMissing: false,
      unreadable: false,
      needsMissing: false,
      installedIn: typeof installedIn === 'string' && installedIn.length <= 200 ? installedIn : undefined,
      parent: null,
      carrier: null,
      worn: host !== undefined && worn.worn.has(host.id),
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
    else if (isOption(r)) {
      w.state.needsSide = r.natural_limb !== undefined || (r.hosts ?? []).some(h => isSidedFoundation(parentRules(h)));
    }
  }

  const instances = new Map<string, Inst>(); // keyed by instKey
  const validCount = new Map<string, number>(); // keyed by canonical name
  const naturalLimb = new Map<string, Work[]>(); // keyed by `${side}:${kind}`
  const places = new Map<string, Map<Side, Work>>(); // #554: places on mounts, keyed by the canonical foundation name

  const overMax = (w: Work) => {
    const max = w.state.rules.max_per_character;
    if (w.state.medicalGrade) return false; // #316: it stands in for a natural part and never counts
    if (w.state.rules.speedware && speedwarePlaced) return true;
    const key = canon(w.state.name);
    return max !== undefined && (validCount.get(key) ?? 0) >= max + (places.get(key)?.size ?? 0);
  };
  // #548: only one Speedware, whatever it is called or goes into; one without its host takes nobody's place
  let speedwarePlaced = false;
  const countValid = (w: Work) => {
    if (w.state.rules.speedware && !w.parentMissing) speedwarePlaced = true;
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
      inst = { key: sideKey(r.name, side), name: r.name, owners: [], capacity: 0, used: 0, extra: null, children: [], pooled: r.chipware_socket === true, working: false, medicalGrade: false };
      instances.set(mapKey, inst);
    }
    inst.owners.push(w);
    if (w.state.medicalGrade) inst.medicalGrade = true;
    inst.capacity += capacityOf(r);
    w.state.instanceKey = inst.key;
  };
  /** The instance of a host on a side (an unsided host is pooled by name). */
  const hostInstance = (host: string, side: Side | null): Inst | undefined =>
    instances.get(instKey(host, isSidedFoundation(parentRules(host)) ? side : null));

  const parents = works.filter(w => isParent(w.state.rules) && !isOption(w.state.rules));
  const standalone = works.filter(w => !isParent(w.state.rules) && !isOption(w.state.rules));
  const optionParents = works.filter(w => isOption(w.state.rules) && isParent(w.state.rules));
  const allOptions = works.filter(w => isOption(w.state.rules) && !isParent(w.state.rules));
  // #554: a piece that adds slots comes before the pieces that may need them
  const options = [...allOptions.filter(w => w.state.rules.extra_slots), ...allOptions.filter(w => !w.state.rules.extra_slots)];

  // Standalone items carry no side; each body location has its own Option Slots (#544).
  const locationUsed = new Map<BodyLocation, number>();
  const placeStandalone = (w: Work) => {
    if (!w.state.installed) return;
    const { location, mount } = w.state.rules;
    const used = location ? (locationUsed.get(location) ?? 0) + costOf(w.state.rules) : 0;
    if (w.badSlot || w.state.side !== null || overMax(w) || used > BODY_SLOT_LIMIT) { w.invalid = true; return; }
    if (location) locationUsed.set(location, used);
    countValid(w);
    if (!mount) return;
    const at = places.get(canon(mount.foundation)) ?? new Map<Side, Work>();
    for (const side of mount.sides) if (!at.has(side)) at.set(side, w);
    places.set(canon(mount.foundation), at);
  };

  // Pass A0 (#554): mounts, before the arms and eyes on them.
  const mounts = standalone.filter(w => w.state.rules.mount);
  mounts.forEach(placeStandalone);

  // Pass A: foundations and sockets.
  for (const w of parents) {
    if (!w.state.installed) continue;
    const s = w.state;
    if (w.badSlot) { w.invalid = true; continue; }
    if (s.needsSide) {
      const mount = s.side === null || isNaturalSide(s.side) ? null : places.get(canon(s.name))?.get(s.side);
      if (s.side === null || mount === undefined || overMax(w) || instances.has(instKey(s.name, s.side))) { w.invalid = true; continue; }
      w.carrier = mount;
      s.carrierId = mount?.state.id ?? null;
    } else if (s.side !== null || overMax(w)) {
      w.invalid = true;
      continue;
    } else if (s.medicalGrade) {
      continue; // #316: a medical-grade ear is not a Cyberaudio Suite: it shares no instance with one
    }
    if (!s.medicalGrade) countValid(w);
    addOwner(w);
  }

  // Pass B: the other standalone items.
  standalone.filter(w => !w.state.rules.mount).forEach(placeStandalone);

  // Pass C: options (option parents first so their instances exist before their children).
  for (const w of [...optionParents, ...options]) {
    if (!w.state.installed) continue;
    const s = w.state;
    const r = s.rules;
    // R-A3: an unreadable row takes no host, no natural limb, no cross slot and no max count.
    if (r.requires_unreadable === true) { w.unreadable = true; continue; }
    if (w.badSlot || (s.needsSide && s.side === null) || (!s.needsSide && s.side !== null) || overMax(w)) {
      w.invalid = true;
      continue;
    }
    // A medical-grade instance hosts no option (Core p.893).
    const candidates: Inst[] = [];
    for (const h of uniqueHosts(r)) {
      const found = hostInstance(h, s.side);
      if (found && !found.medicalGrade && !candidates.includes(found)) candidates.push(found);
    }
    let inst: Inst | undefined = candidates[0];
    if (candidates.length > 1) {
      // R-S5: several installed hosts on this side: the row's own `installed_in` decides (canonical match).
      const chosen = installedInHost(w.installedIn, s.side, candidates.map(c => c.name));
      inst = chosen === undefined ? undefined : candidates.find(c => canon(c.name) === canon(chosen));
      if (!inst) { w.invalid = true; continue; }
    }
    if (inst) {
      s.parentKey = inst.key;
      const name = canon(s.name);
      const used = inst.used + costOf(r);
      if (used > inst.capacity + (inst.extra?.count ?? 0)) { w.invalid = true; continue; }
      if (r.extra_slots && inst.extra) { w.invalid = true; continue; } // one array per foundation
      if (!inst.pooled && r.repeatable !== true && inst.children.some(c => canon(c.state.name) === name)) { w.invalid = true; continue; }
      if (used > inst.capacity && inst.extra) {
        w.carrier = inst.extra.by;
        s.carrierId = inst.extra.by.state.id;
      }
      if (r.extra_slots) inst.extra = { by: w, count: r.extra_slots };
      inst.children.push(w);
      inst.used = used;
      w.parent = inst;
    } else if (r.natural_limb !== undefined && s.side !== null && isNaturalSide(s.side)) {
      // One piece per natural limb, keyed by side and kind; Standard Hand/Foot never count (AS6).
      const limbKey = `${s.side}:${r.natural_limb}`;
      const limb = naturalLimb.get(limbKey) ?? [];
      if (limb.some(c => canon(c.state.name) === canon(s.name))) { w.invalid = true; continue; }
      if (r.standard_end !== true && limb.some(c => c.state.rules.standard_end !== true)) { w.invalid = true; continue; }
      limb.push(w);
      naturalLimb.set(limbKey, limb);
    } else {
      w.parentMissing = true;
    }
    countValid(w);
    for (const crossName of r.cross_slots ?? []) {
      const cross = instances.get(instKey(crossName, s.side)) ?? instances.get(canon(crossName));
      if (cross && cross.used + 1 <= cross.capacity + (cross.extra?.count ?? 0)) {
        cross.used += 1;
        s.crossKeys.push(cross.key);
        if (cross.used > cross.capacity && cross.extra && !w.carrier) {
          w.carrier = cross.extra.by;
          s.carrierId = cross.extra.by.state.id;
        }
      } else {
        w.crossMissing = true;
      }
    }
    if (isParent(r) && !w.parentMissing) addOwner(w);
  }

  // #609: what is worn takes its cross slots last, so that it never pushes out a piece in the body
  for (const w of works) {
    if (!w.worn) continue;
    for (const crossName of w.state.rules.cross_slots ?? []) {
      const cross = instances.get(canon(crossName));
      if (cross && cross.used + 1 <= cross.capacity + (cross.extra?.count ?? 0)) {
        cross.used += 1;
        w.state.crossKeys.push(cross.key);
      } else w.crossMissing = true;
    }
  }

  // Other required cyberware (R-A4): installed rows by meaning key, not destroyed, not invalid. #477 security review:
  // a row that is never placed (unreadable requirements, missing host) does not satisfy another row's needs either.
  // Read time never re-checks STATs (AS11).
  const counts = countByMeaning(works.filter(w => w.state.installed && !w.invalid && !w.unreadable && !w.parentMissing && !w.state.destroyed && !w.state.medicalGrade).map(w => w.state.name));
  for (const w of works) {
    if (isFitted(w.state) && !w.invalid && !w.unreadable && w.state.rules.needs) {
      w.needsMissing = !needsMet(w.state.rules.needs, counts);
    }
  }

  // #559: a shielding protects the limb it is in and every option there, itself included
  for (const inst of instances.values()) {
    if (limbKindOf(inst.name) === undefined || !inst.children.some(c => c.state.rules.emp_shield && !c.state.destroyed)) continue;
    for (const w of [...inst.owners, ...inst.children]) {
      w.state.shielded = true;
      w.state.shorted = false;
    }
  }

  // #609: and what is in the same glove as one
  const shieldedHosts = new Set(works.filter(w => w.state.rules.emp_shield && !w.state.destroyed && !w.unreadable).flatMap(w => w.state.wornIn ?? []));
  for (const { state } of works) {
    if (state.wornIn === undefined || !shieldedHosts.has(state.wornIn)) continue;
    state.shielded = true;
    state.shorted = false;
  }

  const isOut = (w: Work): boolean => w.state.destroyed || w.state.shorted;
  /** What a piece sits on (a mount, an array) is down. A shielded limb goes on working on a mount that is only shorted out. */
  const carrierDown = (w: Work): boolean =>
    w.carrier !== null && (w.state.shielded ? w.carrier.state.destroyed : isOut(w.carrier));
  /** #609 (Core PDF p.348): an option in the arm under a glove, a Cyberarm or one of flesh. */
  const isCovered = (w: Work): boolean => w.state.side !== null && worn.covered.has(w.state.side) && isOption(w.state.rules)
    && (w.parent ? limbKindOf(w.parent.name) : w.state.rules.natural_limb) === 'arm';
  // Working state: parents before their children (same order as placement).
  const partnerOk = (w: Work): boolean => {
    const s = w.state;
    if (s.side === null) return false;
    const name = canon(s.name);
    return works.some(p => p !== w && p.state.installed && !p.invalid && !p.unreadable && !p.parentMissing
      && p.state.side !== null && p.state.side !== s.side && canon(p.state.name) === name && !isOut(p) && !isCovered(p)
      && (p.parent === null || p.parent.owners.some(o => !isOut(o) && !carrierDown(o))));
  };
  const setWorking = (w: Work) => {
    const s = w.state;
    let reason: InactiveReason | undefined;
    if (!s.installed) { s.working = false; return; }
    const covered = isCovered(w);
    if (covered) s.covered = true;
    if (w.unreadable) reason = 'requirement_missing'; // C4: wins over every other reason
    else if (w.invalid) reason = 'invalid_placement';
    else if (s.destroyed) reason = 'destroyed';
    else if (s.shorted) reason = 'shorted';
    else if (covered) reason = 'covered';
    else if (w.parentMissing) reason = 'parent_missing';
    else if ((w.parent && !w.parent.working) || (w.carrier && !w.carrier.state.working && (carrierDown(w) || w.carrier.state.inactiveReason !== 'shorted'))) reason = 'parent_not_working';
    else if (w.crossMissing) reason = 'cross_slot_missing';
    else if (w.needsMissing) reason = 'requirement_missing';
    else if (s.rules.paired === true && isOption(s.rules) && !partnerOk(w)) reason = 'needs_pair';
    s.working = reason === undefined;
    if (reason !== undefined) s.inactiveReason = reason;
  };
  const refreshInstances = () => {
    for (const inst of instances.values()) inst.working = inst.owners.some(o => o.state.working);
  };
  for (const w of [...mounts, ...parents, ...standalone]) setWorking(w);
  refreshInstances();
  for (const w of optionParents) setWorking(w);
  refreshInstances();
  for (const w of options) setWorking(w);
  // #609: what is in something worn; a pair and a second eye are never asked for there
  for (const w of works) {
    const s = w.state;
    if (s.wornIn === undefined) continue;
    const reason: InactiveReason | undefined = s.rules.requires_unreadable === true ? 'requirement_missing'
      : s.destroyed ? 'destroyed'
      : s.shorted ? 'shorted'
      : !w.worn ? 'not_worn'
      : w.crossMissing ? 'cross_slot_missing'
      : w.needsMissing ? 'requirement_missing' : undefined;
    s.working = reason === undefined;
    if (reason !== undefined) s.inactiveReason = reason;
  }

  return works.map(w => w.state);
}

function isValidInstalled(s: CyberwareState): boolean {
  return s.installed && s.inactiveReason !== 'invalid_placement';
}

/** A Speedware is in its place, working or not (#548): no other one can go in. */
export function hasSpeedware(states: readonly CyberwareState[]): boolean {
  return states.some((s) => s.rules.speedware !== undefined && isValidInstalled(s) && !s.medicalGrade
    && s.inactiveReason !== 'parent_missing' && s.rules.requires_unreadable !== true);
}

/** Option Slots taken in each body location (#544): installed pieces only, a destroyed one still takes its slots. */
export function locationSlotSummary(states: readonly CyberwareState[]): { location: BodyLocation; used: number; limit: number }[] {
  return BODY_LOCATIONS.map((location) => ({
    location,
    used: states.reduce((sum, s) => sum + (s.rules.location === location && isValidInstalled(s) ? costOf(s.rules) : 0), 0),
    limit: BODY_SLOT_LIMIT,
  }));
}

/** False when a piece without a foundation finds no free Option Slots in its body location (true without a location). */
export function fitsLocation(states: readonly CyberwareState[], rules: CyberwareInstallRules): boolean {
  const slots = locationSlotSummary(states).find((l) => l.location === rules.location);
  return !slots || slots.used + costOf(rules) <= slots.limit;
}

/**
 * The cyberware chosen at character creation, read as the rows it is stored as (#544): one state per entry, in order,
 * for the wizard and the server seed.
 */
export function readChosenCyberware(entries: readonly { name: string }[], lookup: CyberwareLookup): CyberwareState[] {
  return readCyberware(entries.map((e, i) => {
    const { equipped, slot } = seededInstallColumns(e);
    return { id: String(i).padStart(6, '0'), item_name: e.name, item_data: JSON.stringify({ installed_in: ownValue(e, 'installed_in') }), equipped, slot };
  }), lookup);
}

/**
 * Pieces of a creation build that would be installed without doing anything: no room, no foundation, no partner in the
 * other limb. They are bought but not installed, and the wizard asks for a change (#544, #559).
 */
export function hasNoPlace(s: CyberwareState): boolean {
  return s.inactiveReason === 'invalid_placement' || s.inactiveReason === 'parent_missing' || s.inactiveReason === 'needs_pair';
}

/** Foundation instances (sided per side; non-sided parents pooled by name) in state order. */
export function foundationInstances(states: readonly CyberwareState[]): FoundationInstance[] {
  const byKey = new Map<string, FoundationInstance>();
  const down = new Set(states.filter((s) => s.rules.mount && s.destroyed).map((s) => s.id));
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
    if (!s.destroyed && !(s.carrierId !== null && down.has(s.carrierId))) inst.destroyed = false;
  }
  for (const s of states) {
    if (s.parentKey !== null && isValidInstalled(s)) {
      const inst = byKey.get(s.parentKey);
      if (inst) {
        inst.children.push(s);
        inst.used += costOf(s.rules);
        if (s.rules.extra_slots && !s.destroyed) inst.capacity += s.rules.extra_slots;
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

/** The installed mount with a place for this foundation on this side (#554), working or not. */
function mountFor(states: readonly CyberwareState[], foundation: string, side: Side): CyberwareState | undefined {
  return states.find((s) => isValidInstalled(s) && s.rules.mount !== undefined && canon(s.rules.mount.foundation) === canon(foundation)
    && s.rules.mount.sides.includes(side));
}

/** Where this foundation (or a piece that goes into it) can sit: left and right, and the places on installed mounts (#554). */
export function sidesFor(states: readonly CyberwareState[], foundation: string): Side[] {
  return SIDES.filter((side) => isNaturalSide(side) || mountFor(states, foundation, side) !== undefined);
}

/** Why a mount or array cannot be taken out (#554): something is on it or in the slots it adds. Null: nothing in the way. */
export function uninstallBlock(states: readonly CyberwareState[], id: string): string | null {
  const t = states.find((s) => s.id === id);
  if (!t || !t.installed) return null;
  if (t.rules.mount) return states.some((s) => s.installed && s.carrierId === id) ? MOUNT_ERRORS.IN_USE : null;
  if (!t.rules.extra_slots || t.parentKey === null || !isValidInstalled(t)) return null;
  const own = states.reduce((sum, s) => sum + (s.instanceKey === t.parentKey ? capacityOf(s.rules) : 0), 0);
  const inst = foundationInstances(states).find((i) => i.key === t.parentKey);
  return inst && inst.used - costOf(t.rules) > own ? MOUNT_ERRORS.SLOTS_IN_USE : null;
}

/** Slot counter for one foundation: an entry per place (left, right, and those on mounts) for a sided foundation, else one. */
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
  const sides: (Side | null)[] = isSidedFoundation(rules) ? sidesFor(states, foundationName) : [null];
  return sides.map(side => {
    const key = sideKey(rules.name, side);
    const inst = insts.get(instKey(rules.name, side));
    return inst
      ? { key: inst.key, side, used: inst.used, capacity: inst.capacity, installed: true }
      : { key, side, used: 0, capacity: capacityOf(rules), installed: false };
  });
}

/** Owned, uninstalled, non-destroyed options whose derived `hosts` include the given parent (canonical match). */
export function installCandidates(
  states: readonly CyberwareState[],
  target: { parentName: string; side: Side | null },
): CyberwareState[] {
  const parent = canon(target.parentName);
  return states.filter(s => !isFitted(s) && !s.destroyed && (s.rules.hosts ?? []).some(h => canon(h) === parent));
}

/**
 * Rows that count for `needs` (R-A4): installed, not destroyed, placed (not `invalid_placement` or `parent_missing`)
 * and readable (#477 security review: an unreadable row never works, so it never satisfies another row's needs).
 */
function needsCounts(states: readonly CyberwareState[]): Map<string, number> {
  return countByMeaning(states.filter(s => s.installed && !s.destroyed && !s.medicalGrade
    && s.inactiveReason !== 'invalid_placement' && s.inactiveReason !== 'parent_missing'
    && s.rules.requires_unreadable !== true).map(s => s.name));
}

/** `needs` then `stat_min` (#477, C4 steps 5-6); a STAT that is not an own integer 1-20 is unknown (#252). */
function requirementError(
  r: CyberwareRules,
  states: readonly CyberwareState[],
  stats: InstallOptions['stats'],
): InstallError | undefined {
  if (r.needs && !needsMet(r.needs, needsCounts(states))) return 'requirement_missing';
  for (const { stat, min } of r.stat_min ?? []) {
    const v = stats && Object.prototype.hasOwnProperty.call(stats, stat) ? stats[stat] : undefined;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 20) return 'stat_unknown';
    if (v < min) return 'stat_too_low';
  }
  return undefined;
}

/** #609: what the install rules (#477) still ask of a piece that goes into something worn instead of a limb; undefined when nothing. */
export function wornInstallError(states: readonly CyberwareState[], piece: CyberwareState, stats: InstallOptions['stats']): InstallError | undefined {
  if (piece.rules.requires_unreadable === true) return 'requirement_unreadable';
  const req = requirementError(piece.rules, states, stats);
  if (req) return req;
  const insts = instancesByCanonKey(states);
  return (piece.rules.cross_slots ?? []).some(c => (insts.get(canon(c))?.free ?? 0) < 1) ? 'cross_slot_missing' : undefined;
}

const LIMB_FOUNDATIONS: Readonly<Record<LimbKind, string>> = { arm: 'cyberarm', leg: 'cyberleg' };

/** The foundations a piece is or goes into (canonical names); a natural-limb piece belongs to that limb's cyberlimb. */
function relatedFoundations(r: CyberwareRules, host: string | undefined): string[] {
  if (r.foundational === true) return [canon(r.name)];
  if (host !== undefined) return [canon(host)];
  const hosts = uniqueHosts(r).map(canon);
  return r.natural_limb === undefined ? hosts : [...hosts, LIMB_FOUNDATIONS[r.natural_limb]];
}

/** Checks whether an owned, uninstalled item may be installed (on `side`, into `opts.host`). */
export function validateInstall(
  states: readonly CyberwareState[],
  itemId: string,
  side?: Side,
  opts: InstallOptions = {},
): InstallResult {
  const t = states.find(s => s.id === itemId);
  if (!t) throw new Error('Unknown cyberware item');
  if (t.installed) return { ok: false, reason: 'already_installed' };
  if (t.wornIn !== undefined) return { ok: false, reason: 'in_worn_item' }; // #609: never in two places
  if (t.destroyed) return { ok: false, reason: 'destroyed' };
  const r = t.rules;
  // C4: before the side checks, so the answer is the same whatever side is given.
  if (r.requires_unreadable === true) return { ok: false, reason: 'requirement_unreadable' };
  // #315: before the host checks: treat it first, then buy the foundation. #533: only on the side that is hurt, or on either for a pair.
  const keepsOut = injuryKeepsOut(opts.injuries);
  const pair = r.paired === true && r.natural_limb === undefined;
  const injured = (foundation: string, at: Side | null) => keepsOut(foundation, at, pair && (at === null || isNaturalSide(at)));
  const related = relatedFoundations(r, opts.host);
  if (related.length > 0 && related.every(f => injured(f, side ?? null))) return { ok: false, reason: 'injury_active' };
  if (r.speedware && !t.medicalGrade && hasSpeedware(states)) return { ok: false, reason: 'speedware_limit' };
  const name = canon(t.name);
  const insts = instancesByCanonKey(states);
  const want: Side | null = side ?? null;

  if (t.needsSide && want === null) return { ok: false, reason: 'side_required' };
  if (!t.needsSide && want !== null) return { ok: false, reason: 'side_not_allowed' };
  const extraSide = want !== null && !isNaturalSide(want);
  if (extraSide && !isOption(r)) {
    const mount = mountFor(states, t.name, want);
    if (!mount) return { ok: false, reason: 'mount_missing' };
    if (mount.destroyed) return { ok: false, reason: 'parent_destroyed' };
  }
  const allowed = isSidedFoundation(r) ? sidesFor(states, t.name).length - NATURAL_SIDES.length : 0;
  const installedCount = states.filter(s => isValidInstalled(s) && !s.medicalGrade && canon(s.name) === name).length;
  if (r.max_per_character !== undefined && !t.medicalGrade && installedCount >= r.max_per_character + allowed) {
    return { ok: false, reason: 'max_per_character' };
  }

  if (!isOption(r)) {
    if (!fitsLocation(states, r)) return { ok: false, reason: 'location_full' };
    if (isSidedFoundation(r) && want !== null) {
      if (insts.has(sideKey(name, want))) return { ok: false, reason: 'side_taken' };
      // Natural-limb pieces of this limb's kind on that side move into it (R-A8): they must fit its slots.
      const kind = limbKindOf(t.name);
      // A medical-grade limb has 0 slots, which is not a limb limit: skip the overflow check (A1).
      if (kind !== undefined && !t.medicalGrade) {
        const limbUsed = states
          .filter(s => isValidInstalled(s) && s.parentKey === null && s.side === want && s.rules.natural_limb === kind)
          .reduce((sum, s) => sum + costOf(s.rules), 0);
        if (limbUsed > capacityOf(r)) return { ok: false, reason: 'limb_options_overflow' };
      }
    }
    const req = requirementError(r, states, opts.stats);
    if (req) return { ok: false, reason: req };
    return { ok: true, side: want };
  }

  // Host resolution, the same as Pass C (canonical comparisons on both sides, R-S5).
  const hosts = uniqueHosts(r);
  if (opts.host !== undefined && !hosts.some(h => canon(h) === canon(opts.host as string))) {
    return { ok: false, reason: 'host_not_allowed' };
  }
  const named = opts.host === undefined ? hosts : hosts.filter(h => canon(h) === canon(opts.host as string));
  const hostInst = (h: string, which: Side | null) =>
    (which !== null ? insts.get(instKey(h, which)) : undefined) ?? insts.get(instKey(h, null));
  const present: FoundationInstance[] = [];
  for (const h of named) {
    const i = hostInst(h, want);
    if (i && !present.includes(i)) present.push(i);
  }
  const usable = present.filter(i => !i.medicalGrade);
  if (usable.length > 1) return { ok: false, reason: 'host_required' };
  const inst: FoundationInstance | undefined = usable[0];
  const natural = r.natural_limb !== undefined && opts.host === undefined && want !== null && !extraSide;

  if (!inst) {
    // A medical-grade host has no option slots; a natural-limb option is placed as on a natural limb.
    if (present.length > 0 && !natural) return { ok: false, reason: 'parent_medical_grade' };
    if (!natural) return { ok: false, reason: 'parent_missing' };
    if (injured(LIMB_FOUNDATIONS[r.natural_limb as LimbKind], want)) return { ok: false, reason: 'injury_active' };
    const pieces = states.filter(s => s.id !== t.id && isValidInstalled(s) && s.parentKey === null && s.side === want
      && s.rules.natural_limb === r.natural_limb && s.rules.requires_unreadable !== true);
    if (pieces.some(p => canon(p.name) === name)) {
      return { ok: false, reason: r.paired === true ? 'already_on_side' : 'duplicate_in_parent' };
    }
    if (r.standard_end !== true && pieces.some(p => p.rules.standard_end !== true)) {
      return { ok: false, reason: 'natural_limb_taken' };
    }
  } else {
    if (injured(inst.name, inst.side ?? want)) return { ok: false, reason: 'injury_active' };
    if (inst.destroyed) return { ok: false, reason: 'parent_destroyed' };
    // R-A8: a paired option needs usable instances of the RESOLVED host on two sides.
    const usableOn = (which: Side) => {
      const i = insts.get(instKey(inst.name, which));
      return i !== undefined && !i.medicalGrade && !i.destroyed;
    };
    if (r.paired === true && r.natural_limb === undefined && t.needsSide && SIDES.filter(usableOn).length < 2) {
      return { ok: false, reason: 'pair_needs_two' };
    }
    if (inst.free < costOf(r)) return { ok: false, reason: 'no_free_slots' };
    if (r.extra_slots && inst.children.some(c => c.rules.extra_slots)) return { ok: false, reason: 'duplicate_in_parent' };
    if (!inst.pooled && r.repeatable !== true && inst.children.some(c => canon(c.name) === name)) {
      return { ok: false, reason: r.paired === true ? 'already_on_side' : 'duplicate_in_parent' };
    }
  }

  const req = requirementError(r, states, opts.stats);
  if (req) return { ok: false, reason: req };

  for (const crossName of r.cross_slots ?? []) {
    const crossKey = canon(crossName);
    if (injured(crossKey, want)) return { ok: false, reason: 'injury_active' };
    const cross = (want ? insts.get(sideKey(crossKey, want)) : undefined) ?? insts.get(crossKey);
    const needed = cross === inst ? costOf(r) + 1 : 1;
    if (!cross || cross.free < needed) return { ok: false, reason: 'cross_slot_missing' };
  }
  const host = inst && (limbKindOf(inst.name) !== undefined || hosts.length > 1) ? inst.name : undefined;
  return host === undefined ? { ok: true, side: want } : { ok: true, side: want, host };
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
