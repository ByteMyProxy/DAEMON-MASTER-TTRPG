import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { undoTurn } from '@/lib/undoTurn';
import { useChatStore } from '@/state/chatStore';
import { UNDO_ERRORS } from '@shared/combat/undo';
import type { EncounterView } from '@shared/types/combat';

/** #789: asks once, since what the GM has told since goes back too. `busy`: the GM thinks, or dice are on their way. */
export function UndoTurn({ campaignId, encounter, busy }: { campaignId: string; encounter: EncounterView; busy: boolean }) {
  const writing = useChatStore((s) => s.isStreaming);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const name = encounter.combatants.find((c) => c.id === encounter.active_combatant_id)?.name ?? 'somebody';

  const undo = async () => {
    setWorking(true);
    setError('');
    const failed = await undoTurn(campaignId);
    setWorking(false);
    if (failed) setError(failed);
    else setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={(on) => { setError(''); setOpen(on); }}>
      <DialogTrigger asChild>
        <Button variant="outline" disabled={!encounter.undo || busy || writing} title={writing ? UNDO_ERRORS.GM_WRITING : encounter.undo ? undefined : UNDO_ERRORS.NONE}>Undo Turn</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="break-words">Take back the Turn of {name}?</DialogTitle>
          <DialogDescription>
            Everything since this Turn began goes back: damage, rounds, items, money, Luck, the NET, changes to the sheet, and what was said in the GM chat.
          </DialogDescription>
        </DialogHeader>
        <p className="text-sm">The same dice come again, so another choice can turn out differently, but the same one cannot. Notes about NPCs and your journal stay.</p>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>Keep it</Button>
          <Button disabled={working || busy || writing} onClick={() => { void undo(); }}>Undo Turn</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
