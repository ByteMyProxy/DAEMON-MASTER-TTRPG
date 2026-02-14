import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useCharacterLibraryStore } from '@/state/characterLibraryStore';
import { useState } from 'react';
import type { LibraryCharacter } from '@shared/types/character';

interface DeleteCharacterDialogProps {
  character: LibraryCharacter | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function DeleteCharacterDialog({ character, open, onOpenChange }: DeleteCharacterDialogProps) {
  const [deleting, setDeleting] = useState(false);
  const deleteCharacter = useCharacterLibraryStore((s) => s.deleteCharacter);

  async function handleDelete() {
    if (!character) return;
    setDeleting(true);
    try {
      await deleteCharacter(character.id);
      onOpenChange(false);
    } catch {
      // Error is set in the store
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete Character</DialogTitle>
          <DialogDescription>
            This will permanently delete <strong className="text-text">{character?.name}</strong> from your library. Characters already assigned to campaigns will not be affected. This action cannot be undone.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={handleDelete}
            disabled={deleting}
            className="bg-danger text-white hover:bg-danger/80"
          >
            {deleting ? 'Deleting...' : 'Delete'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
