import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore, type InventoryItem } from '@/state/inventoryStore';
import { useCampaignStore } from '@/state/campaignStore';
import { characterChanged, timePassed } from '@/lib/campaignCharacter';
import { useFitted, useLooseAttachments } from '@/lib/attachments';
import { fitProblem, implantFitProblem, isClip, slotCost, slotsOf, usedSlots } from '@shared/data/attachments';
import { fittingHours } from '@shared/data/attackBonus';
import type { Weapon } from '@shared/types/gamedata';

interface AttachmentLineProps {
  weapon: InventoryItem;
  /** Of the character on the sheet; a library character has no clock. */
  campaignId?: string;
  /** Its live catalog row. */
  entry: Weapon | undefined;
  /** It is in an implant: what is on it stays on it. */
  builtIn: boolean;
  /** #872: the row is cyberware with a gun in it. `takes`: the one attachment it takes; `noFit`, `noChange`: why nothing goes on, or nothing is changed now. */
  implant?: { takes?: string; noFit?: string; noChange?: string };
  /** #557: the GM plays the character. */
  disabled?: boolean;
}

/** #604 (Core PDF p.343-345): what is fitted to a weapon, and what the character has for it, on the Gear tab. The server decides. */
export function AttachmentLine({ campaignId, weapon, entry, builtIn, implant, disabled = false }: AttachmentLineProps) {
  const changeAttachment = useInventoryStore((s) => s.changeAttachment);
  const fitted = useFitted(weapon);
  const owned = useLooseAttachments();
  const loose = implant ? owned.filter((l) => implantFitProblem(implant.takes, l.entry, 0) === null) : owned;
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const slots = entry ? slotsOf(entry) : 0;
  const canFit = implant ? implant.takes !== undefined && fitted.length === 0 : slots > 0;
  if (fitted.length === 0 && !canFit) return null;
  const off = busy || disabled || implant?.noChange !== undefined;

  const choice = loose.find((l) => l.row.id === picked) ?? (loose.length === 1 ? loose[0] : undefined);
  const problem = choice && (implant ? implant.noChange ?? implant.noFit ?? implantFitProblem(implant.takes, choice.entry, fitted.length) : fitProblem(entry, choice.entry, fitted.map((f) => f.entry)));
  /** #605: what it costs in time. */
  const takes = (item: unknown): string => (campaignId !== undefined && fittingHours(item) > 0 ? ' (1 hour)' : '');
  const change = async (what: 'attach' | 'detach', itemId: string) => {
    setBusy(true);
    setError(null);
    let hours = 0;
    try {
      hours = await changeAttachment(weapon.character_id, weapon.id, what, itemId);
      setPicked('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The change failed');
    }
    if (hours > 0 && campaignId !== undefined) {
      if (useCampaignStore.getState().activeCampaign?.id === campaignId) await timePassed(campaignId).catch(() => undefined);
      await characterChanged(campaignId).catch(() => undefined); // what fell due in that hour
      return setBusy(false);
    }
    const { status, statusFor, refreshFight } = useCombatStore.getState();
    if (statusFor && status?.inventory_character_id === weapon.character_id) await refreshFight(statusFor).catch(() => undefined);
    setBusy(false);
  };

  return (
    <div className="mt-0.5 mx-1 px-3 py-1.5 space-y-1 text-xs">
      {implant ? <p className="text-muted-foreground">{fitted.length > 0 ? 'On its gun:' : `Its gun takes one attachment: ${implant.takes}${loose.length === 0 ? '. You own no loose one' : ''}`}{fitted.length > 0 && implant.noChange ? ` (${implant.noChange})` : ''}</p>
        : <p className="text-muted-foreground">Attachments: {usedSlots(fitted.map((f) => f.entry))} of {slots} slots{builtIn ? '. The weapon is in an implant, so nothing is changed on it' : ''}</p>}
      {fitted.map(({ row, entry: item }) => (
        <div key={row.id} className="flex flex-wrap items-center gap-2">
          <span>{row.item_name}{(slotCost(item) ?? 1) > 1 ? ` (${slotCost(item)} slots)` : ''}</span>
          {!builtIn && (
            <Button
              variant="outline" size="sm" aria-label={`Take off ${row.item_name}`} disabled={off}
              title={isClip(item) ? 'The rounds in it go back to the inventory' : undefined} onClick={() => { void change('detach', row.id); }}
            >
              Take off{takes(item)}
            </Button>
          )}
        </div>
      ))}
      {!builtIn && canFit && loose.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Attachment to fit" className="bg-transparent border border-border py-1 pl-2 pr-8 text-xs" value={choice?.row.id ?? ''} disabled={busy} onChange={(e) => setPicked(e.target.value)}>
            {!choice && <option value="" disabled>Choose the attachment</option>}
            {loose.map(({ row }) => <option key={row.id} value={row.id}>{row.item_name}{row.quantity > 1 ? ` (${row.quantity})` : ''}</option>)}
          </select>
          <Button
            variant="outline" size="sm" disabled={off || !choice || problem !== null}
            title={isClip(choice?.entry) ? 'The rounds in the weapon go back to the inventory' : undefined} onClick={() => { void change('attach', choice!.row.id); }}
          >
            Fit{takes(choice?.entry)}
          </Button>
          {problem && <span className="text-warning">{problem}</span>}
        </div>
      )}
      {error && <span role="alert" className="text-danger">{error}</span>}
    </div>
  );
}
