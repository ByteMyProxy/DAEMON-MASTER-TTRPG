import { useMemo } from 'react';
import { useCatalogStore } from '@/state/catalogStore';
import { CatalogNotice } from '@/components/catalog/CatalogNotice';
import { catalogAvailability } from '@/components/catalog/catalogAvailability';
import { getSituationalModifiers } from '@shared/data/GameDataLoader';
import { situationalOptions } from '@/lib/modifierForm';
import type { ModifierPickerState } from '@/lib/modifierForm';

interface ModifierPickerProps {
  state: ModifierPickerState;
  onChange: (next: ModifierPickerState) => void;
}

const INPUT = 'bg-void border border-border px-2 py-1 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-neon-green/50';

const signed = (v: number) => (v > 0 ? `+${v}` : String(v));

/**
 * Roll modifiers (#468): a multi-select of the catalog's situational conditions plus one manual label/value term.
 * Values shown here are the catalog's; the server resolves them again by name. Catalog text renders as React text.
 */
export function ModifierPicker({ state, onChange }: ModifierPickerProps) {
  const status = useCatalogStore((s) => s.status);
  const snapshotVersion = useCatalogStore((s) => s.snapshotVersion);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- snapshotVersion invalidates the catalog read
  const rows = useMemo(() => getSituationalModifiers(), [snapshotVersion]);
  const options = useMemo(() => situationalOptions(rows), [rows]);
  const availability = catalogAvailability(status, snapshotVersion, rows);
  const chosen = new Set(state.selected);

  const toggle = (name: string) => {
    const selected = chosen.has(name) ? state.selected.filter(n => n !== name) : [...state.selected, name];
    onChange({ ...state, selected });
  };

  return (
    <div className="space-y-1">
      <div className="text-text-muted">Modifiers</div>
      {availability !== 'ready' && availability !== 'examples' ? (
        <CatalogNotice availability={availability} label="situational modifiers" />
      ) : (
        <select
          value=""
          onChange={(e) => { if (e.target.value) toggle(e.target.value); }}
          className={`w-full ${INPUT}`}
          aria-label="Add a condition"
        >
          <option value="">Add a condition…</option>
          {options.filter(o => !chosen.has(o.name)).map((o) => (
            <option key={o.name} value={o.name}>{`${o.label} (${signed(o.value)})`}</option>
          ))}
        </select>
      )}
      {state.selected.length > 0 && (
        <ul className="space-y-0.5">
          {state.selected.map((name) => {
            const opt = options.find(o => o.name === name);
            return (
              <li key={name} className="flex items-center justify-between gap-2">
                <span className="text-text-primary">{opt ? `${opt.label} ${signed(opt.value)}` : name}</span>
                <button
                  type="button"
                  onClick={() => toggle(name)}
                  className="text-text-muted hover:text-danger"
                  aria-label="Remove condition"
                >
                  ×
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="grid grid-cols-[1fr_4rem] gap-2">
        <input
          value={state.manual.label}
          onChange={(e) => onChange({ ...state, manual: { ...state.manual, label: e.target.value } })}
          placeholder="Other modifier (label)"
          maxLength={60}
          className={INPUT}
        />
        <input
          value={state.manual.value}
          onChange={(e) => onChange({ ...state, manual: { ...state.manual, value: e.target.value } })}
          placeholder="0"
          maxLength={4}
          className={INPUT}
          aria-label="Other modifier value"
        />
      </div>
    </div>
  );
}
