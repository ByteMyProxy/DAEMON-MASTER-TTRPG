import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel';
import { useCatalogStore } from '@/state/catalogStore';
import { useInventoryStore, type InventoryItem } from '@/state/inventoryStore';
import { getEconomy, getVehicles } from '@shared/data/GameDataLoader';
import {
  UPGRADE_ERRORS, classText, countedNames, familyPicks, familyProblem, isFamily, isUpgradeRow, motoRank, motorpool, onVehicle, upgradeOf, upgradeProblem, upgradesOn, vehicleClass,
} from '@shared/data/vehicleUpgrades';
import { CLOAK_KEY, EJECTOR_KEY, seatsOf, vehicleEffects, type VehicleSwitch } from '@shared/data/vehicleEffects';
import { WINDOWS_KEY, readLost, windowsText } from '@shared/data/vehicleWindows';
import { ownValue, parseJsonObject } from '@shared/utils/rawObject';
import type { CyberpunkCharacter } from '@shared/types/character';
import type { Vehicle } from '@shared/types/gamedata';
import { useGmControlledSheet } from '../GmControl';
import { readVehicleWeapon, type Facing } from '@shared/data/vehicleWeapons';
import { VehicleGuns } from './VehicleGuns';
import { VehicleKitLine } from './VehicleKitLine';
import { SELECT, useChange } from './vehicleChange';

interface VehicleUpgradeLineProps { campaignId?: string; vehicle: InventoryItem; entry: Vehicle | undefined; character: CyberpunkCharacter; disabled?: boolean }

