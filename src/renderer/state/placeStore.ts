import { create } from 'zustand';
import { ApiError, apiClient } from '@/lib/api';
import { PLACE_ERRORS, PLACE_REFUSALS, type PlaceChange, type PlacesView } from '@shared/rules/places';
import { isOtherCampaign, onCampaignChange } from './activeCampaign';
import { restoredSince } from './restoreRevisionStore';

/** #636: the places of the active campaign, their Threat Rating and where the character is. */
interface PlaceStore {
  /** Whose places these are. */
  campaignId: string | null;
  /** Null before the first read; a later read that fails keeps the old one. */
  view: PlacesView | null;
  /** The newest read failed. */
  unread: boolean;
  /** One change at a time. */
  saving: boolean;
  /** Why the last change of the player did not work. */
  error: string | null;
  load: (campaignId: string) => Promise<void>;
  /** Both: true once the server has it. */
  change: (change: PlaceChange) => Promise<boolean>;
  remove: (name: string) => Promise<boolean>;
}

const EMPTY = { campaignId: null, view: null, unread: false, saving: false, error: null };
/** A refusal has a text of the server's; without an answer nobody knows. */
const textOf = (err: unknown): string => {
  if (!(err instanceof ApiError)) return 'It is not certain that this worked';
  return PLACE_REFUSALS.has(err.message) ? err.message : PLACE_ERRORS.FAILED;
};

/** Counts the reads, so that an answer another one has overtaken is dropped. */
let newest = 0;
/** Counts the changes, so that one from before a campaign switch does not end a later one. */
let writes = 0;

export const usePlaceStore = create<PlaceStore>((set, get) => {
  /** One change by the player, then the places again. */
  const send = async (path: string, body: object): Promise<boolean> => {
    const { campaignId, saving } = get();
    if (!campaignId || saving) return false;
    const restored = restoredSince();
    const mine = ++writes;
    set({ saving: true, error: null });
    let error: string | null = null;
    try {
      await apiClient.post(path, { campaign_id: campaignId, ...body });
    } catch (err) {
      error = textOf(err);
    }
    if (mine !== writes) return false;
    await get().load(campaignId);
    if (mine !== writes) return false;
    set({ saving: false, error: restored() ? null : error });
    return error === null;
  };

  return {
    ...EMPTY,

    load: async (campaignId) => {
      if (isOtherCampaign(campaignId)) return;
      const mine = ++newest;
      set({ ...(get().campaignId === campaignId ? {} : EMPTY), campaignId });
      try {
        const view = await apiClient.get<PlacesView>(`/api/game/places/${encodeURIComponent(campaignId)}`);
        if (mine === newest) set({ view, unread: false });
      } catch {
        if (mine === newest) set({ unread: true });
      }
    },

    change: (change) => send('/api/game/place', change),
    remove: (name) => send('/api/game/place/remove', { name }),
  };
});

onCampaignChange((campaignId) => {
  newest++;
  writes++;
  usePlaceStore.setState(EMPTY);
  if (campaignId) void usePlaceStore.getState().load(campaignId);
});
