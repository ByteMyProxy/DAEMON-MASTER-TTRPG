import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { empTargets } from '@/lib/emp';
import { useInventoryRows, useInventoryVersion } from '@/lib/useInventoryRows';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { getProgramByName } from '@shared/data/GameDataLoader';
import { readShorted } from '@shared/data/cyberwareCondition';
import { parseJsonObject } from '@shared/utils/rawObject';
import type { InventoryItem } from '@/state/inventoryStore';

/** Puts one piece out of order, or back, and reads again what the fight shows of it. */
function useShortOut(characterId: string | null, campaignId: string | null) {
  const setShorted = useInventoryStore((s) => s.setShorted);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async (id: string, on: boolean) => {
    if (!characterId) return;
    setBusy(true);
    setError(null);
    try {
      await setShorted(characterId, id, on);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The change failed');
    }
    if (campaignId) await useCombatStore.getState().refreshFight(campaignId).catch(() => undefined);
    setBusy(false);
  };
  return { change, busy, error };
}

/** #601 (Core PDF p.346): a failed check against an EMP: the GM says which pieces of the character go out, and they are picked here. */
export function EmpPicks({ campaignId, characterId, text, over }: { campaignId: string; characterId: string | null; text: string; over: () => void }) {
  const { rows } = useInventoryRows(characterId, useInventoryVersion());
  const { change, busy, error } = useShortOut(characterId, campaignId);
  const [picked, setPicked] = useState('');
  const pieces = empTargets(rows, getProgramByName);
  const piece = pieces.find((p) => p.id === picked);
  return (
    <div className="space-y-1">
      <p className="text-warning">{text}. The GM chooses.</p>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Piece the EMP puts out of order" className="bg-transparent border border-border py-1 pl-2 pr-8 text-sm" value={piece?.id ?? ''} disabled={busy} onChange={(e) => setPicked(e.target.value)}>
          <option value="" disabled>Choose a piece</option>
          {pieces.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
        <Button size="sm" variant="outline" disabled={busy || !piece} onClick={() => { setPicked(''); void change(piece!.id, true); }}>Out of order</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={over}>No more pieces</Button>
      </div>
      {error && <p className="text-danger" role="alert">{error}</p>}
    </div>
  );
}

/** #601: carried electronics on the Gear tab, for the character of the active campaign. */
export function EmpLine({ item }: { item: InventoryItem }) {
  const campaignId = useCombatStore((s) => (s.status?.inventory_character_id === item.character_id ? s.statusFor : null));
  const { change, busy, error } = useShortOut(item.character_id, campaignId);
  const out = readShorted(parseJsonObject(item.item_data)) !== null;
  // an implant is switched on the Cyberware tab
  if (!campaignId || item.item_category === 'cyberware' || (!out && empTargets([item], getProgramByName).length === 0)) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 mt-0.5 mx-1 px-3 py-1.5 text-xs">
      {out && <span className="text-warning" role="status">An EMP put it out of order for a minute.</span>}
      <Button variant="outline" size="sm" disabled={busy} title={out ? undefined : 'When the GM says that an EMP took it out'} onClick={() => { void change(item.id, !out); }}>{out ? 'Works again' : 'Shorted out by an EMP'}</Button>
      {error && <span role="alert" className="text-danger">{error}</span>}
    </div>
  );
}
