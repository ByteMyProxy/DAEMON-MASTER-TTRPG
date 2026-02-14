import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useState } from 'react';

interface UnassignCharacterDialogProps {
  characterName: string;
  campaignName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => Promise<void>;
}

export function UnassignCharacterDialog({
  characterName, campaignName, open, onOpenChange, onConfirm,
}: UnassignCharacterDialogProps) {
  const [unassigning, setUnassigning] = useState(false);

  async function handleUnassign() {
    setUnassigning(true);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch {
      // Error handled by caller
    } finally {
      setUnassigning(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remove Character from Campaign</DialogTitle>
          <DialogDescription>
            Remove <strong className="text-text">{characterName}</strong> from{' '}
            <strong className="text-text">{campaignName}</strong>? Campaign progress
            (HP, injuries, gear) will be lost. The character will remain in your library.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={handleUnassign}
            disabled={unassigning}
            className="bg-danger text-white hover:bg-danger/80"
          >
            {unassigning ? 'Removing...' : 'Remove Character'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
