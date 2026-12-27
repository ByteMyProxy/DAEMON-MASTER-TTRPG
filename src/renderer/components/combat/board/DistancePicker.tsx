import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { rangeTypes, type RangeChoice, type RangeView } from '@/lib/attackRange';
import type { RangeBand, RangeTableRow } from '@shared/types/gamedata';
import { Chips } from './Chips';

/** #519: how far the target is, in the bands of the weapon's own row of the range table; the DV follows from it. */
export function DistancePicker({ rows, view, choice, lost, onType, onBand, onExact }: {
  rows: readonly RangeTableRow[]; view: RangeView; choice: RangeChoice;
  /** The distance chosen before is not one this weapon reaches. */
  lost: boolean;
  onType: (type: string) => void; onBand: (band: RangeBand) => void; onExact: (exact: string) => void;
}) {
  const near = view.asksExact && view.band ? view.band : undefined;
  return (
    <div className="min-w-0 space-y-2">
      {!view.known && (
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground" id="attack-type-label">Weapon type (range table)</label>
          <Select value={choice.type} onValueChange={onType}>
            <SelectTrigger aria-labelledby="attack-type-label" aria-required="true"><SelectValue placeholder="Choose a type" /></SelectTrigger>
            <SelectContent>{rangeTypes(rows).map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      )}
      {view.row && (
        <Chips
          id="attack-range-label" label="Distance (m/yds)" value={view.band ? choice.band : ''} onChange={(from) => onBand(view.row!.bands.find((b) => String(b.from) === from)!)}
          chips={view.row.bands.map((b) => ({ value: String(b.from), label: `${b.from}–${b.to}`, ...(b.dv === null ? { off: 'too far' } : { sub: `DV ${b.dv}` }) }))}
        />
      )}
      {lost && <p className="text-xs text-warning" role="status">This weapon has no such distance. Choose it again.</p>}
      {near && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs text-muted-foreground" htmlFor="attack-distance">Exact distance ({near.from}–{near.to} m/yds)</label>
          <Input id="attack-distance" className="h-8 w-24" value={choice.exact} inputMode="numeric" maxLength={5} placeholder="not said" onChange={(e) => onExact(e.target.value)} />
        </div>
      )}
    </div>
  );
}
