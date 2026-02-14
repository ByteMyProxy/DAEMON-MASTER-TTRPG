import { useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import { useCharacterLibraryStore } from '@/state/characterLibraryStore';
import { useCharacterStore } from '@/state/characterStore';

interface AssignCharacterDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  campaignId: string;
}

export function AssignCharacterDialog({ open, onOpenChange, campaignId }: AssignCharacterDialogProps) {
  const [selectedCharacterId, setSelectedCharacterId] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const libraryCharacters = useCharacterLibraryStore((s) => s.libraryCharacters);
  const assignCharacter = useCharacterStore((s) => s.assignCharacter);

  function resetForm() {
    setSelectedCharacterId('');
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCharacterId) return;

    setSubmitting(true);
    try {
      await assignCharacter(selectedCharacterId, campaignId);
      resetForm();
      onOpenChange(false);
    } catch {
      // Error shown via store
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) resetForm(); onOpenChange(v); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Assign Character to Campaign</DialogTitle>
          <DialogDescription>Select a character from your library to use in this campaign.</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="character-select" className="text-sm font-medium text-text mb-1 block">
              Character *
            </label>
            <Select value={selectedCharacterId} onValueChange={setSelectedCharacterId}>
              <SelectTrigger id="character-select">
                <SelectValue placeholder="Select a character" />
              </SelectTrigger>
              <SelectContent>
                {libraryCharacters.map((char) => (
                  <SelectItem key={char.id} value={char.id}>
                    {char.data.handle} ({char.data.role})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {libraryCharacters.length === 0 && (
              <p className="text-xs text-text/60 mt-1">No characters available. Create one first in the Library.</p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => { resetForm(); onOpenChange(false); }}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!selectedCharacterId || submitting}
              className="bg-neon-cyan text-void hover:bg-neon-cyan/80"
            >
              {submitting ? 'Assigning...' : 'Assign Character'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
