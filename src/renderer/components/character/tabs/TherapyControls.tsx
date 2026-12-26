import { useState } from 'react';
import { CatalogNotice } from '@/components/catalog/CatalogNotice';
import { catalogAvailability } from '@/components/catalog/catalogAvailability';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useCatalogStore } from '@/state/catalogStore';
import { getMedicalServices } from '@shared/data/GameDataLoader';
import { THERAPY_ERRORS, THERAPY_LABELS, therapyRow } from '@shared/rules/therapy';
import type { TherapyBy, TherapyOrder } from '@shared/rules/therapy';
import { THERAPY_KINDS } from '@shared/types/gamedata';
import type { TherapyKind } from '@shared/types/gamedata';
import { therapyAvailability, therapyOfferLine } from './humanityView';

interface TherapyControlsProps {
  /** Drugs the character is addicted to, as noted on the sheet. */
  addictions: readonly string[];
  balance: number | null;
  current: number;
  max: number;
  /** A week passes with it; without a campaign nothing keeps time. */
  inCampaign: boolean;
  disabled: boolean;
  /** Resolves when the request is over; a refusal is shown by the caller. */
  onTherapy: (order: TherapyOrder) => Promise<void>;
}

const wholeIn = (text: string, min: number, max: number): number | null => {
  const n = Number(text.trim());
  return text.trim() !== '' && Number.isInteger(n) && n >= min && n <= max ? n : null;
};

/** Therapy at a clinic, or by another Medtech who rolls for it (#556). */
export function TherapyControls({ addictions, balance, current, max, inCampaign, disabled, onTherapy }: TherapyControlsProps) {
  const [by, setBy] = useState<TherapyBy>('clinic');
  const [tech, setTech] = useState('');
  const [level, setLevel] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<TherapyKind | null>(null);
  const status = useCatalogStore((s) => s.status);
  const version = useCatalogStore((s) => s.snapshotVersion); // read again after an import
  const rows = getMedicalServices();
  const offers = THERAPY_KINDS.flatMap((kind) => therapyRow(rows, kind) ?? []);
  if (offers.length === 0) return <CatalogNotice availability={catalogAvailability(status, version, offers)} label="therapy" />;

  const addiction = addictions.find((a) => a === picked) ?? addictions[0];
  const medtech = by === 'medtech' ? { tech: wholeIn(tech, 1, 20), level: wholeIn(level, 1, 10) } : null;
  const unready = medtech !== null && (medtech.tech === null || medtech.level === null);
  const chosen = offers.find((o) => o.therapy === confirm);

  const go = async () => {
    if (!chosen || unready) return;
    await onTherapy({
      kind: chosen.therapy, by,
      ...(medtech ? { tech: medtech.tech!, skill_level: medtech.level! } : {}),
      ...(chosen.therapy === 'addiction' ? { addiction } : {}),
    });
    setConfirm(null);
  };

  return (
    <div className="pt-2 border-t border-border space-y-2">
      <Select value={by} onValueChange={(v) => { setBy(v as TherapyBy); setConfirm(null); }}>
        <SelectTrigger aria-label="Who gives the therapy"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="clinic">Therapy at a clinic</SelectItem>
          <SelectItem value="medtech">Therapy by another Medtech</SelectItem>
        </SelectContent>
      </Select>
      {medtech && (
        <div className="flex gap-2">
          <Input value={tech} onChange={(e) => setTech(e.target.value)} placeholder="TECH" aria-label="Medtech's TECH" className="w-24" />
          <Input value={level} onChange={(e) => setLevel(e.target.value)} placeholder="Medical Tech level" aria-label="Medtech's Medical Tech level" className="flex-1" />
        </div>
      )}
      {addictions.length > 1 && (
        <Select value={addiction} onValueChange={setPicked}>
          <SelectTrigger aria-label="Addiction to treat"><SelectValue /></SelectTrigger>
          <SelectContent>
            {addictions.map((a) => <SelectItem key={a} value={a}>{a}</SelectItem>)}
          </SelectContent>
        </Select>
      )}
      <ul className="space-y-1">
        {offers.map((row) => {
          const reason = therapyAvailability(row, by, { balance, current, max, addiction })
            ?? (unready ? THERAPY_ERRORS.MEDTECH : null);
          return (
            <li key={row.therapy} className="flex flex-wrap items-center gap-2 text-xs text-text">
              <span className="flex-1">
                {therapyOfferLine(row, by)}
                {reason && <span className="block text-text-muted">{reason}</span>}
              </span>
              <Button size="sm" variant="outline" disabled={disabled || reason !== null || confirm !== null} aria-label={`Start therapy: ${THERAPY_LABELS[row.therapy]}`} onClick={() => setConfirm(row.therapy)}>Start</Button>
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-text-muted">
        {inCampaign
          ? 'Therapy takes a week. The character’s own repairs and cyberdeck work stand still in that time.'
          : 'Therapy takes a week. No time is tracked for a character outside a campaign: a year clean starts to count in the next one.'}
      </p>
      {chosen && (
        <div className="flex flex-wrap items-center gap-2 border border-warning/50 px-2 py-1.5 text-xs text-warning">
          <span className="flex-1">
            {`${THERAPY_LABELS[chosen.therapy]}${chosen.therapy === 'addiction' ? ` (${addiction})` : ''}: pay ${(by === 'clinic' ? chosen.cost : chosen.materials).toLocaleString('en-US')}eb${inCampaign ? ' and let a week pass' : ''}?`}
            {medtech && ' If the check fails, the money and the week are lost.'}
          </span>
          <Button size="sm" disabled={disabled || unready} onClick={() => void go()}>{disabled ? 'Working…' : 'Confirm'}</Button>
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => setConfirm(null)}>Cancel</Button>
        </div>
      )}
    </div>
  );
}
