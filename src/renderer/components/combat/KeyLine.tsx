import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore } from '@/state/inventoryStore';

/** #602 (Core PDF p.349): whether the biometric key of a weapon is set to the character, in the attack window and on the Gear tab. The server decides. */
export function KeyLine({ characterId, weaponId, isSet, disabled = false }: { characterId: string; weaponId: string; isSet: boolean; /** #557: the GM plays the character. */ disabled?: boolean }) {
  const setWeaponKey = useInventoryStore((s) => s.setWeaponKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async () => {
    setBusy(true);
    setError(null);
    try {
      await setWeaponKey(characterId, weaponId, !isSet);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The change failed');
    }
    const { status, statusFor, refreshFight } = useCombatStore.getState();
    if (statusFor && status?.inventory_character_id === characterId) await refreshFight(statusFor).catch(() => undefined);
    setBusy(false);
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className={isSet ? 'text-muted-foreground' : 'text-warning'} role="status">
        {isSet ? 'Its biometric key is set to this character.' : 'Its biometric key is not set to this character: it hits like a plain weapon.'}
      </span>
      <Button variant="outline" size="sm" disabled={busy || disabled} onClick={() => { void change(); }}>{isSet ? 'Clear the key' : 'Set the key'}</Button>
      {error && <span role="alert" className="text-danger">{error}</span>}
    </div>
  );
}
