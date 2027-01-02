// #593 (Core Rulebook PDF p.165): getting past a Security Upgrade, and seeing through its cloak. The server rolls and decides.
import { useMemo, useState } from 'react';
import { LuckSpinner } from '@/components/dice/LuckSpinner';
import { ModifierPicker } from '@/components/dice/ModifierPicker';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { apiClient } from '@/lib/api';
import { luckChanged, luckToSpend, useLuckPoints, useLuckPool, withLuck } from '@/lib/luckPool';
import { EMPTY_PICKER, buildRequestTerms } from '@/lib/modifierForm';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { refreshInventoryOf } from '@/state/inventoryStore';
import { LOCK_SKILL, SPOT_SKILL, lockText, spotText, type LockResult, type SpotResult } from '@shared/combat/vehicleSecurity';
import { getEconomy } from '@shared/data/GameDataLoader';
import { readUpgradeEffect } from '@shared/data/vehicleEffects';
import { isUpgradeRow } from '@shared/data/vehicleUpgrades';
import type { CombatStatus } from '@shared/types/combat';

const SELECT = 'bg-transparent border border-border py-1 pl-2 pr-8 text-sm';
/** A vehicle of somebody else with the same upgrade. */
const OTHER = '';

/** Nothing while no catalog row says what a Security Upgrade does. */
export function VehicleSecurity({ campaignId, status }: { campaignId: string; status: CombatStatus | null }) {
  const encounter = useCombatStore((s) => s.encounter);
  const snapshot = useCatalogStore((s) => s.snapshotVersion);
  const known = useMemo(() => getEconomy().filter(isUpgradeRow).map(readUpgradeEffect).find((e) => e.lock && e.cloak), [snapshot]); // eslint-disable-line react-hooks/exhaustive-deps
  const [item, setItem] = useState(OTHER);
  const [who, setWho] = useState('');
  const [near, setNear] = useState(true);
  const [picker, setPicker] = useState(EMPTY_PICKER);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const pool = useLuckPool(campaignId);
  const [points, setPoints] = useLuckPoints(campaignId);
  if (!known) return null;

  const own = (status?.vehicles ?? []).filter((v) => v.lock_dv !== undefined);
  const vehicle = own.find((v) => v.inventory_id === item);
  const people = (encounter?.combatants ?? []).filter((c) => c.defense_spot === null && !c.defeated);
  const person = people.find((c) => c.id === who) ?? people.find((c) => c.kind === 'player') ?? people[0];
  const isPlayer = !person || person.kind === 'player';
  const gm = isPlayer && status?.gm_controlled === true;
  const [lockDv, cloakDv] = [vehicle ? vehicle.lock_dv : known.lock?.dv, vehicle ? vehicle.cloak?.dv : known.cloak];

  const send = async (what: 'lock' | 'spot' | 'key') => {
    const roll = what !== 'key';
    const built = roll ? buildRequestTerms(picker.selected, picker.manual) : { ok: true as const, terms: [] };
    if (!built.ok) return setError(built.error);
    const spend = roll && isPlayer ? luckToSpend(points, pool) : 0;
    setError('');
    setNotice('');
    setBusy(true);
    const { setLastResult, refreshFight } = useCombatStore.getState();
    const body = withLuck({
      campaign_id: campaignId, ...(vehicle ? { inventory_id: vehicle.inventory_id } : {}), ...(person ? { combatant_id: person.id } : {}), ...(built.terms.length > 0 ? { modifiers: built.terms } : {}),
      ...(what === 'spot' ? {} : { near, ...(what === 'key' ? { wrong_key: true } : {}) }),
    }, spend);
    try {
      const text = what === 'spot' ? spotText(await apiClient.post<SpotResult>('/api/game/vehicle-spot', body)) : lockText(await apiClient.post<LockResult>('/api/game/vehicle-lock', body));
      setLastResult(null, text, campaignId, encounter?.id);
      setNotice(text);
      setPicker(EMPTY_PICKER);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    } finally {
      if (spend > 0) {
        setPoints(0);
        luckChanged(campaignId);
      }
      await refreshFight(campaignId);
      await refreshInventoryOf(status?.inventory_character_id);
      setBusy(false);
    }
  };

  return (
    <fieldset className="space-y-2 rounded border border-border p-2 text-sm">
      <legend className="px-1 text-xs text-muted-foreground">A vehicle with a Security Upgrade</legend>
      <div className="flex flex-wrap items-center gap-2">
        <select className={SELECT} aria-label="Vehicle with a Security Upgrade" value={vehicle ? item : OTHER} disabled={busy} onChange={(e) => setItem(e.target.value)}>
          <option value={OTHER}>Somebody else's vehicle</option>
          {own.map((v) => <option key={v.inventory_id} value={v.inventory_id}>{v.name} (yours)</option>)}
        </select>
        {people.length > 0 && (
          <select className={SELECT} aria-label="Who tries it" value={person?.id} disabled={busy} onChange={(e) => setWho(e.target.value)}>
            {people.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
        <label className="flex items-center gap-2">
          <Checkbox checked={near} disabled={busy} onCheckedChange={(v) => setNear(v === true)} />
          within 2 m/yds of it
        </label>
      </div>
      {isPlayer && <LuckSpinner pool={pool} points={points} onChange={setPoints} disabled={busy} />}
      <ModifierPicker state={picker} onChange={setPicker} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy || gm} onClick={() => void send('lock')}>Open it without the key{encounter ? ' (Action)' : ''}</Button>
        <Button size="sm" variant="outline" disabled={busy || gm} onClick={() => void send('key')}>Use a wrong key{encounter ? ' (Action)' : ''}</Button>
        {cloakDv !== undefined && <Button size="sm" variant="outline" disabled={busy || (vehicle !== undefined && !vehicle.cloak?.on)} onClick={() => void send('spot')}>Look for it while cloaked</Button>}
      </div>
      <p className="text-xs text-muted-foreground">{`${LOCK_SKILL} against DV ${lockDv}; a failure or a wrong key hits whoever is that near like a ${known.lock?.weapon}.${cloakDv === undefined ? '' : ` ${SPOT_SKILL} against DV ${cloakDv} sees through the cloak, which works only while it stands still.`}`}</p>
      {notice && <p role="status">{notice}</p>}
      {error && <p className="text-danger" role="alert">{error}</p>}
    </fieldset>
  );
}
