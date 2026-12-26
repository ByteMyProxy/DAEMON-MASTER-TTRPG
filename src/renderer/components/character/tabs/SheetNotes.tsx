import { recoveryView } from '@shared/rules/therapy';
import { useState } from 'react';
import { ApiError, apiClient } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel';
import { SHEET_LIMITS, type SheetPatch } from '@shared/data/sheetNotes';
import type { CyberpunkCharacter } from '@shared/types/character';

interface SheetNotesProps {
  character: CyberpunkCharacter;
  characterId?: string;
  /** Absent = read-only. */
  onSaved?: () => void | Promise<void>;
}

interface Draft { addictions: string; housing: string; lifestyle: string; rent: string; hpMax: string }

const toDraft = (c: CyberpunkCharacter): Draft => ({
  addictions: (c.addictions ?? []).join('\n'),
  housing: c.housing ?? '',
  lifestyle: c.lifestyle ?? '',
  rent: c.rent_due_eb === undefined ? '' : String(c.rent_due_eb),
  hpMax: c.hp_max_override === undefined ? '' : String(c.hp_max_override),
});

/** `''` clears the field; undefined = not a whole number in range. */
function readWhole(text: string, min: number, max: number): number | null | undefined {
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  return /^\d{1,9}$/.test(t) && n >= min && n <= max ? n : undefined;
}

/**
 * The PATCH body of a draft: only what differs from `from`, so saving a note never touches the maximum HP. Or the text
 * of its first problem. Exported for its test.
 */
export function sheetPatch(draft: Draft, from: Draft): SheetPatch | string {
  const addictions = draft.addictions.split('\n').map((s) => s.trim()).filter(Boolean);
  if (addictions.length > SHEET_LIMITS.addictions) return `At most ${SHEET_LIMITS.addictions} addictions`;
  if (addictions.some((a) => a.length > SHEET_LIMITS.text)) return `An addiction can have at most ${SHEET_LIMITS.text} characters`;
  const rent = readWhole(draft.rent, 0, SHEET_LIMITS.rent);
  if (rent === undefined) return 'Rent must be a whole number of eb';
  const hpMax = readWhole(draft.hpMax, 1, SHEET_LIMITS.hpMax);
  if (hpMax === undefined) return `Maximum HP must be a whole number from 1 to ${SHEET_LIMITS.hpMax}`;
  return {
    ...(draft.addictions !== from.addictions && { addictions: addictions.length > 0 ? addictions : null }),
    ...(draft.housing !== from.housing && { housing: draft.housing.trim() || null }),
    ...(draft.lifestyle !== from.lifestyle && { lifestyle: draft.lifestyle.trim() || null }),
    ...(draft.rent !== from.rent && { rent_due_eb: rent }),
    ...(draft.hpMax !== from.hpMax && { hp_max_override: hpMax }),
  };
}

/** The sheet areas the player keeps (#487). Nothing here is priced or charged. */
export function SheetNotes({ character, characterId, onSaved }: SheetNotesProps) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [opened, setOpened] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canEdit = characterId !== undefined && onSaved !== undefined;

  async function save() {
    if (!draft || !opened || !characterId) return;
    const body = sheetPatch(draft, opened);
    if (typeof body === 'string') {
      setError(body);
      return;
    }
    if (Object.keys(body).length === 0) {
      setDraft(null);
      setError(null);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await apiClient.patch(`/api/characters/${encodeURIComponent(characterId)}/sheet`, body);
      // Close only after the character is read again: a quick second Edit then starts from the saved values.
      await onSaved?.();
      setDraft(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the sheet');
    } finally {
      setSaving(false);
    }
  }

  const field = (label: string, key: keyof Draft, props: { maxLength?: number; inputMode?: 'numeric'; placeholder?: string }) => (
    <label className="block text-xs text-[#5a8a9a] space-y-1">
      <span>{label}</span>
      <Input value={draft![key]} onChange={(e) => setDraft({ ...draft!, [key]: e.target.value })} {...props} />
    </label>
  );
  const line = (label: string, value: string | undefined) => (
    <div>
      <dt className="text-[10px] tracking-[0.14em] uppercase text-[#5a8a9a]">{label}</dt>
      <dd className="text-xs text-[#a8c4d4] break-words">{value ?? 'None'}</dd>
    </div>
  );

  return (
    <ScanPanel>
      <SectionLabel label="Life" sub="kept by you" />
      <div className="px-3 py-2 space-y-2">
        {draft ? (
          <>
            <label className="block text-xs text-[#5a8a9a] space-y-1">
              <span>Addictions (one per line)</span>
              <textarea
                className="w-full border border-border bg-surface px-3 py-2 text-sm text-text"
                rows={3}
                value={draft.addictions}
                onChange={(e) => setDraft({ ...draft, addictions: e.target.value })}
              />
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {field('Housing', 'housing', { maxLength: SHEET_LIMITS.text })}
              {field('Lifestyle', 'lifestyle', { maxLength: SHEET_LIMITS.text })}
              {field('Rent due each month (eb)', 'rent', { inputMode: 'numeric' })}
              {field('Maximum HP set by the GM', 'hpMax', { inputMode: 'numeric', placeholder: 'From BODY and WILL' })}
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" className="border-neon-cyan text-neon-cyan" disabled={saving} onClick={() => void save()}>{saving ? 'Saving...' : 'Save'}</Button>
              <Button size="sm" variant="outline" disabled={saving} onClick={() => { setDraft(null); setError(null); }}>Cancel</Button>
            </div>
          </>
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-2">
              {line('Addictions', character.addictions?.join(', '))}
              {line('Housing', character.housing)}
              {line('Lifestyle', character.lifestyle)}
              {line('Rent due each month', character.rent_due_eb === undefined ? undefined : `${character.rent_due_eb.toLocaleString()} eb`)}
              {character.hp_max_override !== undefined && line('Maximum HP set by the GM', String(character.hp_max_override))}
            </dl>
            {recoveryView(character.addiction_recovery)?.map((r) => (
              <p key={r.name} className="text-xs text-warning">Clean of {r.name}. For {r.days_left} more {r.days_left === 1 ? 'day' : 'days'}, every roll against its Secondary Effect fails.</p>
            ))}
            {canEdit && <Button size="sm" variant="outline" onClick={() => { setOpened(toDraft(character)); setDraft(toDraft(character)); }}>Edit</Button>}
          </>
        )}
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      </div>
    </ScanPanel>
  );
}
