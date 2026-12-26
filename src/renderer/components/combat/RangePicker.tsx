import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { bandLabel, rangeTypes, type RangeChoice, type RangeView } from '@/lib/attackRange';
import type { RangeTableRow } from '@shared/types/gamedata';

interface RangePickerProps {
  rows: readonly RangeTableRow[];
  view: RangeView;
  choice: RangeChoice;
  onChange: (choice: RangeChoice) => void;
}

/** #519: how far the target is, in the bands of the weapon's own row of the range table; the DV follows from it. */
export function RangePicker({ rows, view, choice, onChange }: RangePickerProps) {
  const near = view.asksExact && view.band ? view.band : undefined;
  return (
    <>
      {!view.known && (
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground" id="attack-type-label">Weapon type (range table)</label>
          <Select value={choice.type} onValueChange={(type) => onChange({ type, band: '', exact: '' })}>
            <SelectTrigger aria-labelledby="attack-type-label" aria-required="true">
              <SelectValue placeholder="Choose a type" />
            </SelectTrigger>
            <SelectContent>
              {rangeTypes(rows).map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      )}
      <div className="space-y-1">
        <label className="text-xs text-muted-foreground" id="attack-range-label">Range</label>
        <Select value={view.band ? choice.band : ''} onValueChange={(band) => onChange({ ...choice, band, exact: '' })} disabled={!view.row}>
          <SelectTrigger aria-labelledby="attack-range-label" aria-required="true">
            <SelectValue placeholder="Choose the range" />
          </SelectTrigger>
          <SelectContent>
            {(view.row?.bands ?? []).map((b) => (
              <SelectItem key={b.from} value={String(b.from)} disabled={b.dv === null}>{bandLabel(b)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {near && (
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground" htmlFor="attack-distance">Exact distance ({near.from}–{near.to} m/yds)</label>
          <Input
            id="attack-distance" value={choice.exact} inputMode="numeric" maxLength={5} placeholder="not said"
            onChange={(e) => onChange({ ...choice, exact: e.target.value })}
          />
        </div>
      )}
    </>
  );
}
