// #539 (Core Rulebook PDF p.182): somebody gets a poison or a drug, on the table's word. The server rolls the check and decides.
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { apiClient } from '@/lib/api';
import { useCombatStore } from '@/state/combatStore';
import { DOSE_ERRORS, DOSE_KINDS, doseText, drugEndText, type Drugged } from '@shared/combat/doses';
import type { DoseResult, DrugEndResult } from '@shared/types/combat';
import { HAZARD_INTENSITIES } from '@shared/types/gamedata';

const CHOICES = DOSE_KINDS.flatMap((kind) => HAZARD_INTENSITIES.map((intensity) => ({ key: `${kind}.${intensity}`, label: `${kind === 'poison' ? 'Poison' : 'Drug'}: ${intensity}`, body: { kind, intensity } })));

/** `combatantId` on the board, absent outside a fight (the character). `drugged`: what is in them now. */
export function DoseForm({ campaignId, name, combatantId, drugged = [] }: { campaignId: string; name: string; combatantId?: string; drugged?: readonly Drugged[] }) {
  const [choice, setChoice] = useState(CHOICES[0].key);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const send = async (path: string, body: object, text: (result: unknown) => string) => {
    setError('');
    setPending(true);
    const { setLastResult, refreshFight, logFor } = useCombatStore.getState();
    try {
      const result = await apiClient.post(`/api/game/${path}`, { campaign_id: campaignId, ...(combatantId === undefined ? {} : { combatant_id: combatantId }), ...body });
      setLastResult(null, text(result), campaignId, logFor ?? undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : DOSE_ERRORS.FAILED);
    } finally {
      await refreshFight(campaignId);
      setPending(false);
    }
  };
  return (
    <div className="space-y-1" role="group" aria-label={`Poisons and drugs of ${name}`}>
      {drugged.map((d) => (
        <div key={d.intensity} className="flex flex-wrap items-center gap-2 text-sm text-warning">
          <span>Drugged: {d.effect}</span>
          <Button size="sm" variant="secondary" disabled={pending} aria-label={`${d.effect}: worn off`} onClick={() => void send('dose/end', { intensity: d.intensity }, (r) => drugEndText((r as DrugEndResult).name, (r as DrugEndResult).ended))}>Worn off</Button>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <Select value={choice} onValueChange={setChoice}>
          <SelectTrigger className="w-44" aria-label={`Poison or drug for ${name}`}><SelectValue /></SelectTrigger>
          <SelectContent>{CHOICES.map((c) => <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>)}</SelectContent>
        </Select>
        <Button size="sm" variant="outline" disabled={pending} onClick={() => void send('dose', CHOICES.find((c) => c.key === choice)!.body, (r) => doseText(r as DoseResult))}>Has to resist it</Button>
      </div>
      {error && <p className="text-danger text-sm" role="alert">{error}</p>}
    </div>
  );
}
