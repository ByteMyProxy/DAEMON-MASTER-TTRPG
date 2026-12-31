import { create } from 'zustand';
import { ApiError, apiClient } from '@/lib/api';
import { toSave, type DraftBeat } from '@/lib/beatDraft';
import { BEAT_CHART_ERRORS } from '@shared/rules/beatChart';
import type { BeatChart } from '@shared/types/session';
import { isOtherCampaign, onCampaignChange } from './activeCampaign';
import { restoredSince } from './restoreRevisionStore';

/** #632: the Beat Chart of one session, for the Session Planner and for the GM who moves it. */
interface BeatChartState {
  /** Whose chart this is; null before the first `load`. */
  sessionId: string | null;
  chart: BeatChart | null;
  loading: boolean;
  /** The read failed: whether there is a chart is not known, so nothing may take its place. */
  unread: boolean;
  /** A change of the player's is being saved. */
  working: boolean;
  /** The sessions the model is writing a chart for right now. */
  generating: ReadonlySet<string>;
  /** The sessions that are getting their first chart because a job was taken (#24). It holds up nothing the player does. */
  planning: ReadonlySet<string>;
  error: string | null;
  load: (sessionId: string) => Promise<void>;
  /** All of these: true once the server has it. */
  generate: (hours: number, idea: string) => Promise<boolean>;
  save: (draft: readonly DraftBeat[]) => Promise<boolean>;
  move: (by: 1 | -1) => Promise<boolean>;
  /** Marks the last beat as done, or opens it again. */
  finish: (completed: boolean) => Promise<boolean>;
  /** A chart for a session that has none, about the job just taken. Shown when that session's chart is the one on screen. */
  planFor: (sessionId: string, missionId: string) => Promise<void>;
  /** The GM's step to beat `to`, in the session its message belongs to; what is refused shows nothing. */
  gmAdvance: (campaignId: string, sessionId: string, to: number) => Promise<void>;
}

const EMPTY = { sessionId: null, chart: null, loading: false, unread: false, working: false, error: null };
const UNREADABLE = 'The Beat Chart could not be read';
const KNOWN = new Set<string>(Object.values(BEAT_CHART_ERRORS));
const refused = (err: unknown): boolean => err instanceof ApiError && err.status >= 400 && err.status < 500;
const textOf = (err: unknown, other: string): string => (err instanceof ApiError && KNOWN.has(err.message) ? err.message : other);
/** The same beats, however far the session is. */
const sameBeats = (a: BeatChart | null, b: BeatChart): boolean => {
  const what = (chart: BeatChart) => JSON.stringify(chart.beats.map(({ type, kind, subtype, summary }) => [type, kind, subtype, summary]));
  return a !== null && what(a) === what(b);
};
const pathOf = (sessionId: string): string => `/api/sessions/${encodeURIComponent(sessionId)}/beat-chart`;

/** Changes of a chart go to the server one after the other, so each one starts from what the last one left. */
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(change: () => Promise<T>): Promise<T> {
  const done = queue.then(change);
  queue = done.catch(() => undefined);
  return done;
}

/** Counts the reads and the answers of changes: a read that was overtaken by either is dropped. */
let newest = 0;

