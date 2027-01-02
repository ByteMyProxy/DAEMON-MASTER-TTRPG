import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import type { InventoryWeaponStatus } from '@shared/types/combat';

type MagazineLineProps = {
  characterId: string;
  weaponId: string;
  /** #557: the GM plays the character. */
  disabled?: boolean;
  /** #594: an NPC in the vehicle does it, with their Action. */
  combatantId?: string;
  /** #594: what is in the way of a Reload now, as a sentence. */
  why?: string;
} & Required<Pick<InventoryWeaponStatus, 'rounds'>> & Pick<InventoryWeaponStatus, 'loaded' | 'loads' | 'reload' | 'battery'>;

/** #785: what each weapon was last loaded with: an empty one does not say it any more. */
const lastLoaded = new Map<string, string>();
export const rememberLoaded = (weaponId: string, loaded: string | undefined): void => { if (loaded !== undefined) lastLoaded.set(weaponId, loaded); };

/** What a Reload puts in: what was in it is loaded again (`wanted`); another kind only when the player says so. */
export function loadChoice({ inventory_id, loaded, loads = [] }: Pick<InventoryWeaponStatus, 'inventory_id' | 'loaded' | 'loads'>, picked: string) {
  const wanted = loaded ?? lastLoaded.get(inventory_id);
  return { wanted, choice: loads.find((l) => l.name === picked) ?? loads.find((l) => l.name === wanted) ?? (wanted === undefined && loads.length === 1 ? loads[0] : undefined) };
}

/** #602: the button of a Reload that takes several Actions: which of them comes next; another ammunition begins again. */
export const reloadLabel = (reload: InventoryWeaponStatus['reload'], choice: string | undefined): string =>
  (reload ? `Reload (Action ${reload.done > 0 && reload.with === choice ? reload.done + 1 : 1} of ${reload.of})` : 'Reload');

/** #522: the magazine of an owned weapon and its Reload Action (Core PDF p.170-171), in the Attack form and on the Gear tab. The server decides. */
export function MagazineLine({ characterId, weaponId, rounds, loaded, loads = [], reload, battery, disabled = false, combatantId, why = '' }: MagazineLineProps) {
  const reloadWeapon = useInventoryStore((s) => s.reloadWeapon);
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { rememberLoaded(weaponId, loaded); }, [weaponId, loaded]);
  const { wanted, choice } = loadChoice({ inventory_id: weaponId, loaded, loads }, picked);
  const nothingToDo = !choice || (rounds.count >= (rounds.size ?? 0) && choice.name === loaded);

  const change = async (itemId: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await reloadWeapon(characterId, weaponId, itemId, ...(combatantId === undefined ? [] : [combatantId]));
      setPicked('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reload failed');
    }
    // Also after a refusal: the ammunition may have been sold or shot elsewhere
    const { status, statusFor, fetchStatus, fetchEncounter } = useCombatStore.getState();
    const dive = useNetrunningStore.getState();
    if (statusFor && status?.inventory_character_id === characterId) {
      await Promise.all([fetchStatus(statusFor), fetchEncounter(statusFor), dive.state?.active ? dive.fetchState(statusFor) : undefined]).catch(() => undefined);
    }
    setBusy(false);
  };

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className={rounds.count === 0 ? 'text-warning' : 'text-muted-foreground'} role="status">
        {battery ? 'Battery pack' : 'Magazine'}: {rounds.count}{rounds.size === null ? '' : ` of ${rounds.size}`}{battery ? ' shots' : loaded ? `, ${loaded}` : ''}
      </span>
      {loads.length > 0 ? (
        <>
          <select aria-label={battery ? 'Spare battery pack' : 'Ammunition to reload with'} className="bg-transparent border border-border py-1 pl-2 pr-8 text-xs" value={choice?.name ?? ''} disabled={busy} onChange={(e) => setPicked(e.target.value)}>
            {!choice && <option value="" disabled>Choose the ammunition</option>}
            {loads.map((l) => <option key={l.name} value={l.name}>{l.name} ({l.rounds})</option>)}
          </select>
          {!choice && wanted !== undefined && <span className="text-warning">No more {wanted}.</span>}
          <Button variant="outline" size="sm" title="An Action in combat" disabled={busy || disabled || why !== '' || nothingToDo} onClick={() => { void change(choice!.item_id); }}>{battery ? 'Change the pack' : reloadLabel(reload, choice?.name)}</Button>
        </>
      ) : battery ? rounds.count < (rounds.size ?? 0) && <span className="text-muted-foreground">You own no fuller spare pack. It recharges with time.</span> : rounds.size !== null && <span className="text-muted-foreground">You own no {rounds.count > 0 ? 'more ' : ''}ammunition for it.</span>}
      {rounds.count > 0 && !battery && <Button variant="ghost" size="sm" title="An Action in combat" disabled={busy || disabled || why !== ''} onClick={() => { void change(null); }}>Unload</Button>}
      {reload && reload.done > 0 && <span className="text-warning">Reload begun with {reload.with}: firing the weapon loses it.</span>}
      {why !== '' && <span className="text-warning">{why}</span>}
      {error && <span role="alert" className="text-danger">{error}</span>}
    </div>
  );
}
