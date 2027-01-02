import { hasRole } from '@shared/rules/roleRanks';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useCatalogStore } from '@/state/catalogStore';
import { getMedicalServices } from '@shared/data/GameDataLoader';
import { installOrderProblem, installRow, surgeonProblem, SURGERY_ERRORS, type SurgeryMethod, type SurgeryOrder } from '@shared/rules/surgery';
import type { InstallVenue } from '@shared/types/gamedata';
import { surgeryOfferLine } from './tabs/humanityView';

interface SurgeonPickerProps {
  /** `install`: into the character's own body, a hospital does it too. `harvest`: out of a corpse. */
  what: 'install' | 'harvest';
  venue: InstallVenue | null;
  /** The sheet, for its Role and rank. */
  character: { role?: unknown; role_ability_rank?: unknown; role_ranks?: unknown } | null;
  /** Eurobucks for the hospital; null while they are not read. */
  balance?: number | null;
  /** Hours pass with it; without a campaign nothing keeps time. */
  inCampaign: boolean;
  disabled: boolean;
  go: string;
  onGo: (order: SurgeryOrder) => void;
  onCancel: () => void;
}

const METHOD_LABELS: Readonly<Record<SurgeryMethod, string>> = { hospital: 'A hospital', medtech: 'Another Medtech', self: 'Your own hands' };
const whole = (text: string): number | undefined => (/^\d{1,2}$/.test(text.trim()) ? Number(text.trim()) : undefined);

/** Who does the surgery (#558, Core PDF p.111, p.227), under the rules the server applies. */
export function SurgeonPicker({ what, venue, character, balance = null, inCampaign, disabled, go, onGo, onCancel }: SurgeonPickerProps) {
  const methods: SurgeryMethod[] = [...(what === 'install' ? ['hospital' as const] : []), 'medtech', ...(hasRole(character, 'Medtech') ? ['self' as const] : [])];
  const [method, setMethod] = useState<SurgeryMethod>(methods[0]);
  const [tech, setTech] = useState('');
  const [level, setLevel] = useState('');
  useCatalogStore((s) => s.snapshotVersion); // read again after an import
  const row = venue ? installRow(getMedicalServices(), venue) : undefined;
  const order: SurgeryOrder = {
    method, ...(method === 'medtech' ? { tech: whole(tech) } : {}), ...(method === 'hospital' ? {} : { skill_level: whole(level) }),
  };
  const reason = !venue ? SURGERY_ERRORS.NO_VENUE
    : !row ? SURGERY_ERRORS.NO_TABLE
    : method === 'hospital' && balance === null ? 'Balance not loaded'
    : method === 'hospital' && (balance ?? 0) < row.cost ? SURGERY_ERRORS.FUNDS
    : what === 'install' ? installOrderProblem(order, venue, character) : surgeonProblem(order, character);

  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap gap-2">
        <div className="flex-1 min-w-40">
          <Select value={method} onValueChange={(v) => setMethod(v as SurgeryMethod)}>
            <SelectTrigger aria-label="Who operates"><SelectValue /></SelectTrigger>
            <SelectContent>{methods.map((m) => <SelectItem key={m} value={m}>{METHOD_LABELS[m]}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        {method === 'medtech' && <Input value={tech} onChange={(e) => setTech(e.target.value)} placeholder="TECH" aria-label="Surgeon's TECH" className="w-24" />}
        {method !== 'hospital' && <Input value={level} onChange={(e) => setLevel(e.target.value)} placeholder="Surgery" aria-label="Surgeon's Surgery level" className="w-32" />}
      </div>
      <p>
        {row && surgeryOfferLine(row, method, inCampaign)}
        {reason && <span className="block text-text-muted">{reason}</span>}
      </p>
      <div className="flex gap-2">
        <Button size="sm" disabled={disabled || reason !== null} onClick={() => onGo(order)}>{go}</Button>
        <Button size="sm" variant="outline" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
