import { useState } from 'react';
import { apiClient } from '@/lib/api';
import { useCombatStore } from '@/state/combatStore';
import { refreshInventoryOf } from '@/state/inventoryStore';

export const SELECT = 'bg-transparent border border-border py-1 pl-2 pr-8 text-xs';

/** Sends one change to a vehicle, then reads the inventory and an open fight window again. `send` answers whether it worked. */
export function useChange(characterId: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (path: string, body: object): Promise<boolean> => {
    setBusy(true);
    setError(null);
    let done = true;
    try {
      await apiClient.post(`/api/inventory/${encodeURIComponent(characterId)}/${path}`, body);
    } catch (err) {
      done = false;
      setError(err instanceof Error ? err.message : 'The change failed');
    }
    await refreshInventoryOf(characterId).catch(() => undefined);
    const { status, statusFor, refreshFight } = useCombatStore.getState();
    if (statusFor && status?.inventory_character_id === characterId) await refreshFight(statusFor).catch(() => undefined);
    setBusy(false);
    return done;
  };
  return { busy, error, send };
}
