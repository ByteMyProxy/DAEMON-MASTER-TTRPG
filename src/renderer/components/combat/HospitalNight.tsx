import { Checkbox } from '@/components/ui/checkbox';
import type { HospitalView } from '@shared/rules/services';

/** #623: during a visit a rest can be a night in a hospital bed, which goes on the bill. Shown wherever the character rests. */
export function HospitalNight({ visit, checked, onChange }: { visit: HospitalView | null | undefined; checked: boolean; onChange: (checked: boolean) => void }) {
  if (!visit) return null;
  return (
    <div className="flex items-center gap-2">
      <Checkbox id="hospital-night" checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <label htmlFor="hospital-night" className="text-sm">In a hospital bed (the night goes on the bill)</label>
    </div>
  );
}
