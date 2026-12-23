/**
 * Interface Checks from the netrunning window (#652). The server rolls them (`POST /api/game/roll`, `role_ability`), so
 * the character's wound term applies; the client only names the check, the rank and an attack program's ATK. The
 * server adds the Rezzed Boosters of a named Interface Ability (#564).
 */
import { create } from 'zustand';
import { ApiError, apiClient } from '@/lib/api';
import { programModifiers } from '@/lib/diceClient';
import { playerRollFromServer, roleRollBody } from '@/lib/diceTrayRoll';
import type { ServerRollResponse } from '@/lib/diceTrayRoll';
import { useCampaignStore } from '@/state/campaignStore';
import { useDiceStore } from '@/state/diceStore';
import type { InterfaceAbility } from '@shared/netrunning/programEffects';
import type { PlayerRollBlock } from '@shared/types/chat';

const ROLL_TIMEOUT_MS = 15_000;

export interface InterfaceRollRequest {
  label: string;
  rank: number;
  /** An attack program's ATK. */
  program?: { name: string | undefined; bonus: number };
  ability?: InterfaceAbility;
}

/** One Interface Check on the server; rejects on a refusal or after 15 s. */
export async function requestInterfaceRoll(
  campaignId: string | null,
  { label, rank, program, ability }: InterfaceRollRequest,
): Promise<PlayerRollBlock> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ROLL_TIMEOUT_MS);
  try {
    const terms = program ? programModifiers(program.name, program.bonus) : [];
    const resp = await apiClient.post<ServerRollResponse>(
      '/api/game/roll', roleRollBody({ campaignId, rank, terms, ability }), controller.signal,
    );
    return playerRollFromServer(resp, label, rank).block;
  } finally {
    clearTimeout(timer);
  }
}

export type InterfaceRollPanel = 'abilities' | 'ice';

interface InterfaceRollState {
  /** One roll at a time across both panels. */
  busy: boolean;
  error: string | null;
  /** The panel whose roll failed: only that one shows `error`. */
  errorFor: InterfaceRollPanel | null;
  roll: (panel: InterfaceRollPanel, request: InterfaceRollRequest) => Promise<void>;
}

export const useInterfaceRollStore = create<InterfaceRollState>((set, get) => ({
  busy: false,
  error: null,
  errorFor: null,

  roll: async (panel, request) => {
    if (get().busy) return;
    set({ busy: true, error: null, errorFor: null });
    const activeId = () => useCampaignStore.getState().activeCampaign?.id ?? null;
    const campaignId = activeId();
    try {
      const block = await requestInterfaceRoll(campaignId, request);
      // Kept when the window was closed meanwhile: the roll happened. Another campaign never gets it.
      if (activeId() === campaignId) useDiceStore.getState().setPendingRoll(block);
    } catch (err) {
      if (activeId() === campaignId) {
        set({ error: err instanceof ApiError ? err.message : 'Roll failed', errorFor: panel });
      }
    } finally {
      set({ busy: false });
    }
  },
}));

// A refusal belongs to the campaign it happened in
useCampaignStore.subscribe((s, prev) => {
  if (s.activeCampaign?.id !== prev.activeCampaign?.id) useInterfaceRollStore.setState({ error: null, errorFor: null });
});
