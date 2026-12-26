import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useCatalogStore } from '@/state/catalogStore';
import { getMedicalServices } from '@shared/data/GameDataLoader';
import { SCULPT_CHANGE_MAX, SCULPT_ERRORS, SCULPT_LABELS, sculptOrderProblem, sculptPrice, sculptRow } from '@shared/rules/bodysculpt';
import type { SculptBy, SculptOrder } from '@shared/rules/bodysculpt';
import { SCULPT_TYPES, type SculptType } from '@shared/types/gamedata';
import { sculptOfferLine } from './humanityView';

interface BodysculptControlsProps {
  balance: number | null;
  /** Hours pass with it; without a campaign nothing keeps time. */
  inCampaign: boolean;
  disabled: boolean;
  /** Resolves to whether it went through; a refusal is shown by the caller. */
  onSculpt: (order: SculptOrder) => Promise<boolean>;
}

const whole = (text: string): number | undefined => (/^\d{1,2}$/.test(text.trim()) ? Number(text.trim()) : undefined);

/** Bodysculpting at a clinic or by another Medtech (#557, Core PDF p.227). Nothing is shown without the book's prices. */
export function BodysculptControls({ balance, inCampaign, disabled, onSculpt }: BodysculptControlsProps) {
  const [type, setType] = useState<SculptType>('standard');
  const [by, setBy] = useState<SculptBy>('bought');
  const [tech, setTech] = useState('');
  const [level, setLevel] = useState('');
  const [therapeutic, setTherapeutic] = useState(false);
  const [change, setChange] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [working, setWorking] = useState(false);
  useCatalogStore((s) => s.snapshotVersion); // read again after an import
  const rows = getMedicalServices();
  const row = sculptRow(rows, type);
  const offered = SCULPT_TYPES.filter((t) => sculptRow(rows, t) !== undefined);
  if (offered.length === 0) return null; // the therapy controls above say what is missing

  const order: SculptOrder = {
    type, by, change,
    ...(by === 'medtech' ? { tech: whole(tech), skill_level: whole(level) } : {}),
    ...(type === 'exotic' && therapeutic ? { therapeutic: true } : {}),
  };
  const price = row ? sculptPrice(row, by) : 0;
  const reason = !row ? SCULPT_ERRORS.NO_TABLE
    : balance === null ? 'Balance not loaded'
    : balance < price ? SCULPT_ERRORS.FUNDS
    : sculptOrderProblem(order);

  const go = async () => {
    setWorking(true);
    const done = await onSculpt(order);
    setWorking(false);
    setConfirm(false);
    if (done) setChange('');
  };

  return (
    <div className="pt-2 border-t border-border space-y-2 text-xs">
      <div className="flex flex-wrap gap-2">
        <div className="flex-1 min-w-40">
          <Select value={type} onValueChange={(v) => { setType(v as SculptType); setConfirm(false); }}>
            <SelectTrigger aria-label="Kind of Bodysculpting"><SelectValue /></SelectTrigger>
            <SelectContent>{SCULPT_TYPES.map((t) => <SelectItem key={t} value={t}>{SCULPT_LABELS[t]}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="flex-1 min-w-40">
          <Select value={by} onValueChange={(v) => { setBy(v as SculptBy); setConfirm(false); }}>
            <SelectTrigger aria-label="Who does the Bodysculpting"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="bought">At a clinic or hospital</SelectItem>
              <SelectItem value="medtech">By another Medtech</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      {by === 'medtech' && (
        <div className="flex gap-2">
          <Input value={tech} onChange={(e) => setTech(e.target.value)} placeholder="TECH" aria-label="Surgeon's TECH" className="w-24" />
          <Input value={level} onChange={(e) => setLevel(e.target.value)} placeholder="Surgery level" aria-label="Surgeon's Surgery level" className="flex-1" />
        </div>
      )}
      <Input value={change} maxLength={SCULPT_CHANGE_MAX} onChange={(e) => setChange(e.target.value)} placeholder="What it changes" aria-label="What the Bodysculpting changes" />
      {type === 'exotic' && (
        <label className="flex items-center gap-2">
          <Checkbox checked={therapeutic} onCheckedChange={(v) => setTherapeutic(v === true)} />
          Therapeutic: no Humanity Loss
        </label>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex-1">
          {row && sculptOfferLine(row, by, therapeutic)}
          {reason && <span className="block text-text-muted">{reason}</span>}
        </span>
        {!confirm && <Button size="sm" variant="outline" disabled={disabled || reason !== null} aria-label={`Start ${SCULPT_LABELS[type]}`} onClick={() => setConfirm(true)}>Start</Button>}
      </div>
      {confirm && (
        <div className="flex flex-wrap items-center gap-2 border border-warning/50 px-2 py-1.5 text-warning">
          <span className="flex-1">
            {`${SCULPT_LABELS[type]}: pay ${price.toLocaleString('en-US')}eb${inCampaign ? ' and let the hours pass' : ''}?`}
            {by === 'medtech' && ' If the check fails, the materials are lost.'}
          </span>
          <Button size="sm" disabled={disabled || reason !== null} onClick={() => void go()}>{working ? 'Working…' : 'Confirm'}</Button>
          <Button size="sm" variant="outline" disabled={working} onClick={() => setConfirm(false)}>Cancel</Button>
        </div>
      )}
    </div>
  );
}