export const useBeatChartStore = create<BeatChartState>((set, get) => {
  const show = (sessionId: string, chart: BeatChart, restored: () => boolean): void => {
    if (restored() || get().sessionId !== sessionId) return;
    newest++;
    set({ chart, loading: false, unread: false, error: null });
  };

  /** Reads the chart that is shown again; the error on screen stays. */
  const readAgain = async (sessionId: string): Promise<void> => {
    if (get().sessionId !== sessionId) return;
    const mine = ++newest;
    try {
      const chart = await apiClient.get<BeatChart | null>(pathOf(sessionId));
      if (mine === newest && get().sessionId === sessionId) set({ chart, loading: false, unread: false, ...(get().unread ? { error: null } : {}) });
    } catch {
      if (mine !== newest || get().sessionId !== sessionId) return;
      set(get().loading ? { loading: false, unread: true, error: UNREADABLE } : { loading: false }); // it took the place of the first read
    }
  };

  /** One change by the player. `body` is asked when its turn has come; null: there is nothing to do any more. */
  const change = async (method: 'put' | 'patch', body: () => object | null, failed: string): Promise<boolean> => {
    const { sessionId } = get();
    if (!sessionId || get().unread || get().working || get().generating.has(sessionId)) return false;
    const restored = restoredSince();
    const gone = () => restored() || get().sessionId !== sessionId;
    set({ working: true, error: null });
    try {
      return await inTurn(async () => {
        const sent = gone() ? null : body();
        if (!sent) return false;
        try {
          show(sessionId, await apiClient[method]<BeatChart>(pathOf(sessionId), sent), restored);
          return true;
        } catch (err) {
          if (gone()) return false;
          set({ error: refused(err) ? textOf(err, failed) : 'It is not certain that this was saved' });
          if (refused(err)) return false;
          await readAgain(sessionId); // the server may have it all the same
          if (gone() || method !== 'put' || !sameBeats(get().chart, sent as BeatChart)) return false;
          set({ error: null });
          return true;
        }
      });
    } finally {
      if (get().sessionId === sessionId) set({ working: false });
    }
  };

  return {
    ...EMPTY,
    generating: new Set(),
    planning: new Set(),

    load: async (sessionId) => {
      const mine = ++newest;
      set({ ...EMPTY, sessionId, loading: true });
      try {
        const chart = await apiClient.get<BeatChart | null>(pathOf(sessionId));
        if (mine === newest) set({ chart, loading: false });
      } catch (err) {
        const error = textOf(err, UNREADABLE);
        if (mine === newest) set({ loading: false, unread: error !== BEAT_CHART_ERRORS.STORED, error });
      }
    },

    generate: async (hours, idea) => {
      const { sessionId } = get();
      if (!sessionId || get().unread || get().working || get().generating.has(sessionId) || get().planning.has(sessionId)) return false;
      const restored = restoredSince();
      set({ generating: new Set([...get().generating, sessionId]), error: null });
      try {
        await queue; // a step of the GM's that is under way would refuse the new chart
        const chart = await apiClient.post<BeatChart>(`${pathOf(sessionId)}/generate`, { hours, ...(idea.trim() ? { idea: idea.trim() } : {}) });
        if (restored()) await readAgain(sessionId);
        else show(sessionId, chart, restored);
        return true;
      } catch (err) {
        if (get().sessionId === sessionId && !restored()) {
          await readAgain(sessionId); // the session may have ended, or have another chart by now
          if (get().sessionId === sessionId) set({ error: textOf(err, BEAT_CHART_ERRORS.GENERATE) });
        }
        return false;
      } finally {
        set({ generating: new Set([...get().generating].filter((id) => id !== sessionId)) });
      }
    },

    planFor: async (sessionId, missionId) => {
      if (get().generating.has(sessionId) || get().planning.has(sessionId)) return;
      const restored = restoredSince();
      set({ planning: new Set([...get().planning, sessionId]) });
      const before = newest;
      try {
        const chart = await apiClient.post<BeatChart>(`${pathOf(sessionId)}/generate`, { only_if_none: true, mission_id: missionId });
        // Something else was read or saved meanwhile: what is stored now counts
        if (restored() || before !== newest) await readAgain(sessionId);
        else show(sessionId, chart, restored);
      } catch (err) {
        if (restored() || get().sessionId !== sessionId || get().chart !== null) return;
        await readAgain(sessionId); // a chart nobody has seen here yet may be the reason
        if (get().sessionId === sessionId && !get().unread && get().chart === null) set({ error: textOf(err, BEAT_CHART_ERRORS.GENERATE) });
      } finally {
        set({ planning: new Set([...get().planning].filter((id) => id !== sessionId)) });
      }
    },

    save: (draft) => change('put', () => toSave(draft, get().chart), 'Not saved'),

    move: (by) => {
      const { chart } = get();
      const from = chart?.current_index ?? 0;
      // Where to is decided now, not when its turn comes: the GM may be moving to the same beat
      const body = by === 1 ? { current_index: from + 1, beat_index: from, completed: true } : { current_index: from - 1, beat_index: from - 1, completed: false };
      return change('patch', () => (chart?.beats[from + by] ? body : null), 'The beat was not changed');
    },

    finish: (completed) => change('patch', () => {
      const { chart } = get();
      return chart ? { beat_index: chart.beats.length - 1, completed } : null;
    }, 'The beat was not changed'),

    gmAdvance: async (campaignId, sessionId, to) => {
      const restored = restoredSince();
      await inTurn(async () => {
        // A chart that is about to be replaced is not moved: that would refuse the new one
        if (isOtherCampaign(campaignId) || restored() || get().generating.has(sessionId)) return;
        try {
          show(sessionId, await apiClient.patch<BeatChart>(pathOf(sessionId), { source: 'gm', current_index: to }), restored);
        } catch (err) {
          if (!refused(err) && !restored()) await readAgain(sessionId);
        }
      });
    },
  };
});

onCampaignChange(() => {
  newest++;
  useBeatChartStore.setState(EMPTY);
});
