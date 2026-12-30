import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { injurySide } from '@shared/combat/injuredParts';
import { MEDICAL_GRADE_COST, lostPartFoundation, lostPartHasSide, type PartReplacement, type ReplacementPart } from '@shared/data/cyberwareCondition';

interface Props {
  injury: { name: string; side?: unknown };
  value: PartReplacement;
  onChange: (next: PartReplacement) => void;
  /** The hospital's bill covers the part (#623): it cannot be bought. */
  included?: boolean;
}

/** What replaces a lost body part at its Treatment (#316, Core PDF p.110, p.227); nothing for an injury that takes no part. */
export function ReplacementPicker({ injury, value, onChange, included = false }: Props) {
  const foundation = lostPartFoundation(injury.name);
  if (foundation === undefined) return null;
  const sided = lostPartHasSide(foundation) && !injurySide(injury); // #533: a known side is where the part goes
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <Select value={value.part} onValueChange={(v) => onChange({ ...value, part: v as ReplacementPart })}>
          <SelectTrigger aria-label="Replacement part"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="cloned">Cloned part</SelectItem>
            <SelectItem value="medical_grade">Medical-grade cyberware</SelectItem>
          </SelectContent>
        </Select>
        {sided && (
          <Select value={value.side ?? ''} onValueChange={(v) => onChange({ ...value, side: v as 'left' | 'right' })}>
            <SelectTrigger aria-label="Side of the lost part"><SelectValue placeholder="Side" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="left">Left</SelectItem>
              <SelectItem value="right">Right</SelectItem>
            </SelectContent>
          </Select>
        )}
      </div>
      {!included && <div className="flex items-center gap-2">
        <Checkbox id="replacement-bought" checked={value.bought} onCheckedChange={(v) => onChange({ ...value, bought: v === true })} />
        <label htmlFor="replacement-bought" className="text-sm">
          Part bought separately ({MEDICAL_GRADE_COST}eb, paid when the Treatment works)
        </label>
      </div>}
      <p className="text-xs text-muted-foreground">
        A hospital visit includes the part. Medical-grade cyberware works like the lost part: no option slots, no Humanity Loss.
      </p>
    </div>
  );
}
