import { sideSuffix } from '@shared/data/cyberwareMounts';
import { useMemo, useState } from 'react';
import { coatedWith, fitsHolder, heldIn, holdsCategory, type CyberwareHolds } from '@shared/data/cyberweapon';
import { getAmmunition, getArmor, getGear, getWeapons } from '@shared/data/GameDataLoader';
import { readLooseArm } from '@shared/data/quickChange';
import { parseJsonObject } from '@shared/utils/rawObject';
import { boughtQuality, qualityName } from '@shared/data/weaponQuality';
import { isUnpricedKey } from '@shared/data/unpricedKey';
import { isFitted, type CyberwareState } from '@shared/data/cyberwareInstall';
import type { InventoryItem } from '@/state/inventoryStore';
import { useCatalogStore } from '@/state/catalogStore';
import { findCatalogByName } from './create/compliance';

type HolderChange = { hold: string } | { release: string } | { coat: boolean };

interface CyberweaponHolderProps {
  state: CyberwareState;
  items: readonly InventoryItem[];
  disabled: boolean;
  onChange: (change: HolderChange, done: string) => void;
}

const ROWS: Record<string, () => readonly { name: string }[]> = { weapons: getWeapons, gear: getGear, ammunition: getAmmunition, armor: getArmor };

/** Two weapons of one kind differ by their quality (#607). */
const nameOf = (i: InventoryItem): string => qualityName(i.item_name, boughtQuality(parseJsonObject(i.item_data)));

/** What an implant says when it is empty, when nothing owned fits, and on its two buttons. */
function holderTexts(holds: CyberwareHolds): { empty: string; none: string; putIn: string; takeOut: string } {
  const plain = { putIn: 'Put in', takeOut: 'Take out' };
  switch (holds.what) {
    case 'vial': return { ...plain, empty: 'no vial', none: `Buy ${holds.names.join(' or ')} to put one in.` };
    case 'round': return { empty: 'empty', none: `You own no loose ammunition that a ${holds.weapon} fires.`, putIn: 'Load (Action)', takeOut: 'Unload (Action)' };
    case 'shield': return { ...plain, empty: 'no shield', none: `You own no loose ${holds.name}.` };
    case 'ranged': return { putIn: 'Build in', takeOut: 'Take out', empty: 'no weapon', none: 'You own no loose one-handed ranged weapon.' };
    case 'melee': return { ...plain, empty: 'no weapon', none: 'You own no loose weapon that fits: a one-handed melee weapon, not a Very Heavy one.' };
  }
}

const LINK = 'underline disabled:opacity-40 disabled:no-underline';

/** What an implant holds (#552, #553): the weapon or shield of a popup option, the round of a built-in gun, the vial and the poison on the fangs. The server decides. */
export function CyberweaponHolder({ state, items, disabled, onChange }: CyberweaponHolderProps) {
  const snapshotVersion = useCatalogStore((s) => s.snapshotVersion);
  const [picked, setPicked] = useState('');
  const holds = state.rules.holds!;
  const vial = holds.what === 'vial';
  const round = holds.what === 'round';
  const text = holderTexts(holds);
  const held = items.find((i) => heldIn(i.item_data) === state.id);
  const own = items.find((i) => i.id === state.id)?.item_data;
  const coat = coatedWith(own);
  // A gun stays in its option while that is in the body or in an arm that is off
  const builtIn = holds.what === 'ranged' && (isFitted(state) || readLooseArm(own) !== null);
  const fitting = useMemo(() => {
    const implants = new Set(items.filter((i) => i.item_category === 'cyberware').map((i) => i.id));
    const category = holdsCategory(holds);
    const rows = ROWS[category]();
    const weapons = getWeapons();
    return items.filter((i) => {
      const loose = i.item_category === category && !isUnpricedKey(i.item_key) && !implants.has(heldIn(i.item_data) ?? '');
      const entry = loose ? findCatalogByName(rows, i.item_name) : undefined;
      return entry !== undefined && fitsHolder(holds, category, entry as unknown as Record<string, unknown>, parseJsonObject(i.item_data), weapons);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the snapshot is read through the loader
  }, [items, holds, snapshotVersion]);
  const chosen = fitting.find((i) => i.id === picked);

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span>
          {state.name}{sideSuffix(state.side)}: {held ? nameOf(held) : text.empty}
          {state.working ? '' : ' (not working)'}
        </span>
        {held && vial && (
          <button type="button" className={LINK} disabled={disabled || !state.working} onClick={() => onChange({ coat: true }, `${nameOf(held)} applied to ${state.name}.`)}>
            Apply (uses it up)
          </button>
        )}
        {held && builtIn && <span>(built in)</span>}
        {held && !builtIn && (
          <button type="button" className={LINK} disabled={disabled} onClick={() => onChange({ release: held.id }, `${nameOf(held)} is out of ${state.name}.`)}>
            {text.takeOut}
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
      {held && holds.what === 'shield' && !state.installed && <div>A shield goes with the option when you sell it.</div>}
      {(!held || round) && !state.destroyed && (fitting.length === 0 ? (
        !held && <div>{text.none}</div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={`Put into ${state.name}`} className="bg-transparent border border-border py-1 pl-2 pr-8 text-xs" value={chosen ? picked : ''} disabled={disabled}
            onChange={(e) => setPicked(e.target.value)}
          >
            <option value="">Choose</option>
            {fitting.map((i) => <option key={i.id} value={i.id}>{nameOf(i)}</option>)}
          </select>
          <button type="button" className={LINK} disabled={disabled || !chosen} onClick={() => chosen && onChange({ hold: chosen.id }, `${nameOf(chosen)} is in ${state.name}.`)}>
            {text.putIn}
          </button>
        </div>
      ))}
    </div>
  );
}
