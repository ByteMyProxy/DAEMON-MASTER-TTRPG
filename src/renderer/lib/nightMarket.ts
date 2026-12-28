import { useEffect, useState } from 'react';
import { create } from 'zustand';
import type { NightMarket } from '@shared/rules/nightMarket';
import { apiClient } from '@/lib/api';

const useChanges = create<{ n: number }>(() => ({ n: 0 }));

/** Call after anything that can open or close a Night Market. */
export function nightMarketChanged(): void {
  useChanges.setState((s) => ({ n: s.n + 1 }));
}

/** #620: the Night Market of this campaign; null while none is open or nobody knows. */
export function useNightMarket(campaignId: string | undefined): NightMarket | null {
  const changes = useChanges((s) => s.n);
  const [found, setFound] = useState<{ campaignId: string; market: NightMarket | null } | null>(null);
  useEffect(() => {
    if (campaignId === undefined) return undefined;
    let gone = false;
    apiClient.get<{ market: NightMarket | null }>(`/api/game/night-market/${campaignId}`)
      .then(({ market }) => market ?? null, () => null)
      .then((market) => { if (!gone) setFound({ campaignId, market }); });
    return () => { gone = true; };
  }, [campaignId, changes]);
  return found !== null && found.campaignId === campaignId ? found.market : null;
}
