import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { DamageTarget } from '@/lib/damageText';
import { ATTACK_KIND_LABELS } from '@/pages/combatHelpers';
import { ATTACK_KINDS, type AttackKind } from '@shared/combat/rules';

/** Location choice of a typed damage amount (Damage tab, details of a combatant). */
export function DamageTargetSelect({ value, onChange, label, disabled, vehicle }: {
  value: DamageTarget; onChange: (v: DamageTarget) => void; label: string; disabled?: boolean; /** #590: it has a weak point and no head. */ vehicle?: boolean;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as DamageTarget)} disabled={disabled}>
      <SelectTrigger className="w-44" aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="body">Body</SelectItem>
        {vehicle ? <SelectItem value="weak_point">Weak point (aimed, x2 after SP)</SelectItem> : <SelectItem value="head">Head (aimed, x2 after SP)</SelectItem>}
        <SelectItem value="direct">Direct (ignores armor)</SelectItem>
      </SelectContent>
    </Select>
  );
}

export function AttackKindSelect({ value, onChange, label, disabled }: {
  value: AttackKind; onChange: (v: AttackKind) => void; label: string; disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as AttackKind)} disabled={disabled}>
      <SelectTrigger className="w-32" aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent>
        {ATTACK_KINDS.map((k) => <SelectItem key={k} value={k}>{ATTACK_KIND_LABELS[k]}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
