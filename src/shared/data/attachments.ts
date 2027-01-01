/**
 * Weapon attachments (#604, Core Rulebook PDF p.343-345): what fits on which weapon, and what a fitted one changes.
 *
 * A fitted attachment is an inventory row of its own that says which weapon it is on (`item_data.attached_to`, the weapon's row id; one row
 * is one attachment). What it does is read from its live catalog row when it is needed; wording that is not known here does nothing (#252).
 * #872: a gun built into cyberware can carry the one attachment its text names; the link is then to the cyberware row.
 * Pure, server and UI.
 */
import { attachmentProblem, EXOTIC_LIMITS, exoticRulesOf } from '../combat/exoticRules.js';
import { RANGED_WEAPON_SKILLS } from '../combat/combatants.js';
import { mostWords, rangeNamesOf, wordsOf } from '../combat/rangeTable.js';
import type { MeleeClass } from '../netrunning/defenseStats.js';
import { meaningNameKey, type Weapon } from '../types/gamedata.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { namedWeapon } from './cyberweapon.js';
import { feedOf, type Feed } from './magazine.js';

export const ATTACHED_KEY = 'attached_to';
/** The slots of every ranged weapon that is no exotic (p.343). */
export const ATTACHMENT_SLOTS = 3;
const MAX_SLOT_COST = EXOTIC_LIMITS.attachment_slots[1];

export const FIT_ERRORS = {
  INVALID: 'Invalid request',
  NO_ATTACHMENT: 'That is no weapon attachment the catalog knows',
  NO_WEAPON: 'The catalog does not know this weapon',
  NO_SLOTS: 'This weapon has no attachment slots',
  NOT_MADE_FOR: 'The rulebook data does not list this weapon for that attachment',
  ONLY_ONE: 'The gun in this cyberware takes no attachment but the one its text names',
  TWICE: 'There is one of these on the weapon already',
  ONE_CLIP: 'There is another magazine on the weapon already',
  NO_CHART: 'The rulebook data does not say how much this magazine holds. Import the Core Rulebook again',
  NO_MAGAZINE: 'The app does not know the magazine of this weapon',
  NO_SIZE: 'The Clip Chart does not list this weapon',
  NO_LARGER: 'This magazine holds no more than the one the weapon has',
  SLOTS_UNKNOWN: 'The rulebook data does not say how many slots this takes',
  NO_ROOM: 'The weapon has not enough free attachment slots',
  FITTED: 'Take it off the weapon first',
  HOUR_FIRST: 'Something on this weapon takes an hour to remove. Take it off the weapon first',
  NOT_ON_IT: 'That is not on this weapon',
  BUILT_IN: 'The weapon is built into cyberware with what is on it',
} as const;

const TEXT_MAX = 2000;
const CLIP_RE = /\bOnly one clip can be attached\b|\bentry on the Clip Chart\b/i;
const COLUMN_RE = /\bequal to its (Extended|Drum) entry on the Clip Chart\b/i;
const MELEE_RE = /\bcan also be used as an? (Very Heavy|Heavy|Medium|Light) Melee Weapon\b/i;

const UNDER_RE = /\bWhen wielded in two hands, the weapon can also be used as an? ([A-Za-z][A-Za-z -]{0,59}?), with only (\d{1,2}) [A-Za-z]{1,30} in its magazine\b/i;

const textOf = (item: unknown): string => {
  const text = ownValue(asObject(item), 'effect');
  return typeof text === 'string' ? text.slice(0, TEXT_MAX) : '';
};

/** A larger magazine, whether or not anybody knows its size; there is one on a weapon at most (p.344-345). */
export const isClip = (item: unknown): boolean => CLIP_RE.test(textOf(item));
/** The column of the Clip Chart a magazine goes by. */
export const clipColumn = (item: unknown): 'Extended' | 'Drum' | undefined => {
  const word = COLUMN_RE.exec(textOf(item))?.[1].toLowerCase();
  return word === 'extended' ? 'Extended' : word === 'drum' ? 'Drum' : undefined;
};
/** A bayonet: the weapon is also a melee weapon of this class. */
export const attachedMelee = (item: unknown): MeleeClass | undefined =>
  MELEE_RE.exec(textOf(item))?.[1].toLowerCase().replace(' ', '_') as MeleeClass | undefined;
