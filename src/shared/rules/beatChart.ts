/**
 * #631: the rules of a Beat Chart (Core PDF p.396-408). Pure, for the server and the UI: the one check of every chart,
 * whoever wrote it.
 *
 * A beat is half an hour of play. A chart opens with its one Hook and ends with its one Climax and its one Resolution;
 * between them Developments and Cliffhangers take turns, and either may come first. The texts of an error are fixed.
 */
import type { BeatChart, BeatEntry, BeatType } from '../types/session.js';
import { asObject, ownValue, parseJsonObject } from '../utils/rawObject.js';
import { plainText } from './jobs.js';

export const BEAT_TYPES: readonly BeatType[] = ['hook', 'development', 'cliffhanger', 'climax', 'resolution'];

/** Core PDF p.398-400 (#633). */
export const HOOK_KINDS: readonly string[] = [
  'Coronet Blue', 'Crisis', 'Discovery', 'False Accusation', 'Kidnapped', 'Looming Threat', 'Murder', 'Play a Cliffhanger',
  'Play a Development', 'Revelation',
];
/** Core PDF p.407. */
export const CLIMAX_KINDS: readonly string[] = ['Final Battle', 'Final Revelation', 'Final Act'];
/** Core PDF p.408. */
export const RESOLUTION_KINDS: readonly string[] = [
  'Antagonist Escapes', 'Antagonist Is Killed', 'Antagonist Toppled', 'Edgerunners Captured', 'Edgerunners Escape',
  'Ending Cliffhanger', 'Greater Threat', 'Happy Ending', 'Pyrrhic Victory',
];
/** The types that have kinds; a kind on any other beat is dropped. */
export const BEAT_KINDS: Partial<Record<BeatType, readonly string[]>> = { hook: HOOK_KINDS, climax: CLIMAX_KINDS, resolution: RESOLUTION_KINDS };

const BEATS_PER_HOUR = 2;
/** The shortest session is the three beats every chart has; the longest is ours. */
export const SESSION_HOURS = { min: 1.5, max: 12 } as const;
export const MIN_BEATS = SESSION_HOURS.min * BEATS_PER_HOUR;
export const MAX_BEATS = SESSION_HOURS.max * BEATS_PER_HOUR;
/** Characters of a beat's texts (ours). `stored`: a chart from before #631 has longer ones, HTML-encoded. */
export const BEAT_LIMITS = { subtype: 200, summary: 500, stored: 3000 } as const;
/** What the player may say a session is about (ours). */
export const IDEA_MAX = 1000;
const START_MAX = 30;

export const BEAT_CHART_ERRORS = {
  HOURS: `A session is ${SESSION_HOURS.min} to ${SESSION_HOURS.max} hours long, in steps of half an hour`,
  COUNT: `A Beat Chart has ${MIN_BEATS} to ${MAX_BEATS} beats`,
  BEAT: 'Every beat must be an object',
  TYPE: `The type of a beat must be one of: ${BEAT_TYPES.join(', ')}`,
  SUBTYPE: `Every beat needs a label of at most ${BEAT_LIMITS.subtype} characters`,
  SUMMARY: `Every beat needs a summary of at most ${BEAT_LIMITS.summary} characters`,
  COMPLETED: 'completed must be a boolean',
  HOOK_FIRST: 'A Beat Chart begins with a Hook',
  ONE_HOOK: 'A Beat Chart has only one Hook',
  ONE_CLIMAX: 'A Beat Chart has exactly one Climax',
  ONE_RESOLUTION: 'A Beat Chart has exactly one Resolution',
  ENDING: 'A Beat Chart ends with the Climax and then the Resolution',
  ALTERNATE: 'Developments and Cliffhangers take turns: never two of the same in a row',
  HOOK_KIND: `The Hook needs a kind: ${HOOK_KINDS.join(', ')}`,
  CLIMAX_KIND: `The Climax needs a kind: ${CLIMAX_KINDS.join(', ')}`,
  RESOLUTION_KIND: `The Resolution needs a kind: ${RESOLUTION_KINDS.join(', ')}`,
  STORED: 'The stored Beat Chart does not follow the rules: replace it with a new one',
  UNREADABLE: 'The answer was not a JSON array of beats',
  GENERATE: 'The Beat Chart could not be generated',
  IDEA: `What the session is about has at most ${IDEA_MAX} characters`,
  ENDED: 'This session has ended',
  CHANGED: 'The Beat Chart was changed meanwhile, so the new one was not saved',
  EXISTS: 'This session already has a Beat Chart',
  ONLY_IF_NONE: 'only_if_none can only be true',
  GM_STEP: 'The GM moves a Beat Chart one beat forward at a time',
} as const;

const KIND_ERRORS: Partial<Record<BeatType, string>> = { hook: BEAT_CHART_ERRORS.HOOK_KIND, climax: BEAT_CHART_ERRORS.CLIMAX_KIND, resolution: BEAT_CHART_ERRORS.RESOLUTION_KIND };

export function isSessionLength(value: unknown): value is number {
  return typeof value === 'number' && value >= SESSION_HOURS.min && value <= SESSION_HOURS.max && Number.isInteger(value * BEATS_PER_HOUR);
}

export const beatsFor = (hours: number): number => hours * BEATS_PER_HOUR;

