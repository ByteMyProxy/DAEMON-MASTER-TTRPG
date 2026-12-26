import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { apiClient } from '@/lib/api';
import { useNetrunningStore } from '@/state/netrunningStore';
import type { InventoryWeaponStatus } from '@shared/types/combat';

interface LoadGunProps {
  campaignId: string;
  characterId: string;
  gun: InventoryWeaponStatus;
  /** #557: the GM plays the character. */
  disabled?: boolean;
  onLoaded: () => Promise<void>;
}

/** #553: an empty built-in gun in the Attack form: which owned round goes in. Loading it is an Action. */
export function LoadGun({ campaignId, characterId, gun, disabled = false, onLoaded }: LoadGunProps) {
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loads = gun.loads ?? [];
  const item = loads.find((l) => l.item_id === picked)?.item_id ?? loads[0]?.item_id;
  const load = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiClient.post(`/api/inventory/${encodeURIComponent(characterId)}/cyberware/${encodeURIComponent(gun.inventory_id)}/hold`, { item_id: item });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Loading failed');
    }
    // Also after a refusal: the ammunition may have been sold or fired elsewhere
    const dive = useNetrunningStore.getState();
    await Promise.all([onLoaded(), dive.state?.active ? dive.fetchState(campaignId) : undefined]).catch(() => undefined);
    setBusy(false);
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-warning" role="status">{loads.length > 0 ? 'Empty: loading it takes an Action.' : 'Empty, and you own no loose ammunition for it.'}</span>
      {loads.length > 0 && (
        <>
          <select aria-label="Round to load" className="bg-transparent border border-border py-1 pl-2 pr-8 text-xs" value={item} disabled={busy} onChange={(e) => setPicked(e.target.value)}>
            {loads.map((l) => <option key={l.item_id} value={l.item_id}>{l.name}</option>)}
          </select>
          <Button variant="outline" size="sm" disabled={busy || disabled} onClick={() => { void load(); }}>Load (Action)</Button>
        </>
      )}
      {error && <span role="alert" className="text-danger">{error}</span>}
    </div>
  );
}
