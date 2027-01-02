import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiClient } from '@/lib/api';
import { useCombatStore } from '@/state/combatStore';
import { refreshInventoryOf } from '@/state/inventoryStore';
import { WINDOWS_MAX, windowsText } from '@shared/data/vehicleWindows';
import { VEHICLE_STATE_ERRORS, hitText, sdpText, windowHitText, type VehicleHit, type WindowHit } from '@shared/data/vehicleState';
import type { CombatStatus } from '@shared/types/combat';

const sentence = (text: string) => `${text[0].toUpperCase()}${text.slice(1)}.`;

/** #588: what is left of the character's vehicles, and the SDP one loses on the table's word. Nothing without a vehicle. */
export function VehiclePanel({ campaignId, status }: { campaignId: string; status: CombatStatus | null }) {
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [where, setWhere] = useState<Record<string, number>>({}); // #593: a window instead of the vehicle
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
      const body = { campaign_id: campaignId, inventory_id: id, amount };
      const window = where[id];
      const text = window ? sentence(windowHitText(await apiClient.post<WindowHit>('/api/game/vehicle-damage', { ...body, window }))) : hitText(await apiClient.post<VehicleHit>('/api/game/vehicle-damage', body));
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
          <span className={`flex-1 ${v.destroyed ? 'text-danger' : ''}`}>{v.name}: {sdpText(v)}{v.destroyed && ': cannot move, no cover'}
            {v.glass && `. Bulletproof glass, HP ${v.glass.max} per window${windowsText(v.glass) ? ` (${windowsText(v.glass)})` : ''}`}{v.cloak?.on && '. Cloaked'}
          </span>
          {v.glass && (
            <select className="bg-transparent border border-border py-1 pl-2 pr-8 text-xs" aria-label={`What of ${v.name} is hit`} value={where[v.inventory_id] ?? 0} onChange={(e) => setWhere((w) => ({ ...w, [v.inventory_id]: Number(e.target.value) }))}>
              <option value={0}>the vehicle</option>
              {Array.from({ length: Math.min(WINDOWS_MAX, v.seats ?? WINDOWS_MAX) }, (_, i) => <option key={i} value={i + 1}>window {i + 1}</option>)}
            </select>
          )}
          <Input
            className="w-24" inputMode="numeric" maxLength={4} placeholder={where[v.inventory_id] ? 'HP lost' : 'SDP lost'} aria-label={`SDP ${v.name} loses`}
            value={typed[v.inventory_id] ?? ''} onChange={(e) => setTyped((t) => ({ ...t, [v.inventory_id]: e.target.value }))}
          />
          <Button size="sm" variant="outline" disabled={busy || (v.destroyed && !where[v.inventory_id]) || !typed[v.inventory_id]} aria-label={`Damage ${v.name}`} onClick={() => void damage(v.inventory_id)}>Damage</Button>
        </div>
      ))}
      {notice && <p className="text-sm" role="status">{notice}</p>}
      {error && <p className="text-danger text-sm" role="alert">{error}</p>}
    </div>
  );
}
