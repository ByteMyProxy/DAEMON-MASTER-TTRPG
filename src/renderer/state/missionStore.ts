import { create } from 'zustand';
import { ApiError, apiClient } from '@/lib/api';
import { characterChanged, readCampaignCharacter } from '@/lib/campaignCharacter';
import type { DangerTier } from '@shared/types/gamedata';
import type { MissionObjective, MissionType } from '@shared/types/mission';
import type { MissionBoard, MissionStep, MissionView } from '@shared/rules/missions';
import { isOtherCampaign, onCampaignChange } from './activeCampaign';
import { useBeatChartStore } from './beatChartStore';
import { refreshInventoryOf } from './inventoryStore';
import { useReputationStore } from './reputationStore';
import { restoredSince } from './restoreRevisionStore';
import { useSessionStore } from './sessionStore';

export type Outcome = 'success' | 'partial' | 'failure';
export interface MissionNote { text: string; failed: boolean }

/** #24: the Mission Board of the active campaign, as the player may see it. */
interface MissionStore {
  /** Whose board this is. */
  campaignId: string | null;
  /** Null before the first read; a later read that fails keeps the old one. */
  board: MissionBoard | null;
  loading: boolean;
  /** The newest read failed. */
  unread: boolean;
  /** What is being written: one thing at a time. */
  writing: 'gig' | 'change' | null;
  /** How the last thing the player did went. */
  note: MissionNote | null;
  load: (campaignId: string) => Promise<void>;
  /** All of these: true once the server has it. */
  generate: (gig: { type: MissionType; danger: DangerTier; idea: string }) => Promise<boolean>;
  accept: (missionId: string) => Promise<boolean>;
  decline: (missionId: string) => Promise<boolean>;
  setObjective: (missionId: string, n: number, status: MissionObjective['status']) => Promise<boolean>;
  /** Ends the job, which pays the character; `pay` only when the outcome or the job sets none (#622). */
  complete: (missionId: string, outcome: Outcome, pay?: number) => Promise<boolean>;
  /** What the GM's message says about jobs, one after the other; what is refused shows nothing. */
  tellStory: (campaignId: string, steps: readonly { job: string; step: MissionStep }[]) => Promise<void>;
  clearNote: () => void;
}

const EMPTY = { campaignId: null, board: null, loading: false, unread: false, writing: null, note: null };
const eb = (n: number): string => `${n.toLocaleString()} eb`;
const tenth = (n: number): string => String(Math.round(n * 10) / 10);
/** A refusal has a text of the server's; without an answer nobody knows. */
const textOf = (err: unknown, failed: string): string => {
  if (!(err instanceof ApiError)) return 'It is not certain that this worked';
  return err.status < 500 || err.status === 503 ? err.message : failed;
};

/** Counts the reads, so that an answer another one has overtaken is dropped. */
let newest = 0;
/** Counts what is being written, so that one from before a campaign switch does not end a later one. */
let writes = 0;

export const useMissionStore = create<MissionStore>((set, get) => {
  const pathOf = (route: string, missionId?: string): string => `/api/missions/${route}/${encodeURIComponent(get().campaignId ?? '')}${missionId ? `/${encodeURIComponent(missionId)}` : ''}`;

  /** One change by the player, then the board again. `done` says how it went. */
  const change = async <T>(writing: 'gig' | 'change', send: () => Promise<T>, failed: string, done: (answer: T) => string | null): Promise<T | null> => {
    const { campaignId } = get();
    if (!campaignId || get().writing) return null;
    const restored = restoredSince();
    const mine = ++writes;
    set({ writing, note: null });
    let answer: T | null = null;
    let note: MissionNote | null;
    try {
      answer = await send();
      const text = done(answer);
      note = text === null ? null : { text, failed: false };
    } catch (err) {
      note = { text: textOf(err, failed), failed: true };
    }
    if (get().campaignId !== campaignId) return null; // the new campaign's board is not held up by this
    await get().load(campaignId);
    if (mine !== writes) return null;
    set({ writing: null, note: restored() ? null : note });
    return answer;
  };

  return {
    ...EMPTY,

    load: async (campaignId) => {
      if (isOtherCampaign(campaignId)) return;
      const mine = ++newest;
      set({ ...(get().campaignId === campaignId ? {} : EMPTY), campaignId, loading: true });
      try {
        const board = await apiClient.get<MissionBoard>(pathOf('board'));
        if (mine === newest) set({ board, loading: false, unread: false });
      } catch {
        if (mine === newest) set({ loading: false, unread: true });
      }
    },

    generate: async ({ type, danger, idea }) => {
      const gig = await change('gig', () => apiClient.post<MissionView>(pathOf('generate'), { type, danger, ...(idea.trim() ? { context: idea.trim() } : {}) }), 'The gig could not be written', ({ name }) => `New on the board: ${name}`);
      return gig !== null;
    },

    accept: async (missionId) => {
      const restored = restoredSince();
      const job = await change('change', () => apiClient.post<MissionView>(pathOf('accept', missionId)), 'The job could not be taken', () => null);
      // The session is about this job now: a chart for it, when there is none (#632)
      const { currentSession: session } = useSessionStore.getState();
      if (job && !restored() && session && !session.ended_at && session.campaign_id === get().campaignId) void useBeatChartStore.getState().planFor(session.id, missionId);
      return job !== null;
    },

    decline: async (missionId) => (await change('change', () => apiClient.post<object>(pathOf('decline', missionId)), 'The gig could not be turned down', () => 'The gig is off the board.')) !== null,

    setObjective: async (missionId, n, status) =>
      (await change('change', () => apiClient.post<MissionView>(pathOf('progress', missionId), { objective: n, status }), 'The objective was not changed', () => null)) !== null,

    complete: async (missionId, outcome, pay) => {
      const { campaignId } = get();
      if (!campaignId || get().writing) return false;
      type Settled = { mission: MissionView; paid: number; heat?: { from: number; to: number } };
      const settled = await change('change', async () => {
        try {
          return await apiClient.post<Settled>(pathOf('complete', missionId), { outcome, ...(pay === undefined ? {} : { pay }) });
        } finally {
          // Also after a failure: the server may have paid all the same
          await characterChanged(campaignId).catch(() => undefined);
          await readCampaignCharacter(campaignId).then((c) => refreshInventoryOf(c.characterId)).catch(() => undefined);
        }
      }, 'Could not finish the job', ({ mission, paid, heat }) => [
        `${mission.name}: ${paid > 0 ? `${eb(paid)} paid.` : 'nothing paid.'}`,
        ...(heat ? [`Corpo heat rose from ${tenth(heat.from)} to ${tenth(heat.to)}.`] : []),
      ].join(' '));
      if (settled?.heat) void useReputationStore.getState().fetch(campaignId);
      return settled !== null;
    },

    tellStory: async (campaignId, steps) => {
      const restored = restoredSince();
      for (const { job, step } of steps) {
        if (isOtherCampaign(campaignId) || restored()) return;
        await apiClient.post(`/api/missions/story/${encodeURIComponent(campaignId)}/${encodeURIComponent(job)}`, step).catch(() => undefined);
      }
      if (!restored()) await get().load(campaignId);
    },

    clearNote: () => set({ note: null }),
  };
});

onCampaignChange((campaignId) => {
  newest++;
  writes++;
  useMissionStore.setState(EMPTY);
  // The chat links the people of the jobs, so they are read without the window too
  if (campaignId) void useMissionStore.getState().load(campaignId);
});
