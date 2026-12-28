import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { TABLE_LIMITS, readEntries } from '@shared/rules/tableRules';

/** #643: the player's lines and veils while they are edited. `newLine`/`newVeil`: typed, but not added yet. */
export interface TableLimitsDraft { lines: string[]; veils: string[]; newLine: string; newVeil: string }

export const limitsDraft = (from?: { lines?: string[]; veils?: string[] }): TableLimitsDraft => ({ lines: from?.lines ?? [], veils: from?.veils ?? [], newLine: '', newVeil: '' });

const withPending = (list: readonly string[], typed: string): string[] => [...list, typed].map((e) => e.trim()).filter((e) => e !== '');
/** What is saved: somebody who typed a limit and did not press Add means it all the same. An entry that was emptied is gone. */
export const limitsOf = (d: TableLimitsDraft): { lines: string[]; veils: string[] } => ({ lines: withPending(d.lines, d.newLine), veils: withPending(d.veils, d.newVeil) });

/** The server counts an entry once it is cleaned, where one character like "…" becomes three. */
const tooLong = (entry: string): boolean => entry.trim() !== '' && readEntries([entry]) === null;
const TOO_LONG = 'This entry is too long: characters like "…" count as several. Please shorten it.';

interface ListProps {
  title: string; what: string; hint: string; entries: string[]; typed: string; disabled?: boolean;
  onEntries: (entries: string[], typed?: string) => void; onTyped: (typed: string) => void;
}

function LimitList({ title, what, hint, entries, typed, disabled, onEntries, onTyped }: ListProps) {
  const id = useId();
  const full = entries.length >= TABLE_LIMITS.entries;
  const add = () => { if (typed.trim() !== '' && !full) onEntries([...entries, typed.trim()], ''); };
  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <legend className="text-sm font-medium text-text">{title} ({entries.length} / {TABLE_LIMITS.entries})</legend>
      <p id={`${id}-hint`} className="text-xs text-text-muted">{hint}</p>
      {entries.map((entry, i) => (
        <div key={i} className="flex flex-wrap gap-2">
          <Input
            className="flex-1 min-w-0" aria-label={`${what} ${i + 1}`} aria-invalid={tooLong(entry)} value={entry} maxLength={TABLE_LIMITS.chars}
            onChange={(e) => onEntries(entries.map((old, at) => (at === i ? e.target.value : old)))}
            onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }}
          />
          <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${what.toLowerCase()} ${i + 1}`} onClick={() => onEntries(entries.filter((_, at) => at !== i))}>Remove</Button>
          {tooLong(entry) && <p role="alert" className="w-full text-xs text-danger">{TOO_LONG}</p>}
        </div>
      ))}
      {!full && (
        <div className="flex gap-2">
          <Input
            aria-label={`New ${what.toLowerCase()}`} aria-describedby={`${id}-hint`} value={typed} maxLength={TABLE_LIMITS.chars}
            onChange={(e) => onTyped(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
          />
          <Button type="button" variant="outline" size="sm" aria-label={`Add ${what.toLowerCase()}`} disabled={typed.trim() === ''} onClick={add}>Add</Button>
        </div>
      )}
    </fieldset>
  );
}

/** Lines and veils (Core Rulebook PDF p.232), for a new campaign and in the Session Hub. */
export function TableLimitsFields({ draft, onChange, disabled }: { draft: TableLimitsDraft; onChange: (draft: TableLimitsDraft) => void; disabled?: boolean }) {
  return (
    <div className="space-y-4">
      <LimitList
        title="Lines" what="Line" hint="Subjects that never come up in the story, in any form." disabled={disabled}
        entries={draft.lines} typed={draft.newLine}
        onEntries={(lines, newLine = draft.newLine) => onChange({ ...draft, lines, newLine })} onTyped={(newLine) => onChange({ ...draft, newLine })}
      />
      <LimitList
        title="Veils" what="Veil" hint="Subjects that may happen, but the GM cuts away and never describes them." disabled={disabled}
        entries={draft.veils} typed={draft.newVeil}
        onEntries={(veils, newVeil = draft.newVeil) => onChange({ ...draft, veils, newVeil })} onTyped={(newVeil) => onChange({ ...draft, newVeil })}
      />
    </div>
  );
}
