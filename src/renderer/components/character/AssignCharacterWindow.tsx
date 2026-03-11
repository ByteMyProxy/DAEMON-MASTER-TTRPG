import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import { useCharacterLibraryStore } from '@/state/characterLibraryStore';
import { useCharacterStore } from '@/state/characterStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { ApiError } from '@/lib/api';

interface AssignCharacterWindowProps {
  campaignId?: string;
}

function closeSelf() {
  const { windows, closeWindow } = useWindowManagerStore.getState();
  const win = windows.find((w) => w.componentKey === 'assignCharacter');
  if (win) closeWindow(win.id);
}

export function AssignCharacterWindow({ campaignId }: AssignCharacterWindowProps) {
  const [selectedCharacterId, setSelectedCharacterId] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [conflict, setConflict] = useState<{ characterName: string } | null>(null);
  const libraryCharacters = useCharacterLibraryStore((s) => s.libraryCharacters);
  const assignCharacter = useCharacterStore((s) => s.assignCharacter);
  const exportCharacter = useCharacterStore((s) => s.exportCharacter);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCharacterId || !campaignId) return;

    setSubmitting(true);
    setConflict(null);
    try {
      await assignCharacter(selectedCharacterId, campaignId);
      closeSelf();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setConflict({
          characterName: typeof err.data.characterName === 'string' ? err.data.characterName : 'Unknown',
        });
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleExportAndClear() {
    if (!campaignId) return;
    try {
      await exportCharacter(campaignId);
      setConflict(null);
    } catch {
      // Error shown via store
    }
  }

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!campaignId || !UUID_RE.test(campaignId)) {
    return <div className="p-6 text-sm text-text-muted">No campaign selected.</div>;
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto p-6">
      <p className="text-sm text-text-muted mb-6">Select a character from your library to use in this campaign.</p>

      {conflict && (
        <div className="rounded-none border border-warning/50 bg-warning/10 p-3 space-y-2 mb-4">
          <p className="text-sm text-text">
            This campaign already has <strong>{conflict.characterName}</strong> assigned.
            You can export them to your library to preserve campaign progress,
            then unassign them from the campaign page.
          </p>
          <Button variant="outline" size="sm" onClick={handleExportAndClear}>
            Export {conflict.characterName} to Library
          </Button>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4 flex-1">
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
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={closeSelf}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={!selectedCharacterId || submitting}
            className="bg-neon-cyan text-void hover:bg-neon-cyan/80"
          >
            {submitting ? 'Assigning...' : 'Assign Character'}
          </Button>
        </div>
      </form>
    </div>
  );
}
