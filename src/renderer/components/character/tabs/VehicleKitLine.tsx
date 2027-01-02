import { useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { useCatalogStore } from '@/state/catalogStore';
import { useInventoryStore, type InventoryItem } from '@/state/inventoryStore';
import { getEconomy } from '@shared/data/GameDataLoader';
import { isSpareFor, readUpgradeEffect } from '@shared/data/vehicleEffects';
import { nosHours, stripUsed } from '@shared/data/vehicleKit';
import { upgradeOf, upgradesOn } from '@shared/data/vehicleUpgrades';
import { isDropped } from '@shared/combat/aimedShot';
import { parseJsonObject } from '@shared/utils/rawObject';
import { useChange } from './vehicleChange';

/** #595 (Core PDF p.165-166): the tanks of NOS and the spike strips of a vehicle, and the spare strips that go into it. The server decides. */
export function VehicleKitLine({ vehicle, disabled = false }: { vehicle: InventoryItem; disabled?: boolean }) {
  const rows = useInventoryStore((s) => s.items);
  const snapshot = useCatalogStore((s) => s.snapshotVersion);
  const economy = useMemo(() => getEconomy(), [snapshot]); // eslint-disable-line react-hooks/exhaustive-deps
  const { busy, error, send } = useChange(vehicle.character_id);
  const fitted = upgradesOn(vehicle.id, rows).flatMap((row) => {
    const upgrade = upgradeOf(row, economy);
    return upgrade ? [{ name: upgrade.name, effect: readUpgradeEffect(upgrade), data: parseJsonObject(row.item_data) }] : [];
  });
  const tanks = fitted.filter((f) => f.effect.nos).map((f) => nosHours(f.data));
  const strips = fitted.filter((f) => f.effect.strip);
  if (tanks.length + strips.length === 0) return null;
  const empty = strips.filter((f) => stripUsed(f.data));
  const spares = rows.filter((r) => strips.some((f) => isSpareFor(r, f.name)) && !isDropped(parseJsonObject(r.item_data))).reduce((n, r) => n + r.quantity, 0);
  const waiting = tanks.filter((h) => h > 0);
  return (
    <div className="space-y-1">
      {tanks.length > 0 && <p className="text-muted-foreground">{`NOS: ${tanks.length - waiting.length} of ${tanks.length} ${tanks.length === 1 ? 'tank' : 'tanks'} full${waiting.length > 0 ? `; the next one in ${Math.min(...waiting)} h` : ''}.`}</p>}
      {strips.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">{`Spike strips: ${strips.length - empty.length} of ${strips.length} in place, ${spares} spare.`}</span>
          {empty.length > 0 && <Button variant="outline" size="sm" disabled={busy || disabled || spares === 0} title={spares === 0 ? 'The Market has spare strips' : undefined} onClick={() => void send(`vehicles/${encodeURIComponent(vehicle.id)}/strips`, {})}>Reload strips</Button>}
        </div>
      )}
      {error && <p className="text-danger" role="alert">{error}</p>}
    </div>
  );
}
