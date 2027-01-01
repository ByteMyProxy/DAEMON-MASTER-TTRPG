/**
 * What gear does to the character's attacks: cyberoptics that help an Aimed Shot or a shot at long range (#551, Core Rulebook PDF p.113,
 * p.362), and what is fitted to the weapon, a scope or a Smartgun Link (#605, p.116, p.345, p.367).
 *
 * Pure, for the server and the Attack form. Read from the catalog text when it is needed; a text without a condition that
 * is known here gives no bonus and is never guessed (#252).
 */
import type { AttackKind } from '../combat/rules.js';
import type { RollModifier } from '../dice/modifiers.js';
import { meaningNameKey } from '../types/gamedata.js';
import { asObject, ownValue } from '../utils/rawObject.js';

export type AttackBonus = { value: number; excludes?: string[] } & (
  | { kind: 'aimed' }
  /** Single shot or Aimed Shot at a target at least this far away (m/yds). */
  | { kind: 'range'; min_range: number }
  /** Every Ranged Attack. */
  | { kind: 'ranged' }
);
export type AttackBonusView = AttackBonus & { name: string };

/** Invented bound: the longest entry of the range table (p.174) is far below it. */
export const MAX_DISTANCE = 10_000;
export const DISTANCE_ERROR = `distance must be a whole number from 0 to ${MAX_DISTANCE}`;

const TEXT_MAX = 2000;
const TERMS_MAX = 3;
const VALUE_MAX = 10;
/** Both are whole sentences: a word before or after that is not known here can be one more condition. */
const AIMED_RE = /(?:^|\. ?)(?:User gets an? |Adds )?\+(\d{1,2}) to (?:their |your |the )?Check when making (?:an )?Aimed Shots?(?= ?(?:\.|$))/i;
const RANGE_RE = /(?:^|\. ?)When attacking a target (\d{1,3}) ?m\/ya?r?ds or (?:further|farther)\b[^.+]{0,40}\bsingle shot\b[^.+]{0,30}\bAimed Shot,[^.+]{0,20}\+(\d{1,2}) to your Check(?= ?(?:\.|$))/i;
const EXCLUDES_RE = /\bDoes not stack with ([^.]{1,100})/i;
/** The Link's own sentence; "one" is the weapon it is on. */
const LINK_RE = /(?:^|[.?!] ?)(?:Because )?when making Ranged Attacks with one, you add a \+(\d{1,2}) to your Check(?= ?(?:\.|$))/i;
const CONNECTION_RE = /\bmust be connected to you with Interface Plugs or a Subdermal Grip\b/i;
const HOUR_RE = /(?:^|\. ?)Installing or uninstalling [^.]{1,60} takes an hour(?= ?(?:\.|$))/i;
const SMARTGUN_RE = /\bmake use of Smartguns\b/i;

/** `noStack`: the `does_not_stack_with` list of a weapon attachment, whose `effect` is read the same way. */
export function readAttackBonus(text: unknown, noStack: readonly string[] = []): AttackBonus | undefined {
  if (typeof text !== 'string') return undefined;
  const t = text.slice(0, TEXT_MAX);
  const range = RANGE_RE.exec(t);
  const value = Number(range ? range[2] : AIMED_RE.exec(t)?.[1]);
  if (!(value >= 1 && value <= VALUE_MAX)) return undefined;
  const printed = EXCLUDES_RE.exec(t)?.[1];
  const excludes = [...noStack, ...(printed === undefined ? [] : [printed.trim()])];
  const more = excludes.length > 0 ? { excludes } : {};
  return range ? { kind: 'range', min_range: Number(range[1]), value, ...more } : { kind: 'aimed', value, ...more };
}

const effectOf = (item: unknown): string => {
  const text = ownValue(asObject(item), 'effect');
  return typeof text === 'string' ? text.slice(0, TEXT_MAX) : '';
};

/** #605: what an attachment adds to attacks with the weapon it is on; `item` is its live catalog row. */
export function readAttachmentBonus(item: unknown): AttackBonusView | undefined {
  const o = asObject(item);
  const [name, list] = [ownValue(o, 'name'), ownValue(o, 'does_not_stack_with')];
  if (typeof name !== 'string') return undefined;
  const text = effectOf(item);
  const value = Number(LINK_RE.exec(text)?.[1]);
  const bonus: AttackBonus | undefined = value >= 1 && value <= VALUE_MAX ? { kind: 'ranged', value }
    : readAttackBonus(text, Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []);
  return bonus && { name, ...bonus };
}
/** It does nothing until it is connected to whoever fires the weapon. */
export const needsConnection = (item: unknown): boolean => CONNECTION_RE.test(effectOf(item));
/** The hours that fitting it takes, and taking it off. */
export const fittingHours = (item: unknown): number => (HOUR_RE.test(effectOf(item)) ? 1 : 0);

/** Interface Plugs and Subdermal Grip. */
export const readsSmartgun = (text: unknown): boolean => typeof text === 'string' && SMARTGUN_RE.test(text.slice(0, TEXT_MAX));

/** A printed exclusion says what kind of item it means ("... Weapon Attachment"); the item's own name does not. */
const excludedKey = (printed: string): string => meaningNameKey(printed.replace(/ (?:Weapon Attachment|Cyberware)$/i, ''));
const excludes = (a: AttackBonusView, b: AttackBonusView): boolean => (a.excludes ?? []).some((x) => excludedKey(x) === meaningNameKey(b.name));

/** How the weapon is fired; a launcher fires single shots (p.362). Suppressive Fire is no attack. */
export type BonusMode = 'single' | 'autofire' | 'shell' | 'suppressive';
/** Those that can count at all for a weapon fired like that: a scope helps a single shot or an Aimed Shot only. */
export const bonusesFor = (bonuses: readonly AttackBonusView[], mode: BonusMode): readonly AttackBonusView[] =>
  (mode === 'single' ? bonuses : mode === 'suppressive' ? [] : bonuses.filter((b) => b.kind === 'ranged'));

/**
 * The terms of one attack, out of everything that could help it in one call: the cyberware's bonuses and those of what is on the weapon.
 * Copies of a piece count once, and of two that do not stack the higher one counts. A shot whose distance nobody said gets no bonus for range.
 * They are all of the source `cyberware`, whose places in a roll are counted for both (`modifiers.ts`).
 */
export function attackBonusTerms(bonuses: readonly AttackBonusView[], attack: { kind: AttackKind; aimed: boolean; distance?: number; mode: BonusMode }): RollModifier[] {
  const taken: AttackBonusView[] = [];
  const met = bonusesFor(bonuses, attack.mode).filter((b) => (b.kind === 'aimed' ? attack.aimed : b.kind === 'ranged' ? attack.kind === 'ranged'
    : attack.kind === 'ranged' && attack.distance !== undefined && attack.distance >= b.min_range));
  for (const b of [...met].sort((x, y) => y.value - x.value)) {
    if (taken.length < TERMS_MAX && !taken.some((t) => meaningNameKey(t.name) === meaningNameKey(b.name) || excludes(t, b) || excludes(b, t))) taken.push(b);
  }
  return taken.map((b) => ({ source: 'cyberware', label: b.name, value: b.value }));
}
