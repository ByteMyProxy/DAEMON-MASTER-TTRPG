/**
 * #625: Reputation (Core PDF p.194-195). A level awarded for a deed, never a counter: a new deed takes the place of the old one only when its level is
 * higher. A shameful deed can also replace a good Reputation of a higher level when the GM says so, and then counts against the character.
 * Pure, server and UI. What a level means is the book's table, which the GM looks up.
 */
import { REPUTATION_EVENTS_MAX, type ReputationEvent, type ReputationStatus } from '../types/reputation.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { ownValue } from '../utils/rawObject.js';

/** The top level of the book's table. */
export const REPUTATION_MAX = 10;
/** Invented caps: characters of a deed, and awards the GM is told about. */
export const REPUTATION_DEED_MAX = 200;
const GM_AWARDS = 5;

export const REPUTATION_ERRORS = Object.freeze({
  INVALID: 'Invalid Reputation award',
  LEVEL: 'A Reputation Level is a whole number from 1 to 10',
  LEVEL_CORRECTION: 'A Reputation Level is a whole number from 0 to 10',
  DEED: 'Say which deed the Reputation is for (up to 200 characters)',
  TOO_MANY: 'One message awards one Reputation',
  OLD: 'Reputation is awarded for a deed, not added up',
  FAILED: 'Reputation was not awarded',
});
/** Every refusal text a client may show as it is. */
export const REPUTATION_REFUSALS: ReadonlySet<string> = new Set(Object.values(REPUTATION_ERRORS));

/** `base` is the level. Without a `deed` above 0 nobody wrote down what it was for. */
export interface Reputation { base: number; deed?: string; negative?: true }

export interface ReputationAward {
  level: number;
  deed: string;
  negative: boolean;
  /** The GM's choice: a shameful deed takes the place of a good Reputation, whatever its level. */
  replace: boolean;
  /** Set by hand: takes effect at any level, 0 included. */
  correction: boolean;
}

export interface AwardResult { replaced: boolean; previous: Reputation; current: Reputation }

export const cleanDeed = (raw: unknown): string =>
  (typeof raw === 'string' ? capCodePoints(stripInvisible(raw.replace(/[\t\r\n]/g, ' ')).trim(), REPUTATION_DEED_MAX).trim() : '');

const reputationOf = (base: number, deed: string, negative: boolean): Reputation =>
  (base === 0 ? { base } : { base, ...(deed === '' ? {} : { deed }), ...(negative ? { negative: true as const } : {}) });

/** What is stored, put right: files from before #625 hold a counter, which may be a fraction or out of range. */
export function readReputation(raw: unknown): Reputation {
  const own = typeof raw === 'object' && raw !== null ? raw : null;
  const base = ownValue(own, 'base');
  const level = typeof base === 'number' && Number.isFinite(base) ? Math.min(REPUTATION_MAX, Math.max(0, Math.round(base))) : 0;
  return reputationOf(level, cleanDeed(ownValue(own, 'deed')), ownValue(own, 'negative') === true);
}

/** Writes level, deed and flag onto the stored object and leaves the rest of it alone. */
export function setReputation(stored: object, next: Reputation): void {
  const o = stored as Reputation;
  o.base = next.base;
  if (next.deed === undefined) delete o.deed; else o.deed = next.deed;
  if (next.negative) o.negative = true; else delete o.negative;
}

function isEvent(raw: unknown): boolean {
  if (typeof raw !== 'object' || raw === null) return false;
  const level = ownValue(raw, 'level');
  return typeof ownValue(raw, 'at') === 'string' && typeof ownValue(raw, 'reason') === 'string'
    && (level === undefined || (Number.isInteger(level) && (level as number) >= 0 && (level as number) <= REPUTATION_MAX));
}

