import { useEffect, useState } from 'react';
import { create } from 'zustand';
import type { MarketWay, NightMarket } from '@shared/rules/nightMarket';
import { apiClient } from '@/lib/api';
import { useNpcStore } from '@/state/npcStore';

const useChanges = create<{ n: number }>(() => ({ n: 0 }));

/** Call after anything that can open or close a Night Market, or hand the character an invitation. */
export function nightMarketChanged(): void {
  useChanges.setState((s) => ({ n: s.n + 1 }));
}

/** The open market, the ways into another one (#121), and the message whose market the character has been to. */
export interface MarketDoor { market: NightMarket | null; ways: MarketWay[]; been: string | null }

/** Null until it is read; a failed read leaves the last answer. */
export function useMarketDoor(campaignId: string | undefined): MarketDoor | null {
  const changes = useChanges((s) => s.n);
  const npcs = useNpcStore((s) => s.npcs); // a new contact can be a way in
  const [found, setFound] = useState<{ campaignId: string; door: MarketDoor } | null>(null);
  useEffect(() => {
    if (campaignId === undefined) return undefined;
    let gone = false;
    apiClient.get<Partial<MarketDoor> | undefined>(`/api/game/night-market/${campaignId}`)
      .then((a): MarketDoor => ({ market: a?.market ?? null, ways: a?.ways ?? [], been: a?.been ?? null }))
      .then((door) => { if (!gone) setFound({ campaignId, door }); }, () => undefined);
    return () => { gone = true; };
  }, [campaignId, changes, npcs]);
  return found !== null && found.campaignId === campaignId ? found.door : null;
}
