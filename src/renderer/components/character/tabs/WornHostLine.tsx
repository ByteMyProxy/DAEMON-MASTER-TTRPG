import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore, type InventoryItem } from '@/state/inventoryStore';
import { characterChanged } from '@/lib/campaignCharacter';
import { deckIn, useWornContent } from '@/lib/wornHosts';
import { optionSlotCost } from '@shared/data/cyberwareInstall';
import { usedIn } from '@shared/data/wornHosts';
import type { CyberpunkCharacter } from '@shared/types/character';
import { inactiveLabel } from './cyberwareConditionView';

interface WornHostLineProps {
  item: InventoryItem;
  campaignId?: string;
  stats: CyberpunkCharacter['stats'] | undefined;
  /** #557: the GM plays the character. */
  disabled?: boolean;
}

/** #609 (Core PDF p.348, p.355): the cyberware options in a glove or glasses, and those that could go in, on the Gear tab. The server decides. */
export function WornHostLine({ item, campaignId, stats, disabled = false }: WornHostLineProps) {
  const hostOption = useInventoryStore((s) => s.hostOption);
  const { host, inside, choices } = useWornContent(item, stats);
  const rows = useInventoryStore((s) => s.items);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!host && inside.length === 0) return null;

  const choice = choices.find((c) => c.id === picked) ?? (choices.length === 1 ? choices[0] : undefined);
  const change = async (id: string, on: boolean) => {
    setBusy(true);
    setError(null);
    setLeaving(null);
    try {
      await hostOption(item.character_id, item.id, id, on);
      setPicked('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The change failed');
    }
    if (campaignId !== undefined) await characterChanged(campaignId).catch(() => undefined); // Skill bonuses
    const { status, statusFor, refreshFight } = useCombatStore.getState();
    if (statusFor && status?.inventory_character_id === item.character_id) await refreshFight(statusFor).catch(() => undefined);
    setBusy(false);
  };

  return (
    <div className="mt-0.5 mx-1 px-3 py-1.5 space-y-1 text-xs">
      <p className="text-muted-foreground">
        {host ? `Cyberware options: ${usedIn(inside)} of ${host.slots} slots. They work while this is worn and cost no Humanity` : 'The catalog does not know this item: its options can only be taken out'}
      </p>
      {inside.map((s) => {
        const deck = deckIn(s.id, rows);
        return <div key={s.id} className="flex flex-wrap items-center gap-2">
          <span>{s.name}{optionSlotCost(s.rules) > 1 ? ` (${optionSlotCost(s.rules)} slots)` : ''}{deck ? `: ${deck}` : ''}</span>
          {!s.working && <span className="text-warning">{inactiveLabel(s)}</span>}
          {leaving === s.id && deck ? (
            <>
              <span role="alert" className="text-warning">The {deck} breaks for good; its programs and hardware go back to the inventory.</span>
              <Button variant="outline" size="sm" disabled={busy || disabled} onClick={() => { void change(s.id, false); }}>Take out and break it</Button>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setLeaving(null)}>Keep it</Button>
            </>
          ) : <Button variant="outline" size="sm" aria-label={`Take out ${s.name}`} disabled={busy || disabled} onClick={() => { if (deck) setLeaving(s.id); else void change(s.id, false); }}>Take out</Button>}
        </div>;
      })}
      {choices.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Cyberware to put in" className="bg-transparent border border-border py-1 pl-2 pr-8 text-xs" value={choice?.id ?? ''} disabled={busy} onChange={(e) => setPicked(e.target.value)}>
            {!choice && <option value="" disabled>Choose the cyberware</option>}
            {choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <Button
            variant="outline" size="sm" disabled={busy || disabled || !choice || choice.problem !== null}
            title={choice?.fee ? 'Its price covered the first installation only' : 'The first installation is in its price'} onClick={() => { void change(choice!.id, true); }}
          >
            Put in{choice?.fee ? ` (${choice.fee}eb)` : ''}
          </Button>
          {choice?.deck && !choice.problem && <span className="text-muted-foreground">It takes in the {choice.deck} for good</span>}
          {choice?.problem && <span className="text-warning">{choice.problem}</span>}
        </div>
      )}
      {error && <span role="alert" className="text-danger">{error}</span>}
    </div>
  );
}
