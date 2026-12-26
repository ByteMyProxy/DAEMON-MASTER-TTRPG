import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import type { AreaPick } from '@/lib/fireModes';
import type { CombatantView } from '@shared/types/combat';

interface AreaTargetsProps {
  label: string;
  targets: readonly CombatantView[];
  canDodge: (c: CombatantView) => boolean;
  value: AreaPick;
  onChange: (value: AreaPick) => void;
  /** Said next to a name; '' = nothing. */
  note?: (c: CombatantView) => string;
  /** #524: a blast asks for the HP of the cover somebody is behind. */
  cover?: boolean;
}

const toggle = (set: ReadonlySet<string>, id: string, on: boolean): ReadonlySet<string> => new Set(on ? [...set, id] : [...set].filter((x) => x !== id));

/** #271: who an area attack hits. The app has no map, so the player says it, and who of them dodges. */
export function AreaTargets({ label, targets, canDodge, value, onChange, note, cover }: AreaTargetsProps) {
  return (
    <fieldset className="space-y-1 rounded border border-border p-2 text-sm">
      <legend className="px-1 text-xs text-muted-foreground">{label}</legend>
      {targets.length === 0 && <p className="text-xs text-muted-foreground">Nobody else is in this fight.</p>}
      {targets.map((c) => (
        <div key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <label className="flex items-center gap-2">
            <Checkbox checked={value.hit.has(c.id)} onCheckedChange={(v) => onChange({ ...value, hit: toggle(value.hit, c.id, v === true) })} />
            {c.name}{c.kind === 'player' ? ' (you)' : ''}
          </label>
          {note?.(c) && <span className="text-xs text-muted-foreground">{note(c)}</span>}
          {value.hit.has(c.id) && canDodge(c) && (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Checkbox checked={value.dodge.has(c.id)} onCheckedChange={(v) => onChange({ ...value, dodge: toggle(value.dodge, c.id, v === true) })} aria-label={`${c.name} dodges`} />
              dodges
            </label>
          )}
          {cover && value.hit.has(c.id) && (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              behind cover with
              <Input
                className="h-7 w-16" inputMode="numeric" maxLength={4} placeholder="no" aria-label={`HP of the cover of ${c.name}`}
                value={value.cover.get(c.id) ?? ''} onChange={(e) => onChange({ ...value, cover: new Map(value.cover).set(c.id, e.target.value.trim()) })}
              />
              HP
            </label>
          )}
        </div>
      ))}
    </fieldset>
  );
}
