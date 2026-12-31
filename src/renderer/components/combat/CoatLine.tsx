import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore } from '@/state/inventoryStore';

interface CoatLineProps {
  characterId: string;
  weaponId: string;
  coat: string | null;
  vials: readonly { id: string; name: string; quantity: number }[];
  /** #557: the GM plays the character. */
  disabled?: boolean;
}

/** #600 (Core PDF p.356): the poison on a Light Melee Weapon, and a vial to put on it, on the Gear tab. The server decides. */
export function CoatLine({ characterId, weaponId, coat, vials, disabled = false }: CoatLineProps) {
  const coatWeapon = useInventoryStore((s) => s.coatWeapon);
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const vial = vials.find((v) => v.id === picked) ?? (vials.length === 1 ? vials[0] : undefined);

  const change = async (vialId: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await coatWeapon(characterId, weaponId, vialId);
      setPicked('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The change failed');
    }
    const { status, statusFor, refreshFight } = useCombatStore.getState();
    if (statusFor && status?.inventory_character_id === characterId) await refreshFight(statusFor).catch(() => undefined);
    setBusy(false);
  };

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {coat !== null ? (
        <>
          <span className="text-warning" role="status">{coat} is on it: a hit deals the poison instead of weapon damage, for 30 minutes.</span>
          <Button variant="outline" size="sm" disabled={busy || disabled} onClick={() => { void change(null); }}>30 minutes are over</Button>
        </>
      ) : (
        <>
          <select aria-label="Vial to coat it with" className="bg-transparent border border-border py-1 pl-2 pr-8 text-xs" value={vial?.id ?? ''} disabled={busy} onChange={(e) => setPicked(e.target.value)}>
            {!vial && <option value="" disabled>Choose the vial</option>}
            {vials.map((v) => <option key={v.id} value={v.id}>{v.name} ({v.quantity})</option>)}
          </select>
          <Button variant="outline" size="sm" title="An Action in combat" disabled={busy || disabled || !vial} onClick={() => { void change(vial!.id); }}>Coat (uses it up)</Button>
        </>
      )}
      {error && <span role="alert" className="text-danger">{error}</span>}
    </div>
  );
}
