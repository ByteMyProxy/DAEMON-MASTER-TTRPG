import { readRoleRanks } from '@shared/rules/roleRanks';
import { useState } from 'react';
import { ApiError, apiClient } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel';
import { originText } from '@shared/data/culturalOrigin';
import { readLifepath, type LifepathRecord } from '@shared/data/lifepath';
import type { CyberpunkCharacter } from '@shared/types/character';
import { LifepathEditor } from '../create/LifepathEditor';
import { EMPTY_LIFEPATH } from '../create/lifepathRoller';
import { LifepathView } from '../LifepathView';

interface LifepathPanelProps {
  character: CyberpunkCharacter;
  characterId?: string;
  /** Absent = read-only. */
  onSaved?: () => void | Promise<void>;
}

/** The lifepath on the sheet (#490): origin, structured results, and the free text of older characters. */
export function LifepathPanel({ character, characterId, onSaved }: LifepathPanelProps) {
  const [draft, setDraft] = useState<LifepathRecord | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canEdit = characterId !== undefined && onSaved !== undefined;
  const origin = originText(character.cultural_origin);
  const saved = readLifepath(character.lifepath_record);

  async function save() {
    if (!draft || !characterId) return;
    setSaving(true);
    setError(null);
    try {
      await apiClient.patch(`/api/characters/${encodeURIComponent(characterId)}/sheet`, { lifepath_record: readLifepath(draft) ?? null });
      await onSaved?.();
      setDraft(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the lifepath');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ScanPanel>
      <SectionLabel label="Lifepath" />
      <div className="space-y-2 px-3 py-2">
        {origin && <p className="text-xs text-[#a8c4d4]">{origin}</p>}
        {draft ? (
          <>
            <LifepathEditor record={draft} role={readRoleRanks(character)[0]?.role ?? character.role} disabled={saving} onChange={setDraft} />
            <div className="flex gap-2">
              <Button size="sm" variant="outline" className="border-neon-cyan text-neon-cyan" disabled={saving} onClick={() => void save()}>{saving ? 'Saving...' : 'Save lifepath'}</Button>
              <Button size="sm" variant="outline" disabled={saving} onClick={() => { setDraft(null); setError(null); }}>Cancel</Button>
            </div>
          </>
        ) : (
          <>
            <LifepathView record={saved} />
            {!saved && !character.lifepath && !origin && <p className="text-xs text-text-muted">None</p>}
            {canEdit && <Button size="sm" variant="outline" onClick={() => setDraft(saved ?? EMPTY_LIFEPATH)}>Edit lifepath</Button>}
          </>
        )}
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
        {character.lifepath && <p className="whitespace-pre-wrap break-words text-xs text-[#a8c4d4]">{character.lifepath}</p>}
      </div>
    </ScanPanel>
  );
}
