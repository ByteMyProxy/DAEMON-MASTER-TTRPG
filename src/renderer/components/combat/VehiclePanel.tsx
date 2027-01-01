import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiClient } from '@/lib/api';
import { useCombatStore } from '@/state/combatStore';
import { refreshInventoryOf } from '@/state/inventoryStore';
import { VEHICLE_STATE_ERRORS, hitText, sdpText, type VehicleHit } from '@shared/data/vehicleState';
import type { CombatStatus } from '@shared/types/combat';

/** #588: what is left of the character's vehicles, and the SDP one loses on the table's word. Nothing without a vehicle. */
export function VehiclePanel({ campaignId, status }: { campaignId: string; status: CombatStatus | null }) {
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const vehicles = status?.vehicles ?? [];
  if (vehicles.length === 0) return null;

  const damage = async (id: string) => {
    const amount = Number(typed[id]);
    setNotice('');
    setError('');
    if (!Number.isInteger(amount) || amount < 1 || amount > 1000) return setError(VEHICLE_STATE_ERRORS.AMOUNT);
    setBusy(true);
    const { setLastResult, refreshFight, logFor } = useCombatStore.getState();
    try {
      const text = hitText(await apiClient.post<VehicleHit>('/api/game/vehicle-damage', { campaign_id: campaignId, inventory_id: id, amount }));
      setLastResult(null, text, campaignId, logFor ?? undefined);
      setNotice(text);
      setTyped((t) => ({ ...t, [id]: '' }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    } finally {
      await refreshFight(campaignId);
      await refreshInventoryOf(status?.inventory_character_id);
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      {vehicles.map((v) => (
        <div key={v.inventory_id} className="flex flex-wrap items-center gap-2 text-sm">
          <span className={`flex-1 ${v.destroyed ? 'text-danger' : ''}`}>{v.name}: {sdpText(v)}{v.destroyed && ': cannot move, no cover'}</span>
          <Input
            className="w-24" inputMode="numeric" maxLength={4} placeholder="SDP lost" aria-label={`SDP ${v.name} loses`}
            value={typed[v.inventory_id] ?? ''} onChange={(e) => setTyped((t) => ({ ...t, [v.inventory_id]: e.target.value }))}
          />
          <Button size="sm" variant="outline" disabled={busy || v.destroyed || !typed[v.inventory_id]} aria-label={`Damage ${v.name}`} onClick={() => void damage(v.inventory_id)}>Damage</Button>
        </div>
      ))}
      {notice && <p className="text-sm" role="status">{notice}</p>}
      {error && <p className="text-danger text-sm" role="alert">{error}</p>}
    </div>
  );
}
