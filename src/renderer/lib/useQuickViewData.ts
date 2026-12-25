import { useEffect, useRef, useState } from 'react';
import { apiClient } from '@/lib/api';
import { useCharacterChanges } from '@/state/characterStore';
import { useCharacterStore } from '@/state/characterStore';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { usePlayerIpStore } from '@/state/playerIpStore';
import { useReputationStore } from '@/state/reputationStore';
import { useSessionStore } from '@/state/sessionStore';
import type { NetrunState } from '@shared/types/netrun';
import type { CyberpunkCharacter } from '@shared/types/character';
import type { CombatStatus } from '@shared/types/combat';
import type { CorpoHeatState, ReputationState } from '@shared/types/session';

/** Several stores change after one action; one read follows them all. */
export const REFRESH_DELAY_MS = 250;

export interface QuickViewData {
  campaignId: string;
  character: CyberpunkCharacter | null;
  characterId: string | null;
  reputation: ReputationState | null;
  heat: CorpoHeatState | null;
  /** Null when the request failed: the panel shows "—", never an older value. */
  combat: CombatStatus | null;
  balance: number | null;
}

interface CharacterAnswer {
  character: CyberpunkCharacter | null;
  reputation: ReputationState | null;
  corpo_heat: CorpoHeatState | null;
  source_character_id: string | null;
  campaign_character_id: string | null;
}

async function load(campaignId: string): Promise<QuickViewData> {
  const id = encodeURIComponent(campaignId);
  const [answer, combat] = await Promise.all([
    apiClient.get<CharacterAnswer>(`/api/game/character/${id}`),
    apiClient.get<CombatStatus>(`/api/game/combat-status/${id}`).catch(() => null),
  ]);
  const characterId = answer.campaign_character_id ?? answer.source_character_id;
  const balance = characterId
    ? await apiClient.get<{ balance: number }>(`/api/inventory/${encodeURIComponent(characterId)}/balance`)
      .then((b) => b.balance).catch(() => null)
    : null;
  return {
    campaignId, characterId, combat, balance,
    character: answer.character, reputation: answer.reputation, heat: answer.corpo_heat,
  };
}

const destroyed = (s: { state: NetrunState | null }): number => s.state?.programs?.filter((p) => p.status === 'destroyed').length ?? 0;

/**
 * The active campaign's character for the quick view (#55): its own requests, never the shared `characterStore` or
 * `inventoryStore`, which may hold the character of another open sheet. Those stores only say when to read again.
 * `version` changes with every read, for the panel's inventory rows.
 */
export function useQuickViewData(campaignId: string | null): { data: QuickViewData | null; failed: boolean; version: number } {
  const [version, setVersion] = useState(0);
  const [state, setState] = useState<{ campaignId: string; data: QuickViewData | null } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!campaignId) return;
    const refresh = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setVersion((v) => v + 1), REFRESH_DELAY_MS);
    };
    const offs = [
      useCharacterChanges.subscribe(refresh),
      useCombatStore.subscribe((s, p) => { if (s.status !== p.status) refresh(); }),
      useSessionStore.subscribe((s, p) => { if (s.currentSession?.id !== p.currentSession?.id) refresh(); }),
      useInventoryStore.subscribe((s, p) => { if (s.items !== p.items || s.balance !== p.balance || s.changes !== p.changes) refresh(); }),
      useCharacterStore.subscribe((s, p) => { if (s.activeCharacter !== p.activeCharacter) refresh(); }),
      usePlayerIpStore.subscribe((s, p) => { if (s.history !== p.history) refresh(); }),
      useReputationStore.subscribe((s, p) => { if (s.status !== p.status) refresh(); }),
      useNetrunningStore.subscribe((s, p) => { if (destroyed(s) !== destroyed(p)) refresh(); }), // gone from the inventory too (#566)
    ];
    return () => {
      offs.forEach((off) => off());
      if (timer.current) clearTimeout(timer.current);
    };
  }, [campaignId]);

  useEffect(() => {
    if (!campaignId) return;
    let cancelled = false;
    load(campaignId)
      .then((data) => { if (!cancelled) setState({ campaignId, data }); })
      .catch(() => {
        if (cancelled) return;
        console.error('[quick-view] character request failed');
        setState({ campaignId, data: null });
      });
    return () => { cancelled = true; };
  }, [campaignId, version]);

  const own = state !== null && state.campaignId === campaignId ? state : null;
  return { data: own?.data ?? null, failed: own !== null && own.data === null, version };
}