const isText = (value: unknown, max: number, stored: boolean): value is string =>
  typeof value === 'string' && (stored ? value.length <= BEAT_LIMITS.stored : value.trim() !== '' && value.length <= max);

type Checked<T> = T | { error: string };

function readBeat(raw: unknown, stored: boolean): Checked<{ beat: BeatEntry }> {
  if (typeof raw === 'string') return { error: BEAT_CHART_ERRORS.BEAT };
  const source = asObject(raw);
  if (!source) return { error: BEAT_CHART_ERRORS.BEAT };
  const type = BEAT_TYPES.find((t) => t === ownValue(source, 'type'));
  if (!type) return { error: BEAT_CHART_ERRORS.TYPE };
  const [subtype, summary, completed, kind] = ['subtype', 'summary', 'completed', 'kind'].map((key) => ownValue(source, key));
  if (!isText(subtype, BEAT_LIMITS.subtype, stored)) return { error: BEAT_CHART_ERRORS.SUBTYPE };
  if (!isText(summary, BEAT_LIMITS.summary, stored)) return { error: BEAT_CHART_ERRORS.SUMMARY };
  if (typeof completed !== 'boolean') return { error: BEAT_CHART_ERRORS.COMPLETED };
  const beat: BeatEntry = { type, subtype, summary, completed };
  // Whether the kind is one of the list is asked once the order is right
  if (BEAT_KINDS[type] && kind !== undefined) beat.kind = kind as string;
  return { beat };
}

function orderError(types: readonly BeatType[]): string | null {
  const count = (type: BeatType) => types.filter((t) => t === type).length;
  if (types[0] !== 'hook') return BEAT_CHART_ERRORS.HOOK_FIRST;
  if (count('hook') !== 1) return BEAT_CHART_ERRORS.ONE_HOOK;
  if (count('climax') !== 1) return BEAT_CHART_ERRORS.ONE_CLIMAX;
  if (count('resolution') !== 1) return BEAT_CHART_ERRORS.ONE_RESOLUTION;
  if (types.at(-2) !== 'climax' || types.at(-1) !== 'resolution') return BEAT_CHART_ERRORS.ENDING;
  if (types.some((type, i) => i > 0 && type === types[i - 1])) return BEAT_CHART_ERRORS.ALTERNATE;
  return null;
}

/**
 * The beats rebuilt from what they may hold, or the first rule they break. `stored`: a chart that was saved before
 * the kinds came (#631, for the Hook #633) may lack them, and may have longer texts (`BEAT_LIMITS.stored`).
 */
export function validateBeatChart(beats: unknown, { stored = false }: { stored?: boolean } = {}): Checked<{ beats: BeatEntry[] }> {
  if (!Array.isArray(beats) || beats.length < MIN_BEATS || beats.length > MAX_BEATS) return { error: BEAT_CHART_ERRORS.COUNT };
  const clean: BeatEntry[] = [];
  for (const raw of beats as unknown[]) {
    const read = readBeat(raw, stored);
    if ('error' in read) return read;
    clean.push(read.beat);
  }
  const error = orderError(clean.map((beat) => beat.type));
  if (error) return { error };
  for (const { type, kind } of clean) {
    const kinds = BEAT_KINDS[type];
    if (!kinds || (stored && kind === undefined)) continue;
    if (!kinds.includes(kind as string)) return { error: KIND_ERRORS[type]! };
  }
  return { beats: clean };
}

export const isIndexOf = (value: unknown, beats: readonly unknown[]): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < beats.length;

export const isChartStart = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= START_MAX && !Number.isNaN(Date.parse(value));

/**
 * #632: the one reader of a chart that was saved, whoever saved it (a snapshot file is somebody's text): rebuilt from what
 * a chart may hold, or null when it cannot be played and has to be replaced. The texts of a chart from before #631
 * are HTML-encoded and are decoded here; it is known by its Climax without a kind (a Hook lacks one until #633).
 */
export function readStoredChart(text: string | null | undefined): BeatChart | null {
  const source = parseJsonObject(text);
  const checked = validateBeatChart(ownValue(source, 'beats'), { stored: true });
  if ('error' in checked) return null;
  const [current_index, session_start_iso] = [ownValue(source, 'current_index'), ownValue(source, 'session_start_iso')];
  if (!isIndexOf(current_index, checked.beats) || !isChartStart(session_start_iso)) return null;
  const encoded = checked.beats.some((beat) => beat.type === 'climax' && beat.kind === undefined);
  const beats = encoded ? checked.beats.map((beat) => ({ ...beat, subtype: plainText(beat.subtype), summary: plainText(beat.summary) })) : checked.beats;
  return { beats, current_index, session_start_iso };
}

/**
 * The GM moves on: one beat forward, and the one it leaves is done. `to` is the index it goes to, so an answer that comes
 * twice or late moves nothing, and no beat is skipped. Null when it is anything but the next beat.
 */
export function gmStep(chart: BeatChart, to: unknown): BeatChart | null {
  const from = chart.current_index;
  if (to !== from + 1 || !isIndexOf(to, chart.beats)) return null;
  return { ...chart, current_index: to, beats: chart.beats.map((beat, i) => (i === from ? { ...beat, completed: true } : beat)) };
}