/** #606 (p.344): a launcher or shotgun under the barrel: the weapon of the catalog it works as, and what its own magazine holds. */
export function readUnderbarrel(item: unknown): { weapon: string; size: number } | undefined {
  const [, weapon, count] = UNDER_RE.exec(textOf(item)) ?? [];
  const size = Number(count);
  return weapon !== undefined && size >= 1 ? { weapon, size } : undefined;
}
/** The catalog row an underbarrel works as and what it is fed with; null when either is not known, and then it fires nothing (#252). */
export function underbarrelOf(item: unknown, weapons: readonly Weapon[]): { weapon: Weapon; feed: Feed } | null {
  const says = readUnderbarrel(item);
  const weapon = says && namedWeapon(weapons, says.weapon);
  const shoots = weapon?.type === 'ranged' && RANGED_WEAPON_SKILLS.some((s) => s.toLowerCase() === weapon.skill?.toLowerCase()); // a wrong skill is no strike without a round
  const feed = shoots ? feedOf({ ...weapon, magazine: says!.size }) : null;
  return weapon && feed ? { weapon, feed } : null;
}
export const endsConcealment = (item: unknown): boolean => ownValue(asObject(item), 'prevents_concealment') === true;
export const slotCost = (item: unknown): number | undefined => {
  const cost = ownValue(asObject(item), 'slot_cost');
  return typeof cost === 'number' && Number.isInteger(cost) && cost >= 1 && cost <= MAX_SLOT_COST ? cost : undefined;
};

export type FitWeapon = Pick<Weapon, 'name' | 'type' | 'skill' | 'description' | 'ammo_type' | 'magazine' | 'alt_fire' | 'exotic_rules'> & { counterpart?: unknown };

export function slotsOf(weapon: Pick<Weapon, 'type' | 'exotic_rules'>): number {
  if (weapon.type === 'exotic') return exoticRulesOf(weapon)?.attachment_slots ?? 0;
  return weapon.type === 'ranged' ? ATTACHMENT_SLOTS : 0;
}

const RANGED_RE = /^(?:all )?(?:non exotic )?ranged weapons?( except bows(?: (?:and |or )?crossbows)?)?(?: fired with the ([a-z ]{3,30}) skill)?$/;
const plain = (text: string): string => text.slice(0, 200).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** "Heavy Pistol" does not mean a Very Heavy Pistol, nor "SMG" a Heavy SMG. */
const WEIGHTS = ['very', 'heavy', 'medium', 'light'];

/** Whether the attachment is made for this weapon, as its "Eligible" entries say (p.344-345). */
export function isMadeFor(item: unknown, weapon: FitWeapon): boolean {
  const entries = ownValue(asObject(item), 'eligible_weapons');
  if (!Array.isArray(entries)) return false;
  return entries.slice(0, 50).some((entry) => {
    if (typeof entry !== 'string') return false;
    const ranged = RANGED_RE.exec(plain(entry));
    if (ranged) {
      if (ranged[1] && (weapon.skill === 'Archery' || weapon.ammo_type === 'arrow')) return false;
      return ranged[2] === undefined || (RANGED_WEAPON_SKILLS.some((s) => s.toLowerCase() === ranged[2]) && weapon.skill?.toLowerCase() === ranged[2]);
    }
    const words = wordsOf(entry.slice(0, 200));
    return words.length > 0 && rangeNamesOf(weapon).some((name) => {
      const have = new Set(wordsOf(name.slice(0, 200)));
      return words.every((w) => have.has(w)) && WEIGHTS.every((w) => have.has(w) === words.includes(w));
    });
  });
}

export interface ClipSize { weapon: string; size: number }
/** The rounds this magazine holds on that weapon, by the weapon type of the Clip Chart; undefined: the chart does not say. */
export function clipSize(item: unknown, weapon: FitWeapon): number | undefined {
  const sizes = ownValue(asObject(item), 'clip_sizes');
  return Array.isArray(sizes) ? mostWords(sizes as ClipSize[], rangeNamesOf(weapon))?.size : undefined;
}

