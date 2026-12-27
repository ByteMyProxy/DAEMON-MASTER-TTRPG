/**
 * Speedware (#548, Core Rulebook PDF p.113, p.360): neuralware that raises Initiative. One kind is always on; the other
 * is switched on with an Action, lasts for a short while and then has to cool down. A body takes one piece of it.
 *
 * Pure, for the server, the wizard and the Combat window. What a piece does is read from its catalog text when it is
 * needed; a text that cannot be read whole gives no bonus and is never guessed (#252). Stored state is untrusted.
 */
import { ROUNDS_PER_MINUTE } from '../combat/rules.js';
import type { RollModifier } from '../dice/modifiers.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { canonicalCyberwareName } from '../utils/cyberware.js';

export type Speedware =
  | { kind: 'always_on'; bonus: number }
  | { kind: 'activated'; bonus: number; rounds: number; cooldown_hours: number }
  | { kind: 'unreadable' };

/** World state `speedware`: a piece that was switched on. It goes away when the cooldown is over. */
export interface SpeedwareState {
  /** The inventory row that is on. The cooldown is the body's: another piece put in meanwhile waits for it too. */
  item_id: string;
  cooldown_hours: number;
  /** On, before Initiative is rolled: how long it lasts. The app has no clock, so its time starts with Round 1. */
  rounds?: number;
  /** On in a fight: `round` is the first Round without it. */
  until?: { encounter: string; round: number };
}

/** The character's piece as it is now (`combat-status`, the Initiative roll and the GM read the same). */
export interface SpeedwareView {
  name: string;
  kind: Speedware['kind'];
  /** Absent when the text could not be read. */
  bonus?: number;
  /** Whether an Initiative rolled now gets the bonus. */
  active: boolean;
  /** The last Round it is on, in a fight with Initiative rolled. */
  last_round?: number;
  /** Hours until it can be switched on again; 0 = ready. */
  cooldown_hours: number;
}

export const SPEEDWARE_ERRORS = Object.freeze({
  NONE: 'No working Speedware is installed',
  ALWAYS_ON: 'This Speedware is always on',
  ACTIVE: 'The Speedware is already active',
  COOLDOWN: 'The Speedware is cooling down',
  UNREADABLE: 'What this Speedware does cannot be read from the catalog',
} as const);

export const SPEEDWARE_LIMIT_TEXT = 'Only one piece of Speedware can be installed';

/** Invented bounds: ten minutes, a week. */
export const SPEEDWARE_LIMITS = Object.freeze({ bonus: 10, rounds: 200, hours: 168 });

const TEXT_MAX = 2000;
/** An import can lose or move the sentence that says what they are, so these two count by name too. */
const CORE_NAMES: ReadonlySet<string> = new Set(['kerenzikov', 'sandevistan']);
const STARTS_RE = /^(?:Always[- ]on )?Speedware\b/i;
const OPTION_RE = /^Neuralware Option$/i;

const WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const NUMBER = `(\\d{1,3}|an?|${WORDS.join('|')})`;
const BONUS_RE = /\+(\d{1,2}) to (?:[a-z']{1,20} ){0,4}Initiative\b/i;
const LASTS_RE = new RegExp(`\\b(?:for|in|during|within|lasts) (?:the next )?(?:${NUMBER} )?(minutes?|rounds?)\\b`, 'i');
const COOLDOWN_RES = [
  new RegExp(`\\b${NUMBER}[- ]hours? cool[- ]?down\\b`, 'i'),
  new RegExp(`\\bcool[- ]?down(?: period)? of ${NUMBER} hours?\\b`, 'i'),
  new RegExp(`\\bagain for ${NUMBER} hours?\\b`, 'i'),
];

function numberIn(word: string | undefined, max: number): number | null {
  if (word === undefined) return null;
  const w = word.toLowerCase();
  const n = w === 'a' || w === 'an' ? 1 : WORDS.includes(w) ? WORDS.indexOf(w) + 1 : Number(w);
  return Number.isInteger(n) && n >= 1 && n <= max ? n : null;
}

function roundsIn(text: string): number | null {
  const m = LASTS_RE.exec(text);
  if (!m) return null;
  const unit = m[2].toLowerCase();
  const n = m[1] === undefined ? (unit.endsWith('s') ? null : 1) : numberIn(m[1], SPEEDWARE_LIMITS.rounds);
  const rounds = n === null ? null : unit.startsWith('minute') ? n * ROUNDS_PER_MINUTE : n;
  return rounds !== null && rounds <= SPEEDWARE_LIMITS.rounds ? rounds : null;
}

/**
 * What a catalog row's text says, null when it is no Speedware. Its first sentence has to say so ("Neuralware Option."
 * left out): a later one can belong to the next row of the table, and other pieces only mention Speedware.
 */
export function readSpeedware(name: string, description: unknown): Speedware | null {
  const text = typeof description === 'string' ? description.slice(0, TEXT_MAX).replace(/\s+/g, ' ') : '';
  const first = text.split('.', 3).map((s) => s.trim()).find((s) => !OPTION_RE.test(s)) ?? '';
  if (!STARTS_RE.test(first) && !CORE_NAMES.has(canonicalCyberwareName(name))) return null;
  const bonus = numberIn(BONUS_RE.exec(text)?.[1], SPEEDWARE_LIMITS.bonus);
  if (bonus === null) return { kind: 'unreadable' };
  if (!/\bactivat/i.test(text)) return { kind: 'always_on', bonus };
  const rounds = roundsIn(text);
  const cooldown_hours = numberIn(COOLDOWN_RES.map((re) => re.exec(text)?.[1]).find((m) => m !== undefined), SPEEDWARE_LIMITS.hours);
  return rounds === null || cooldown_hours === null ? { kind: 'unreadable' } : { kind: 'activated', bonus, rounds, cooldown_hours };
}

const intIn = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** The stored state, cleaned; null when there is none or it cannot be used. */
export function readSpeedwareState(raw: unknown): SpeedwareState | null {
  const o = asObject(raw);
  if (!o) return null;
  const [item_id, cooldown_hours, rounds] = [ownValue(o, 'item_id'), ownValue(o, 'cooldown_hours'), ownValue(o, 'rounds')];
  if (typeof item_id !== 'string' || !intIn(cooldown_hours, 1, SPEEDWARE_LIMITS.hours)) return null;
  const until = asObject(ownValue(o, 'until'));
  const [encounter, round] = [ownValue(until, 'encounter'), ownValue(until, 'round')];
  if (typeof encounter === 'string' && intIn(round, 1, Number.MAX_SAFE_INTEGER)) return { item_id, cooldown_hours, until: { encounter, round } };
  return { item_id, cooldown_hours, ...(intIn(rounds, 1, SPEEDWARE_LIMITS.rounds) ? { rounds } : {}) };
}

/** The fight the character is in, null without one; `round` is null until Initiative is rolled. */
export type Fight = { id: string; round: number | null } | null;

function isOn({ rounds, until }: SpeedwareState, fight: Fight): boolean {
  return until ? fight?.id === until.encounter && (fight.round ?? 0) < until.round : rounds !== undefined;
}

export function speedwareView(piece: { id: string; name: string; speedware: Speedware }, stored: unknown, fight: Fight): SpeedwareView {
  const { name, speedware } = piece;
  if (speedware.kind !== 'activated') {
    return { name, active: speedware.kind === 'always_on', cooldown_hours: 0, ...speedware };
  }
  const state = readSpeedwareState(stored);
  const own = state?.item_id === piece.id ? state : null;
  const active = own !== null && isOn(own, fight);
  return {
    name, kind: 'activated', bonus: speedware.bonus, active, cooldown_hours: state?.cooldown_hours ?? 0,
    ...(active && own.until ? { last_round: own.until.round - 1 } : {}),
  };
}

/** Whether it can be switched on now. */
export const speedwareReady = (view: SpeedwareView): boolean => view.kind === 'activated' && !view.active && view.cooldown_hours === 0;

/** The term of an Initiative roll made now, or undefined. */
export function speedwareTerm(view: SpeedwareView | null): RollModifier | undefined {
  return view?.active && view.bonus !== undefined ? { source: 'cyberware', label: view.name, value: view.bonus } : undefined;
}

/** Switched on now; in a fight with Initiative rolled its Rounds count from this one. */
export function switchedOn(itemId: string, { rounds, cooldown_hours }: Extract<Speedware, { kind: 'activated' }>, fight: Fight): SpeedwareState {
  return dated({ item_id: itemId, cooldown_hours, rounds }, fight);
}

function dated(state: SpeedwareState, fight: Fight): SpeedwareState {
  if (state.rounds === undefined || fight === null || fight.round === null) return state;
  return { item_id: state.item_id, cooldown_hours: state.cooldown_hours, until: { encounter: fight.id, round: fight.round + state.rounds } };
}

/** After a change of the fight: its Rounds begin with Round 1, and it is off once they are over or the fight is. The same object when nothing changed. */
export function settledSpeedware(state: SpeedwareState, fight: Fight): SpeedwareState {
  const now = dated(state, fight);
  return now.until && !isOn(now, fight) ? { item_id: now.item_id, cooldown_hours: now.cooldown_hours } : now;
}

/** After whole hours: it is off, and once it has cooled down nothing is left to store. */
export function speedwareAfterHours(raw: unknown, hours: number): SpeedwareState | undefined {
  const state = readSpeedwareState(raw);
  return state && state.cooldown_hours > hours ? { item_id: state.item_id, cooldown_hours: state.cooldown_hours - hours } : undefined;
}