/** Puts the Reputation of a world state right in place, before the schema checks it: level, deed and history. Anything that is no world state is left alone. */
export function settleReputation(state: unknown): void {
  const stored = typeof state === 'object' && state !== null ? ownValue(state, 'reputation') : undefined;
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return;
  setReputation(stored, readReputation(stored));
  // A damaged history would otherwise break every reader of it, the GM's prompt first
  const history = stored as { events?: unknown };
  if (Array.isArray(history.events)) history.events = history.events.filter(isEvent).slice(-REPUTATION_EVENTS_MAX);
  else delete history.events;
}

const AWARD_KEYS: ReadonlySet<string> = new Set(['level', 'deed', 'negative', 'replace', 'correction']);

/** A request as an award, or the text it is refused with. */
export function readAward(raw: unknown): ReputationAward | string {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || Object.keys(raw).some((k) => !AWARD_KEYS.has(k))) return REPUTATION_ERRORS.INVALID;
  const flags = ['negative', 'replace', 'correction'].map((k) => ownValue(raw, k) ?? false);
  if (flags.some((f) => typeof f !== 'boolean')) return REPUTATION_ERRORS.INVALID;
  const [negative, replace, correction] = flags as boolean[];
  const level = ownValue(raw, 'level');
  if (typeof level !== 'number' || !Number.isInteger(level) || level < (correction ? 0 : 1) || level > REPUTATION_MAX) {
    return correction ? REPUTATION_ERRORS.LEVEL_CORRECTION : REPUTATION_ERRORS.LEVEL;
  }
  const said = ownValue(raw, 'deed') ?? '';
  // Twice the cap in UTF-16 units is what the longest deed can have
  if (typeof said !== 'string' || said.length > 2 * REPUTATION_DEED_MAX || [...said.trim()].length > REPUTATION_DEED_MAX) return REPUTATION_ERRORS.DEED;
  const deed = cleanDeed(said);
  if (deed === '' && !correction) return REPUTATION_ERRORS.DEED;
  return { level, deed, negative: negative === true, replace: replace === true, correction: correction === true };
}

export function applyAward(previous: Reputation, award: ReputationAward): AwardResult {
  const replaced = award.correction || award.level > previous.base || (award.negative && award.replace && !previous.negative);
  return { replaced, previous, current: replaced ? reputationOf(award.level, award.deed, award.negative) : previous };
}

/** Only then does it matter whether the GM lets a shameful deed take the place of the Reputation there is. */
export const mayReplace = (current: Reputation, level: number, negative: boolean): boolean =>
  negative && !current.negative && current.base > 0 && level <= current.base;

export const deedText = (r: Reputation): string => r.deed ?? (r.base > 0 ? 'Deed unknown' : 'No Reputation yet');

/** The level with its sign word, for a line of text. */
export const levelText = (r: Reputation): string => `${r.base}${r.negative ? ' (negative)' : ''}`;

/** One line of the history: `+2`, `Level 4 (negative)`. */
export function eventText(e: ReputationEvent): string {
  if (e.level === undefined) return e.amount === undefined ? '' : e.amount > 0 ? `+${e.amount}` : String(e.amount);
  const level = `Level ${levelText({ base: e.level, ...(e.negative ? { negative: true } : {}) })}`;
  return e.correction ? `${level}, corrected` : e.replaced ? level : `${level}, no change`;
}

export interface ReputationForGM {
  level: number;
  deed?: string;
  negative: boolean;
  /** Newest first. */
  awards?: { level: number; deed: string; negative: boolean; replaced: boolean }[];
}

export function reputationForGM(status: Pick<ReputationStatus, 'base' | 'deed' | 'negative' | 'events'>): ReputationForGM {
  const awards = status.events.flatMap((e) => (e.level === undefined || e.correction || e.faction !== undefined ? [] : [{ level: e.level, deed: e.reason, negative: e.negative === true, replaced: e.replaced === true }]))
    .slice(-GM_AWARDS).reverse();
  return {
    level: status.base,
    ...(status.base > 0 ? { deed: status.deed ?? 'unknown' } : {}),
    negative: status.negative === true,
    ...(awards.length > 0 ? { awards } : {}),
  };
}
