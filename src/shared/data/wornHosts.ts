/**
 * Things to wear that hold cyberware options (#609): a Battleglove holds options of a Cyberarm (Core Rulebook PDF p.348), Smart Glasses those of a
 * Cybereye (p.355). They work while the item is worn.
 *
 * Such an option is a cyberware row that is not installed and names the item it is in (`WORN_IN_KEY`); whether it works is derived in
 * `readCyberware`. What an item holds is read from its live catalog row; other wording holds nothing (#252). Pure, server and UI.
 */
import { asObject, ownValue } from '../utils/rawObject.js';
import { canonicalCyberwareName } from '../utils/cyberware.js';
import { EXOTIC_LIMITS, exoticRulesOf, readCount } from '../combat/exoticRules.js';
import { isArmDeckOption } from '../netrunning/deck.js';
import { limbKindOf, optionSlotCost, readWornIn, type CyberwareLookup, type CyberwareState } from './cyberwareInstall.js';
import { isSide, type Side } from './cyberwareMounts.js';
import { isChip, isQuickChangeMount } from './quickChange.js';

export interface WornHost { kind: 'arm' | 'eye'; slots: number }

/** Fixed texts. */
export const WORN_ERRORS = {
  INVALID: 'Invalid request',
  NO_HOST: 'This item holds no cyberware options',
  NO_OPTION: 'This cyberware does not fit in there',
  IN_BODY: 'Take it out of the body first',
  TAKE_OUT: 'It is in something you wear: take it out of there first',
  IN_ANOTHER: 'It is in another item: take it out of there first',
  NOT_IN_IT: 'That is not in this item',
  DESTROYED: 'It is destroyed: repair it first',
  NO_ROOM: 'There are not enough free option slots',
  TWICE: 'There is one of these in it already',
  DECK: 'The app cannot put a cyberdeck into a glove',
  ARM: 'Choose the arm: left or right',
  NO_ARM: 'This item has no side',
  ARM_TAKEN: 'There is a glove on that arm already',
  ARM_OFF: 'That arm is off',
  MOVE: 'Take the glove off first',
  ONE_PAIR: 'You can wear only one pair of these: take the other one off first',
  DECK_IN_USE: 'The cyberdeck in that arm is in use',
  COVERED: 'It is under the glove: take the glove off first',
  SALE: 'Take it off and its options out first',
  GLOVE_ON: 'There is a glove on that arm: take it off first',
} as const;

const TEXT_MAX = 2000;
const EYE_RE = /\b(?:contains|has) (\d{1,2}|[a-z]{3,6}) (?:option )?slots for (?:cybereye|cyberoptic) options\b/i;

/** What an item holds; null when it holds nothing. `row`: its live catalog row. */
export function hostOf(category: string, row: unknown): WornHost | null {
  if (category === 'weapons' || category === 'weapon') {
    const slots = exoticRulesOf(row)?.option_slots;
    return slots === undefined ? null : { kind: 'arm', slots };
  }
  const text = category === 'gear' ? ownValue(asObject(row), 'description') : undefined;
  const slots = typeof text === 'string' ? readCount(EYE_RE.exec(text.slice(0, TEXT_MAX))?.[1]) : undefined;
  const [min, max] = EXOTIC_LIMITS.option_slots;
  return slots !== undefined && slots >= min && slots <= max ? { kind: 'eye', slots } : null;
}

type WornRow = { item_category: string; equipped: number; slot?: string | null; item_data: unknown };
/** The arm a glove is on: no other weapon row has a side. Null for anything else, and for a glove that is not worn. */
export const gloveSide = (row: WornRow): Side | null =>
  row.equipped === 1 && (row.item_category === 'weapons' || row.item_category === 'weapon') && isSide(row.slot) ? row.slot : null;

/** Why this item cannot leave the inventory: it is in something worn, holds something, or is a glove on an arm. Null when nothing keeps it. */
export function keptByWearing(row: WornRow & { id: string }, rows: readonly (WornRow & { id: string })[]): string | null {
  const linked = (r: WornRow): string | null => (r.item_category === 'cyberware' && r.equipped !== 1 ? readWornIn(r.item_data) : null);
  const host = linked(row);
  if (host !== null && rows.some((r) => r.id === host)) return WORN_ERRORS.TAKE_OUT;
  return gloveSide(row) !== null || rows.some((r) => linked(r) === row.id) ? WORN_ERRORS.SALE : null;
}

export const usedIn = (hosted: readonly CyberwareState[]): number => hosted.reduce((sum, s) => sum + optionSlotCost(s.rules), 0);

/** Why this piece cannot go into that item; null when it can (`wornInstallError` asks the rest). `hosted`: everything in it now, destroyed pieces included. */
export function hostProblem(host: WornHost, piece: CyberwareState, hosted: readonly CyberwareState[], lookup: CyberwareLookup): string | null {
  const { rules } = piece;
  const parts = [...(rules.hosts ?? []), ...(rules.natural_limb === undefined ? [] : [`cyber${rules.natural_limb}`])];
  // A chip goes into the body only: its Humanity Loss is paid once, and nothing is paid here
  const fits = parts.some((h) => (host.kind === 'arm' ? limbKindOf(h) === 'arm' : canonicalCyberwareName(h) === 'cybereye'));
  if (piece.wornIn !== undefined) return WORN_ERRORS.IN_ANOTHER;
  if (piece.installed) return WORN_ERRORS.IN_BODY;
  if (!fits || rules.foundational || rules.standard_end || rules.mount || rules.extra_slots || rules.chipware_socket || isChip(rules, lookup) || piece.medicalGrade
    || isQuickChangeMount(piece.name)) return WORN_ERRORS.NO_OPTION;
  if (isArmDeckOption(piece.name)) return WORN_ERRORS.DECK;
  if (piece.destroyed) return WORN_ERRORS.DESTROYED;
  const name = canonicalCyberwareName(piece.name);
  if (!rules.repeatable && hosted.some((s) => canonicalCyberwareName(s.name) === name)) return WORN_ERRORS.TWICE;
  return usedIn(hosted) + optionSlotCost(rules) > host.slots ? WORN_ERRORS.NO_ROOM : null;
}
