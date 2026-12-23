import { useEffect, useMemo, useState } from 'react';
import { Dices } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CatalogNotice } from '@/components/catalog/CatalogNotice';
import { nativeLanguageSkill, ORIGIN_TABLE, ORIGIN_TEXT_MAX, originText, regionLanguages, type CulturalOrigin } from '@shared/data/culturalOrigin';
import { isCompleteLifepathTable } from '@shared/types/gamedata';
import { ComplianceBadge } from './ComplianceBadge';
import { secureRandomInt } from './diceUtils';
import { LockToggle } from './LockToggle';
import { useWizardCatalog } from './useWizardCatalog';
import { catalogAvailability } from './wizardCatalog';
import { canSetOrigin, isFieldLocked, knowsLanguage } from './wizardState';
import type { StepProps } from './WizardShell';

const SELECT = 'h-10 w-full rounded-none border border-border bg-void px-3 text-sm text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neon-cyan disabled:cursor-not-allowed disabled:opacity-50';
const OTHER = '#other';

/** #489: roll or choose the cultural region, then one of its languages or any other (Core PDF p.45-46). */
export function OriginPicker({ state, dispatch, warnings }: StepProps) {
  const { catalog, status, snapshotVersion } = useWizardCatalog();
  const rows = useMemo(() => catalog.lifepath.filter((r) => r.table === ORIGIN_TABLE && r.role === undefined && r.result.length <= ORIGIN_TEXT_MAX), [catalog.lifepath]);
  const origin = state.character.cultural_origin;
  const language = origin?.language ?? '';
  const languages = regionLanguages(rows.find((r) => r.result === origin?.region));
  const [other, setOther] = useState(language !== '' && !languages.includes(language));
  const [draft, setDraft] = useState(language);
  const [rolled, setRolled] = useState<number>();

  // Clear Basics drops the origin; the typed text goes with it.
  useEffect(() => {
    if (origin) return;
    setOther(false);
    setDraft('');
    setRolled(undefined);
  }, [origin]);

  // Saved with the character: shown, not changed.
  if (!canSetOrigin(state)) {
    const text = originText(origin);
    return text ? <p className="text-sm text-text"><span className="text-text-muted">Cultural origin:</span> {text}</p> : null;
  }

  const locked = isFieldLocked(state, 'cultural_origin');
  const known = (l: string) => { const name = nativeLanguageSkill(l); return name !== null && knowsLanguage(state, name); };
  const set = (region: string | undefined, next: string, typing = other) => {
    const value: CulturalOrigin = { ...(region ? { region } : {}), language: next };
    dispatch({ type: 'SET_ORIGIN', origin: region || next || typing ? value : undefined });
  };
  // A language typed by the player goes with any region; a listed one belongs to its region.
  const setRegion = (region: string | undefined, roll?: number) => {
    setRolled(roll);
    const row = rows.find((r) => r.result === region);
    set(region, other || regionLanguages(row).includes(language) ? language : '');
  };
  const rollRegion = () => {
    const n = secureRandomInt(rows[0].die) + 1;
    setRegion(rows.find((r) => r.roll_min <= n && n <= r.roll_max)?.result, n);
  };
  const chooseLanguage = (value: string) => {
    setOther(value === OTHER);
    setDraft('');
    set(origin?.region, value === OTHER ? '' : value, value === OTHER);
  };
  const typeLanguage = (value: string) => {
    setDraft(value);
    set(origin?.region, nativeLanguageSkill(value) && !known(value) ? value.trim() : '');
  };
  const typed = draft.trim();

  return (
    <div role="group" aria-label="Cultural origin">
      <p className="text-sm font-medium text-text-muted mb-1">Cultural origin{state.editing ? '' : ' *'}</p>
      {rows.length === 0 && (
        <div className="mb-2">
          <CatalogNotice
            availability={catalogAvailability(status, snapshotVersion, rows)}
            label="cultural regions"
            detail="You can still type a native language."
          />
        </div>
      )}
      <div className="flex gap-2">
        <fieldset disabled={locked} className="grid flex-1 grid-cols-1 gap-2 md:grid-cols-2">
          <div className="flex gap-2">
            <select
              aria-label="Cultural region" className={SELECT} value={origin?.region ?? ''} disabled={rows.length === 0}
              onChange={(e) => setRegion(e.target.value || undefined)}
            >
              <option value="">Choose a region</option>
              {rows.map((r) => <option key={r.roll_min} value={r.result}>{r.result}</option>)}
            </select>
            <Button type="button" variant="outline" onClick={rollRegion} disabled={!isCompleteLifepathTable(rows)}>
              <Dices className="mr-1 h-4 w-4" aria-hidden />
              Roll
            </Button>
          </div>
          <select
            aria-label="Native language" className={SELECT} value={other ? OTHER : language}
            onChange={(e) => chooseLanguage(e.target.value)}
          >
            <option value="">Choose a native language</option>
            {languages.map((l) => <option key={l} value={l} disabled={known(l)}>{known(l) ? `${l} (already on the sheet)` : l}</option>)}
            <option value={OTHER}>Another language</option>
          </select>
          {other && (
            <Input
              aria-label="Which language?" placeholder="Which language?" className="md:col-start-2"
              value={draft} maxLength={ORIGIN_TEXT_MAX} aria-invalid={language === ''}
              onChange={(e) => typeLanguage(e.target.value)}
            />
          )}
        </fieldset>
        <span data-origin-lock><LockToggle locked={locked} onToggle={() => dispatch({ type: 'TOGGLE_LOCK', field: 'cultural_origin' })} /></span>
      </div>
      {rolled !== undefined && <p role="status" className="mt-1 text-xs text-text-muted">Rolled {rolled} on 1d{rows[0]?.die}</p>}
      {other && typed !== '' && language === '' && (
        <p className="mt-1 text-xs text-warning">
          {known(typed) ? 'This language is already on the sheet'
            : typed.toLowerCase() === 'streetslang' ? 'Everyone speaks Streetslang already; choose another language'
              : 'Letters, numbers, spaces, - and \' only'}
        </p>
      )}
      <p className="mt-1 text-xs text-text-muted">
        The native language is a free Language skill at Level 4 (Core PDF p.45-46). Any language is allowed.
      </p>
      <ComplianceBadge warnings={warnings} field="cultural_origin" />
    </div>
  );
}
