import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { characterChanged } from '@/lib/campaignCharacter';
import { useCatalogStore } from '@/state/catalogStore';
import { useInventoryStore, type InventoryItem } from '@/state/inventoryStore';
import { weaponRowFacts } from '@shared/combat/derivedStats';
import { isDropped } from '@shared/combat/aimedShot';
import { getEconomy, getWeapons } from '@shared/data/GameDataLoader';
import { heldIn } from '@shared/data/cyberweapon';
import { isUnpricedKey } from '@shared/data/unpricedKey';
import { motoRank, upgradeOf, upgradesOn } from '@shared/data/vehicleUpgrades';
import { facingOf, mountOf, onboardWeapon, readVehicleWeapon, weaponOn } from '@shared/data/vehicleWeapons';
import { parseJsonObject } from '@shared/utils/rawObject';
import type { CyberpunkCharacter } from '@shared/types/character';
import { findCatalogByName } from '../create/compliance';
import { SELECT, useChange } from './vehicleChange';

interface VehicleGunsProps { campaignId?: string; vehicle: InventoryItem; character: CyberpunkCharacter; disabled?: boolean }

/** #594 (Core PDF p.164-165): the weapons on a vehicle, what is on its mounts, and what a Nomad's Family gives with the first one. The server decides. */
export function VehicleGuns({ campaignId, vehicle, character, disabled = false }: VehicleGunsProps) {
  const rows = useInventoryStore((s) => s.items);
  const snapshot = useCatalogStore((s) => s.snapshotVersion);
  const { economy, weapons } = useMemo(() => ({ economy: getEconomy(), weapons: getWeapons() }), [snapshot]); // eslint-disable-line react-hooks/exhaustive-deps
  const { busy, error, send } = useChange(vehicle.character_id);
  const [picked, setPicked] = useState<Readonly<Record<string, string>>>({});
  const [given, setGiven] = useState(false);
  const guns = upgradesOn(vehicle.id, rows).flatMap((row) => {
    const upgrade = upgradeOf(row, economy);
    const spec = upgrade && readVehicleWeapon(upgrade);
    return spec ? [{ row, spec }] : [];
  });
  if (guns.length === 0) return null;
  const off = busy || disabled;
  const path = `vehicles/${encodeURIComponent(vehicle.id)}`;
  const loose = rows.filter((r) => {
    if (r.item_category !== 'weapons' || mountOf(r, rows) || isDropped(parseJsonObject(r.item_data)) || rows.some((h) => h.id === heldIn(r.item_data))) return false;
    const live = isUnpricedKey(r.item_key) ? undefined : findCatalogByName(weapons, r.item_name);
    const facts = weaponRowFacts(parseJsonObject(r.item_data), (live as unknown as Record<string, unknown> | undefined) ?? null);
    return facts.kind === 'ranged' && facts.hands === 2;
  });
  const gifts = given || character.family_gift === true || motoRank(character) === null ? [] : [...new Set(guns.flatMap(({ spec }) => (spec.kind === 'mount' ? spec.gifts : [])))].filter((g) => findCatalogByName(weapons, g));
  const take = async (weapon: string) => {
    if (!await send(`${path}/gift`, { weapon })) return;
    setGiven(true);
    if (campaignId) await characterChanged(campaignId).catch(() => undefined);
  };

  return (
    <div className="space-y-1">
      {guns.map(({ row, spec }) => {
        if (spec.kind === 'onboard') {
          const { weapon } = onboardWeapon(spec, weapons);
          return <p key={row.id} className={weapon ? 'text-muted-foreground' : 'text-warning'}>{`${row.item_name}: ${weapon ? `${weapon.name}, points to the ${facingOf(row.item_data, spec)}. Whoever drives fires it; it is loaded from its own row in this list, never while the vehicle moves.` : `the catalog does not know its weapon (${spec.weapon}).`}`}</p>;
        }
        const on = weaponOn(row.id, rows);
        const choice = loose.find((w) => w.id === picked[row.id]);
        return (
          <div key={row.id} className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground">{`${row.item_name}: ${on ? `${on.item_name}, for a passenger` : loose.length > 0 ? 'empty' : 'empty; it takes any two-handed ranged weapon'}`}</span>
            {on ? <Button variant="outline" size="sm" title="An Action in combat" disabled={off} onClick={() => void send(`${path}/mount`, { mount_id: row.id, weapon_id: null })}>Take it off</Button>
              : loose.length > 0 && (
                <>
                  <select aria-label={`Weapon for the ${row.item_name}`} className={SELECT} value={choice?.id ?? ''} disabled={off} onChange={(e) => setPicked({ ...picked, [row.id]: e.target.value })}>
                    <option value="">Choose a weapon</option>
                    {loose.map((w) => <option key={w.id} value={w.id}>{w.item_name}</option>)}
                  </select>
                  <Button variant="outline" size="sm" title="An Action in combat" disabled={off || !choice} onClick={() => void send(`${path}/mount`, { mount_id: row.id, weapon_id: choice!.id })}>Mount it</Button>
                </>
              )}
          </div>
        );
      })}
      {gifts.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">With the first mount your Family gives you one of these, once:</span>
          {gifts.map((g) => <Button key={g} variant="outline" size="sm" disabled={off} onClick={() => void take(g)}>{g}</Button>)}
        </div>
      )}
      {error && <span role="alert" className="text-danger">{error}</span>}
    </div>
  );
}
