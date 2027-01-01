/**
 * External Linear Frames (#610, Core Rulebook PDF p.355): a frame that is worn raises BODY to its value while the character is plugged into it,
 * and takes its sets of Interface Plugs for that (p.360). Maximum HP and the Death Save stay as they are without it, so its effect is never
 * part of `BodyEffects`: whoever works out BODY for a check adds `frameEffect`.
 *
 * What a frame does is read from its live catalog text; a text that leaves something out or says it twice is no frame (#252). Pure, server and UI.
 */
import type { BodyEffect } from '../rules/derived.js';
import { readCount } from '../combat/exoticRules.js';
import { canonicalCyberwareName } from '../utils/cyberware.js';
import { readShorted } from './cyberwareCondition.js';
import { readCyberware, type CyberwareLookup, type CyberwareRowInput, type CyberwareState } from './cyberwareInstall.js';

export interface LinearFrame { body: number; plugs: number }
/** A frame that is worn. `plugs`: the sets of Interface Plugs it takes. `problem`: why it does nothing. */
export interface FrameView extends LinearFrame { id: string; name: string; working: boolean; problem?: string }

/** Fixed texts. */
export const FRAME_ERRORS = {
  ONE: 'You can wear only one Linear Frame: take the other one off first',
  SHORTED: 'It is shorted out',
  NO_PLUGS: 'You have not enough working Interface Plugs for it',
  PLUGS_IN_USE: 'Your Interface Plugs are in something else (a cyberdeck or a vehicle)',
} as const;

const TEXT_MAX = 2000;
const BODY_MAX = 20;
const PLUGS_MAX = 5;
const RAISES_RE = /\bincreases (?:their|your|the user's) BODY to (\d{1,2}|[a-z]{3,6}) while plugged in(?:to)?\b/gi;
const PLUGS_RE = /\brequires (\d{1,2}|[a-z]{3,6}) installations? of Interface Plugs\b/gi;
const CAP_RE = /\bcannot (?:raise|increase) (?:their|your|the user's) BODY (?:above (\d{1,2})|to (\d{1,2}) or higher)\b/i;
const NEGATED_RE = /\b(?:not|never|cannot)\b/i;

export function readFrame(description: unknown): LinearFrame | null {
  if (typeof description !== 'string') return null;
  const text = description.slice(0, TEXT_MAX).replace(/\u2019/g, "'");
  const sentences = text.split('.');
  const raises = sentences.flatMap((s) => [...s.matchAll(RAISES_RE)].map((m) => (NEGATED_RE.test(s) ? undefined : readCount(m[1]))));
  const plugs = [...text.matchAll(PLUGS_RE)].map((m) => readCount(m[1]));
  const vitals = sentences.filter((s) => /\bHP\b/.test(s) && /\bDeath Save/i.test(s));
  const caps = sentences.filter((s) => /\bcannot (?:raise|increase)\b/i.test(s)).map((s) => CAP_RE.exec(s));
  const [body] = raises;
  const [sets] = plugs;
  if (raises.length !== 1 || body === undefined || body < 1 || body > BODY_MAX) return null;
  if (plugs.length !== 1 || sets === undefined || sets < 1 || sets > PLUGS_MAX) return null;
  if (vitals.length !== 1 || !NEGATED_RE.test(vitals[0]) || caps.length > 1) return null;
  if (caps.length === 1) {
    const cap = caps[0];
    if (!cap || body > (cap[1] === undefined ? Number(cap[2]) - 1 : Number(cap[1]))) return null;
  }
  return { body, plugs: sets };
}

const PLUGS = canonicalCyberwareName('Interface Plugs');

/**
 * The frames that are worn, oldest first. Only the first one can work; older data can hold a second. `textOf`: the live catalog text of a gear row.
 * `setsInUse`: sets of Interface Plugs that something else takes now, a cyberdeck in a run.
 */
export function wornFrames(rows: readonly CyberwareRowInput[], lookup: CyberwareLookup, textOf: (row: CyberwareRowInput) => unknown, setsInUse: number): FrameView[] {
  const worn = rows.flatMap((row) => {
    const frame = row.item_category === 'gear' && row.equipped === 1 ? readFrame(textOf(row)) : null;
    return frame ? [{ row, frame }] : [];
  }).sort((a, b) => (a.row.acquired_at ?? '').localeCompare(b.row.acquired_at ?? '') || (a.row.id < b.row.id ? -1 : 1));
  if (worn.length === 0) return [];
  const sets = workingPlugs(readCyberware(rows, lookup));
  return worn.map(({ row, frame }, i): FrameView => {
    const problem = i > 0 ? FRAME_ERRORS.ONE
      : readShorted(row.item_data) !== null ? FRAME_ERRORS.SHORTED
      : sets < frame.plugs ? FRAME_ERRORS.NO_PLUGS
      : sets - setsInUse < frame.plugs ? FRAME_ERRORS.PLUGS_IN_USE : undefined;
    return { id: row.id, name: row.item_name, ...frame, working: problem === undefined, ...(problem === undefined ? {} : { problem }) };
  });
}

/** Sets of Interface Plugs that work, whatever they are plugged into. */
export const workingPlugs = (states: readonly CyberwareState[]): number =>
  states.filter((s) => s.working && !s.medicalGrade && canonicalCyberwareName(s.name) === PLUGS).length;

/** What a worn frame does to BODY: with the implants' effects the highest value counts, nothing adds up. */
export const frameEffect = (frame: FrameView | null | undefined): BodyEffect[] => (frame?.working ? [{ kind: 'set', value: frame.body }] : []);

/** One line for the Gear tab. */
export const frameLine = ({ body, plugs, working, problem }: FrameView): string =>
  (working ? `Plugged in: BODY ${body}. It takes ${plugs} ${plugs === 1 ? 'set' : 'sets'} of Interface Plugs; HP and Death Save stay as they are` : `Not plugged in (BODY ${body}): ${problem}`);
