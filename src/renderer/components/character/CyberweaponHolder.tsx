import { useMemo, useState } from 'react';
import { coatedWith, fitsHolder, heldIn } from '@shared/data/cyberweapon';
import { getGear, getWeapons } from '@shared/data/GameDataLoader';
import { isUnpricedKey } from '@shared/data/unpricedKey';
import type { CyberwareState } from '@shared/data/cyberwareInstall';
import type { InventoryItem } from '@/state/inventoryStore';
import { useCatalogStore } from '@/state/catalogStore';
import { findCatalogByName } from './create/compliance';

export type HolderChange = { hold: string } | { release: string } | { coat: boolean };

interface CyberweaponHolderProps {
  state: CyberwareState;
  items: readonly InventoryItem[];
  disabled: boolean;
  onChange: (change: HolderChange, done: string) => void;
}

const LINK = 'underline disabled:opacity-40 disabled:no-underline';

/** What an implant holds (#552): the weapon of a popup option, the vial and the poison on the fangs. The server decides. */
export function CyberweaponHolder({ state, items, disabled, onChange }: CyberweaponHolderProps) {
  const snapshotVersion = useCatalogStore((s) => s.snapshotVersion);
  const [picked, setPicked] = useState('');
  const holds = state.rules.holds!;
  const vial = holds.what === 'vial';
  const held = items.find((i) => heldIn(i.item_data) === state.id);
  const coat = coatedWith(items.find((i) => i.id === state.id)?.item_data);
  const fitting = useMemo(() => {
    const implants = new Set(items.filter((i) => i.item_category === 'cyberware').map((i) => i.id));
    const category = vial ? 'gear' : 'weapons';
    const rows: readonly { name: string }[] = vial ? getGear() : getWeapons();
    return items.filter((i) => {
      const loose = i.item_category === category && !isUnpricedKey(i.item_key) && !implants.has(heldIn(i.item_data) ?? '');
      const entry = loose ? findCatalogByName(rows, i.item_name) : undefined;
      return entry !== undefined && fitsHolder(holds, category, entry as unknown as Record<string, unknown>);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the snapshot is read through the loader
  }, [items, holds, vial, snapshotVersion]);
  const chosen = fitting.find((i) => i.id === picked);

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span>
          {state.name}{state.side ? ` (${state.side})` : ''}: {held ? held.item_name : vial ? 'no vial' : 'no weapon'}
          {state.working ? '' : ' (not working)'}
        </span>
        {held && vial && (
          <button type="button" className={LINK} disabled={disabled || !state.working} onClick={() => onChange({ coat: true }, `${held.item_name} applied to ${state.name}.`)}>
            Apply (uses it up)
          </button>
        )}
        {held && (
          <button type="button" className={LINK} disabled={disabled} onClick={() => onChange({ release: held.id }, `${held.item_name} is out of ${state.name}.`)}>
            Take out
          </button>
        )}
      </div>
      {coat !== null && (
        <div className="flex flex-wrap items-center gap-2 text-warning">
          <span>{coat} is on it: a hit deals the poison instead of weapon damage, for 30 minutes.</span>
          <button type="button" className={LINK} disabled={disabled} onClick={() => onChange({ coat: false }, `${coat} has worn off.`)}>
            30 minutes are over
          </button>
        </div>
      )}
      {!held && !state.destroyed && (fitting.length === 0 ? (
        <div>{vial ? `Buy ${holds.names.join(' or ')} to put one in.` : 'You own no loose weapon that fits: a one-handed melee weapon, not a Very Heavy one.'}</div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={`Put into ${state.name}`} className="bg-transparent border border-border px-1 py-0.5" value={chosen ? picked : ''} disabled={disabled}
            onChange={(e) => setPicked(e.target.value)}
          >
            <option value="">Choose</option>
            {fitting.map((i) => <option key={i.id} value={i.id}>{i.item_name}</option>)}
          </select>
          <button type="button" className={LINK} disabled={disabled || !chosen} onClick={() => chosen && onChange({ hold: chosen.id }, `${chosen.item_name} is in ${state.name}.`)}>
            Put in
          </button>
        </div>
      ))}
    </div>
  );
}