/** #592 (Core PDF p.164-166): what is fitted to a vehicle and what can go onto it, on the Gear tab. The server decides. */
export function VehicleUpgradeLine({ campaignId, vehicle, entry, character, disabled = false }: VehicleUpgradeLineProps) {
  const rows = useInventoryStore((s) => s.items);
  const snapshot = useCatalogStore((s) => s.snapshotVersion);
  const economy = useMemo(() => getEconomy(), [snapshot]); // eslint-disable-line react-hooks/exhaustive-deps
  const { busy, error, send } = useChange(vehicle.character_id);
  const [picked, setPicked] = useState('');
  const [sure, setSure] = useState(false);
  const [facing, setFacing] = useState<Facing | ''>(''); // #594
  const kind = vehicleClass(vehicle.item_name, vehicle.item_data, entry ?? null);
  const family = isFamily(vehicle.item_data);
  const fitted = upgradesOn(vehicle.id, rows).map((r) => upgradeOf(r, economy)?.name ?? r.item_name);
  const target = { name: entry?.name ?? vehicle.item_name, kind };

  // #593: what they do to the vehicle itself
  const effects = vehicleEffects(vehicle.id, rows, economy);
  const seats = seatsOf(vehicle.item_data, entry ?? null, effects);
  const pane = upgradesOn(vehicle.id, rows).map((r) => ownValue(parseJsonObject(r.item_data), WINDOWS_KEY)).find((w) => w !== undefined);
  const damaged = effects.glass === null ? null : windowsText({ max: effects.glass, lost: readLost(pane, effects.glass) });
  const facts = [
    ...(seats === null ? [] : [`${seats} seat${seats === 1 ? '' : 's'}`]), ...(effects.tow_tons === null ? [] : [`tows up to ${effects.tow_tons} tons`]),
    ...(effects.sp > 0 ? [`SP ${effects.sp} on the body, not on the glass`] : []), ...(effects.glass === null ? [] : [`bulletproof glass, HP ${effects.glass} per window${damaged ? ` (${damaged})` : ''}`]),
    ...(effects.lock === null ? [] : [`opens only to its key or a DV${effects.lock.dv} Electronics/Security Tech Check`]),
    ...(effects.plow ? ['its plow spares it and everybody in it when it rams with the front'] : []), ...(effects.steering ? ['whoever drives it by Interface Plugs, with REF 8, dodges for everybody on it'] : []),
  ];
  const data = parseJsonObject(vehicle.item_data);
  const switches: { what: VehicleSwitch; on: boolean; label: string }[] = [
    ...(effects.ejector === null ? [] : [{ what: 'ejector_seats' as const, on: ownValue(data, EJECTOR_KEY) === true, label: 'Ejector seats' }]),
    ...(effects.cloak === null ? [] : [{ what: 'cloak' as const, on: ownValue(data, CLOAK_KEY) === true, label: `Cloaked (DV${effects.cloak} Perception; takes a minute, ends when it moves)` }]),
  ];

  const own = rows.flatMap((row) => {
    const upgrade = onVehicle(row, rows) ? undefined : upgradeOf(row, economy);
    return upgrade ? [{ upgrade, value: row.id, label: `${row.item_name}${row.quantity > 1 ? ` (${row.quantity})` : ''}`, body: { item_id: row.id }, problem: isFamily(row.item_data) && !family ? UPGRADE_ERRORS.NOT_FAMILY : upgradeProblem(upgrade, target, fitted) }] : [];
  });
  const lent = family && motoRank(character) !== null ? economy.filter(isUpgradeRow).map((u) => ({
    upgrade: u,    value: `family:${u.name}`, label: `${u.name} (Moto Rank ${u.rank})`, body: { family: u.name }, problem: familyProblem(character, u.rank, rows) ?? upgradeProblem(u, target, fitted),
  })) : [];
  const choice = [...own, ...lent].find((c) => c.value === picked);
  const gun = choice && readVehicleWeapon(choice.upgrade);
  const facings = gun?.kind === 'onboard' ? gun.facings : [];
  const points = facings.length > 0 ? facings.find((f) => f === facing) ?? facings[0] : undefined;
  const pick = (value: string) => { setPicked(value); setSure(false); setFacing(''); };

  return (
    <div className="mt-0.5 mx-1 px-3 py-1.5 space-y-1 text-xs">
      <p className="text-muted-foreground">{`${classText(kind)}${family ? ', lent by the Nomad Family' : ''}. Upgrades: ${fitted.length === 0 ? 'none' : countedNames(fitted).join(', ')}`}</p>
      {facts.length > 0 && <p className="text-muted-foreground">{`${facts.join('; ')}.`}</p>}
      {switches.map(({ what, on, label }) => (
        <label key={what} className="flex items-center gap-2">
          <input type="checkbox" checked={on} disabled={busy || disabled} onChange={(e) => void send(`vehicles/${encodeURIComponent(vehicle.id)}/switch`, { what, on: e.target.checked })} />
          {label}
        </label>
      ))}
      {own.length + lent.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Upgrade to fit" className={SELECT} value={choice?.value ?? ''} disabled={busy || disabled} onChange={(e) => pick(e.target.value)}>
            <option value="">Choose an upgrade</option>
            {own.length > 0 && <optgroup label="Owned">{own.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</optgroup>}
            {lent.length > 0 && <optgroup label="From the Family">{lent.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</optgroup>}
          </select>
          {choice && choice.problem === null && !sure && <Button variant="outline" size="sm" disabled={busy || disabled} onClick={() => setSure(true)}>Fit</Button>}
          {choice?.problem && <span className="text-warning">{choice.problem}</span>}
        </div>
      )}
      {choice && choice.problem === null && sure && (
        <div className="flex flex-wrap items-center gap-2">
          {facings.length > 1 && (
            <label className="flex items-center gap-1">
              It points to the
              <select aria-label="Where it points" className={SELECT} value={points} disabled={busy || disabled} onChange={(e) => setFacing(e.target.value as Facing)}>
                {facings.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            </label>
          )}
          <span className="text-warning">{`It stays on this vehicle for good${'family' in choice.body ? ' and uses up one Moto pick' : family ? ', and what is on a vehicle of the Family is never sold' : ''}.`}</span>
          <Button variant="outline" size="sm" disabled={busy || disabled} onClick={() => { void send(`vehicles/${encodeURIComponent(vehicle.id)}/upgrade`, { ...choice.body, ...(points ? { facing: points } : {}) }).then(() => pick('')); }}>Fit it</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setSure(false)}>Cancel</Button>
        </div>
      )}
      {error && <span role="alert" className="text-danger">{error}</span>}
      <VehicleKitLine vehicle={vehicle} disabled={disabled} />
      <VehicleGuns campaignId={campaignId} vehicle={vehicle} character={character} disabled={disabled} />
    </div>
  );
}

/** #592 (Core PDF p.162-163): the vehicles a Nomad's Family lends, by Moto rank. Nothing for any other Role. */
export function MotorpoolPanel({ character, characterId }: { character: CyberpunkCharacter; characterId: string }) {
  const loaded = useInventoryStore((s) => s.characterId === characterId);
  const rows = useInventoryStore((s) => s.items);
  const snapshot = useCatalogStore((s) => s.snapshotVersion);
  const pool = useMemo(() => motorpool(getEconomy(), getVehicles()), [snapshot]); // eslint-disable-line react-hooks/exhaustive-deps
  const gmControlled = useGmControlledSheet(); // #557
  const { busy, error, send } = useChange(characterId);
  const [picked, setPicked] = useState<string | null>(null);
  const rank = motoRank(character);
  if (rank === null || !loaded) return null;
  const { used, left } = familyPicks(rank, rows);
  const off = busy || gmControlled || left === 0;
  return (
    <ScanPanel>
      <SectionLabel label="Family Motorpool" sub={`${left} of ${rank} picks left`} />
      <div className="px-3 py-2 space-y-2 text-xs">
        <p className="text-[#5a8a9a]">{`Each Moto rank brings a vehicle or an upgrade for one of them; ${used} had so far. Upgrades are picked on the vehicle, in the list above.`}</p>
        {pool.length === 0 ? <p className="text-[#5a8a9a]">{UPGRADE_ERRORS.NO_TABLE}</p> : (
          <ul className="space-y-1">
            {pool.map(({ printed, from, vehicle }) => (
              <li key={printed} className="flex flex-wrap items-center gap-2">
                <span className={from > rank ? 'text-[#5a8a9a]' : 'text-[#a8c4d4]'}>{vehicle?.name ?? printed}</span>
                {from > rank ? <span className="text-[#5a8a9a]">{`from Moto Rank ${from}`}</span>
                  : vehicle === null ? <span className="text-warning">{UPGRADE_ERRORS.NO_VEHICLE}</span>
                    : picked !== printed ? <Button size="sm" variant="outline" className="h-7 px-2 text-xs rounded-none" aria-label={`Take ${vehicle.name}`} disabled={off} onClick={() => setPicked(printed)}>Take</Button>
                      : (
                        <>
                          <span className="text-warning">It uses up one pick and cannot be given back.</span>
                          <Button size="sm" variant="outline" className="h-7 px-2 text-xs rounded-none" disabled={off} onClick={() => { void send('motorpool', { vehicle: printed }).then(() => setPicked(null)); }}>Take it</Button>
                          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs rounded-none" disabled={busy} onClick={() => setPicked(null)}>Cancel</Button>
                        </>
                      )}
              </li>
            ))}
          </ul>
        )}
        {error && <p role="alert" className="text-danger">{error}</p>}
      </div>
    </ScanPanel>
  );
}
