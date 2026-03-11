import { useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import { useCharacterLibraryStore } from '@/state/characterLibraryStore';
import { useCharacterStore } from '@/state/characterStore';
import { ApiError } from '@/lib/api';

interface AssignCharacterDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  campaignId: string;
}

export function AssignCharacterDialog({ open, onOpenChange, campaignId }: AssignCharacterDialogProps) {
  const [selectedCharacterId, setSelectedCharacterId] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [conflict, setConflict] = useState<{ characterName: string } | null>(null);
  const libraryCharacters = useCharacterLibraryStore((s) => s.libraryCharacters);
  const assignCharacter = useCharacterStore((s) => s.assignCharacter);
  const exportCharacter = useCharacterStore((s) => s.exportCharacter);

  function resetForm() {
    setSelectedCharacterId('');
    setConflict(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCharacterId) return;

    setSubmitting(true);
    setConflict(null);
    try {
      await assignCharacter(selectedCharacterId, campaignId);
      resetForm();
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setConflict({
          characterName: typeof err.data.characterName === 'string' ? err.data.characterName : 'Unknown',
        });
      }
      // Non-409 errors shown via store error banner
    } finally {
      setSubmitting(false);
    }
  }

  async function handleExportAndClear() {
    try {
      await exportCharacter(campaignId);
      setConflict(null);
    } catch {
      // Error shown via store
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) resetForm(); onOpenChange(v); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Assign Character to Campaign</DialogTitle>
          <DialogDescription>Select a character from your library to use in this campaign.</DialogDescription>
        </DialogHeader>

        {conflict && (
          <div className="rounded-none border border-warning/50 bg-warning/10 p-3 space-y-2">
            <p className="text-sm text-text">
              This campaign already has <strong>{conflict.characterName}</strong> assigned.
              You can export them to your library to preserve campaign progress,
              then unassign them from the campaign page.
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={handleExportAndClear}
            >
              Export {conflict.characterName} to Library
            </Button>
          </div>
        )}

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