/** Why this attachment does not go onto the weapon with what is on it, or null. All of them live catalog rows; undefined: not in the catalog. */
export function fitProblem(weapon: FitWeapon | undefined, item: Record<string, unknown> | undefined, fitted: readonly (Record<string, unknown> | undefined)[]): string | null {
  if (!item) return FIT_ERRORS.NO_ATTACHMENT;
  if (!weapon) return FIT_ERRORS.NO_WEAPON;
  const exotic = attachmentProblem(weapon);
  if (exotic !== null) return exotic;
  const slots = slotsOf(weapon);
  if (slots === 0) return FIT_ERRORS.NO_SLOTS;
  if (!isMadeFor(item, weapon)) return FIT_ERRORS.NOT_MADE_FOR;
  const name = plain(String(item.name));
  if (fitted.some((f) => f && plain(String(f.name)) === name)) return FIT_ERRORS.TWICE;
  if (isClip(item)) {
    if (fitted.some(isClip)) return FIT_ERRORS.ONE_CLIP;
    if (!Array.isArray(ownValue(item, 'clip_sizes'))) return FIT_ERRORS.NO_CHART;
    const own = feedOf(weapon)?.size;
    if (own == null) return FIT_ERRORS.NO_MAGAZINE;
    const size = clipSize(item, weapon);
    if (size === undefined) return FIT_ERRORS.NO_SIZE;
    if (size <= own) return FIT_ERRORS.NO_LARGER;
  }
  const cost = slotCost(item);
  if (cost === undefined) return FIT_ERRORS.SLOTS_UNKNOWN;
  return usedSlots(fitted) + cost > slots ? FIT_ERRORS.NO_ROOM : null;
}

/** #872: the same for a gun built into cyberware. `takes`: the attachment its text names; `fitted`: how many are on it, known to the catalog or not. */
export function implantFitProblem(takes: string | undefined, item: Record<string, unknown> | undefined, fitted: number): string | null {
  if (!item) return FIT_ERRORS.NO_ATTACHMENT;
  if (takes === undefined) return FIT_ERRORS.NO_SLOTS;
  if (meaningNameKey(String(item.name)) !== meaningNameKey(takes)) return FIT_ERRORS.ONLY_ONE;
  // What is a weapon or a magazine itself needs a weapon that somebody holds or loads
  if (isClip(item) || attachedMelee(item) !== undefined || readUnderbarrel(item)) return FIT_ERRORS.NOT_MADE_FOR;
  return fitted > 0 ? FIT_ERRORS.TWICE : null;
}

/** One nobody can read still takes a slot. */
export const usedSlots = (fitted: readonly unknown[]): number => fitted.reduce((sum: number, f) => sum + (slotCost(f) ?? 1), 0);

/** What a weapon is fed with the magazine that is on it; two of them (older data) change nothing. */
export function feedWith(weapon: FitWeapon | null | undefined, fitted: readonly unknown[]): Feed | null {
  const feed = feedOf(weapon);
  const clips = fitted.filter(isClip);
  if (!weapon || !feed || feed.size === null || clips.length !== 1) return feed;
  const size = clipSize(clips[0], weapon);
  return size !== undefined && size > feed.size ? { ...feed, size } : feed;
}

export interface AttachRow { id: string; item_category: string; item_data: string }
/** What an attachment can be on: a weapon, or cyberware with a gun in it (#872). */
const isHost = (row: Pick<AttachRow, 'item_category'>): boolean => ['weapon', 'weapons', 'cyberware'].includes(row.item_category);
const linkOf = (row: AttachRow): string | null => {
  if (row.item_category !== 'weapon-attachments') return null;
  const id = ownValue(asObject(row.item_data), ATTACHED_KEY);
  return typeof id === 'string' && id !== '' && id.length <= 100 ? id : null;
};

/** The weapon (or cyberware, #872) an attachment is on; null: it is loose, or that weapon is not among these rows. The one answer to "is it fitted". */
export function fittedOn<T extends AttachRow>(row: AttachRow, rows: readonly T[]): T | null {
  const id = linkOf(row);
  return (id !== null && rows.find((r) => r.id === id && isHost(r))) || null;
}

/** The attachments of every weapon, by the weapon's row id; only attachment rows are read. */
export function attachmentsByWeapon<T extends AttachRow>(rows: readonly T[]): Map<string, T[]> {
  const weapons = new Set<string>();
  const links: { id: string; row: T }[] = [];
  for (const row of rows) {
    if (isHost(row)) weapons.add(row.id);
    const id = linkOf(row);
    if (id !== null) links.push({ id, row });
  }
  const by = new Map<string, T[]>();
  for (const { id, row } of links) if (weapons.has(id)) by.set(id, [...(by.get(id) ?? []), row]);
  return by;
}
