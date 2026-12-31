import { create } from 'zustand';

/** #638: a module of its own, so that whoever lets hours pass does not have to load the store that listens (`streetEncounterStore`). */
export const useStreetEncounterChanges = create<{ campaignId: string | null; n: number }>(() => ({ campaignId: null, n: 0 }));

/** Call after hours passed in a campaign or its date changed: an hour ends its street encounter, and the table goes by the hour. */
export function streetEncounterChanged(campaignId: string): void {
  useStreetEncounterChanges.setState((s) => ({ campaignId, n: s.n + 1 }));
}
