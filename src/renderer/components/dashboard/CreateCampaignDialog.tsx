import { useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { useCampaignStore } from '@/state/campaignStore';
import { useCharacterLibraryStore } from '@/state/characterLibraryStore';
import { useCharacterStore } from '@/state/characterStore';
import type { CampaignTone } from '@shared/types/campaign';

interface CreateCampaignDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const TONES: { value: CampaignTone; label: string }[] = [
  { value: 'gritty', label: 'Gritty' },
  { value: 'heroic', label: 'Heroic' },
  { value: 'neon-noir', label: 'Neon Noir' },
  { value: 'survival', label: 'Survival' },
];

function validateName(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return 'Name is required';
  if (trimmed.length > 100) return 'Name must be 100 characters or fewer';
  if (/[/\\]/.test(trimmed) || trimmed.includes('..') || trimmed.includes('\0')) {
    return 'Name contains invalid characters';
  }
  return null;
}

export function CreateCampaignDialog({ open, onOpenChange }: CreateCampaignDialogProps) {
  const [name, setName] = useState('');
  const [tone, setTone] = useState<CampaignTone | ''>('');
  const [characterName, setCharacterName] = useState('');
  const [assignCharacter, setAssignCharacter] = useState(false);
  const [selectedCharacterId, setSelectedCharacterId] = useState<string>('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [charNameError, setCharNameError] = useState<string | null>(null);
  const [toneError, setToneError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const createCampaign = useCampaignStore((s) => s.createCampaign);
  const libraryCharacters = useCharacterLibraryStore((s) => s.libraryCharacters);
  const assignCharacterAction = useCharacterStore((s) => s.assignCharacter);

  function resetForm() {
    setName('');
    setTone('');
    setCharacterName('');
    setAssignCharacter(false);
    setSelectedCharacterId('');
    setNameError(null);
    setCharNameError(null);
    setToneError(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    const nameErr = validateName(name);
    const tErr = !tone ? 'Tone is required' : null;
    const charErr = characterName.trim() ? validateName(characterName) : null;

    setNameError(nameErr);
    setToneError(tErr);
    setCharNameError(charErr);

    if (nameErr || tErr || charErr) return;

    setSubmitting(true);
    try {
      const newCampaign = await createCampaign({
        name: name.trim(),
        tone: tone as CampaignTone,
        ...(characterName.trim() ? { character_name: characterName.trim() } : {}),
      });

      if (assignCharacter && selectedCharacterId) {
        await assignCharacterAction(selectedCharacterId, newCampaign.id);
      }

      resetForm();
      onOpenChange(false);
    } catch {
      // Error is set in the store
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) resetForm(); onOpenChange(v); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create Campaign</DialogTitle>
          <DialogDescription>Start a new journey through the dark future.</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="campaign-name" className="text-sm font-medium text-text mb-1 block">
              Campaign Name *
            </label>
            <Input
              id="campaign-name"
              value={name}
              onChange={(e) => { setName(e.target.value); setNameError(null); }}
              placeholder="Night City Chronicles"
              maxLength={100}
            />
            {nameError && <p className="text-xs text-danger mt-1">{nameError}</p>}
          </div>
          <div>
            <label htmlFor="campaign-tone" className="text-sm font-medium text-text mb-1 block">
              Tone *
            </label>
            <Select value={tone} onValueChange={(v) => { setTone(v as CampaignTone); setToneError(null); }}>
              <SelectTrigger id="campaign-tone">
                <SelectValue placeholder="Select tone" />
              </SelectTrigger>
              <SelectContent>
                {TONES.map((t) => (
                  <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {toneError && <p className="text-xs text-danger mt-1">{toneError}</p>}
          </div>
          <div className="space-y-3">
            <div className="flex items-center space-x-2">
              <Checkbox
                checked={assignCharacter}
                onCheckedChange={(checked: boolean) => setAssignCharacter(checked)}
                id="assign-character"
              />
              <label htmlFor="assign-character" className="text-sm font-medium text-text cursor-pointer">
                Assign a character
              </label>
            </div>

            {assignCharacter ? (
              <div>
                <label htmlFor="character-select" className="text-sm font-medium text-text mb-1 block">
                  Character
                </label>
                <Select value={selectedCharacterId} onValueChange={setSelectedCharacterId}>
                  <SelectTrigger id="character-select">
                    <SelectValue placeholder="Select a character" />
                  </SelectTrigger>
                  <SelectContent>
                    {libraryCharacters.map((char) => (
                      <SelectItem key={char.id} value={char.id}>
                        {char.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <div>
                <label htmlFor="character-name" className="text-sm font-medium text-text mb-1 block">
                  Character Name
                </label>
                <Input
                  id="character-name"
                  value={characterName}
                  onChange={(e) => { setCharacterName(e.target.value); setCharNameError(null); }}
                  placeholder="V"
                  maxLength={100}
                />
                {charNameError && <p className="text-xs text-danger mt-1">{charNameError}</p>}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => { resetForm(); onOpenChange(false); }}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={submitting}
              className="bg-neon-cyan text-void hover:bg-neon-cyan/80"
            >
              {submitting ? 'Creating...' : 'Create'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
