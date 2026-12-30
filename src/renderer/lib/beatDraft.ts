/**
 * #632: the Beat Chart while the player edits it. Pure. The Hook, the Climax and the Resolution keep their place; what lies
 * between them can be added, removed, moved and changed. Whether the order is right is the server's word (`validateBeatChart`).
 */
import { BEAT_KINDS, MAX_BEATS } from '@shared/rules/beatChart';
import type { BeatChart, BeatEntry, BeatType } from '@shared/types/session';

export interface DraftBeat {
  /** Unique within the draft. */
  key: number;
  /** The beat of the chart it was before; null for a new one. */
  from: number | null;
  type: BeatType;
  /** '' = not chosen yet. */
  kind: string;
  subtype: string;
  summary: string;
}

const isMiddle = (type: BeatType): boolean => type === 'development' || type === 'cliffhanger';
const blank = (key: number, type: BeatType): DraftBeat => ({ key, from: null, type, kind: '', subtype: '', summary: '' });

/** The chart as a draft, or the three beats every chart has. */
export function draftOf(chart: BeatChart | null): DraftBeat[] {
  if (!chart) return (['hook', 'climax', 'resolution'] as const).map((type, i) => blank(i, type));
  return chart.beats.map(({ type, kind = '', subtype, summary }, i) => ({ key: i, from: i, type, kind, subtype, summary }));
}

/** One more beat ahead of the Climax, of the type whose turn it is. */
export function addBeat(draft: readonly DraftBeat[]): DraftBeat[] {
  const at = draft.findIndex((beat) => beat.type === 'climax');
  if (at < 1 || draft.length >= MAX_BEATS) return [...draft];
  const type = draft[at - 1].type === 'development' ? 'cliffhanger' : 'development';
  return [...draft.slice(0, at), blank(Math.max(...draft.map((beat) => beat.key)) + 1, type), ...draft.slice(at)];
}

export const removeBeat = (draft: readonly DraftBeat[], key: number): DraftBeat[] =>
  draft.filter((beat) => beat.key !== key || !isMiddle(beat.type));

export function canMove(draft: readonly DraftBeat[], key: number, by: 1 | -1): boolean {
  const at = draft.findIndex((beat) => beat.key === key);
  return at >= 0 && isMiddle(draft[at].type) && draft[at + by] !== undefined && isMiddle(draft[at + by].type);
}

export function moveBeat(draft: readonly DraftBeat[], key: number, by: 1 | -1): DraftBeat[] {
  const next = [...draft];
  if (!canMove(draft, key, by)) return next;
  const at = draft.findIndex((beat) => beat.key === key);
  [next[at], next[at + by]] = [next[at + by], next[at]];
  return next;
}

export const setBeat = (draft: readonly DraftBeat[], key: number, change: Partial<Pick<DraftBeat, 'type' | 'kind' | 'subtype' | 'summary'>>): DraftBeat[] =>
  draft.map((beat) => (beat.key === key ? { ...beat, ...change } : beat));

/**
 * What is saved. How far the session is comes from `chart`, the newest one there is, so a beat the GM moved while the
 * player was typing stays moved. When the current beat was removed, the next one that is left takes its place.
 */
export function toSave(draft: readonly DraftBeat[], chart: BeatChart | null): BeatChart {
  const now = chart?.current_index ?? 0;
  const beats = draft.map(({ from, type, kind, subtype, summary }): BeatEntry => ({
    type,
    ...(BEAT_KINDS[type] && kind ? { kind } : {}),
    subtype,
    summary,
    completed: from !== null && chart?.beats[from]?.completed === true,
  }));
  const same = draft.findIndex((beat) => beat.from === now);
  const later = draft.findIndex((beat) => beat.from !== null && beat.from > now);
  return {
    beats,
    current_index: Math.max(0, chart ? (same >= 0 ? same : later) : 0),
    session_start_iso: chart?.session_start_iso ?? new Date().toISOString(),
  };
}
