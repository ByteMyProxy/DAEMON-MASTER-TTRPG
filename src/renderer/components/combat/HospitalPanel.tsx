import { useMemo, useState } from 'react';
import { ReplacementPicker } from '@/components/combat/ReplacementPicker';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { apiClient } from '@/lib/api';
import { characterChanged, timePassed } from '@/lib/campaignCharacter';
import { eventLines } from '@/lib/livingText';
import { INCLUDED_CLONE, replacedText, replacementBody, stabilizeDvFor, treatableChoices, treatableInjury } from '@/pages/combatHelpers';
import { useCatalogStore } from '@/state/catalogStore';
import { injurySide } from '@shared/combat/injuredParts';
import type { PartReplacement } from '@shared/data/cyberwareCondition';
import { getEconomy } from '@shared/data/GameDataLoader';
import { livingEventText } from '@shared/rules/livingEvents';
import { HOSPITAL_TREATMENT_HOURS, hospitalBill, type HospitalCareResult, type HospitalCheckout } from '@shared/rules/services';
import type { CombatStatus } from '@shared/types/combat';

/** #623: hospital care (Core PDF p.226): it works without a roll, and one bill by the hardest treatment ends the visit. */
export function HospitalPanel({ campaignId, status, inFight }: { campaignId: string; status: CombatStatus | null; inFight: boolean }) {
  const snapshot = useCatalogStore((s) => s.snapshotVersion);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the snapshot invalidates the catalog read
  const priced = useMemo(() => hospitalBill(getEconomy(), { dv: 1, nights: 0 }), [snapshot]);
  const [selected, setSelected] = useState('');
  const [cybertech, setCybertech] = useState(false);
  const [replacement, setReplacement] = useState<PartReplacement>(INCLUDED_CLONE);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; failed: boolean } | null>(null);
  if (!status) return null;
  if (!status.inventory_character_id) return <p className="text-sm text-muted-foreground">Assign a character to this campaign first.</p>;
  if (typeof priced === 'string') return <p className="text-sm text-muted-foreground">{priced}.</p>;

  const injuries = status.critical_injuries;
  const choices = treatableChoices(injuries);
  const injury = treatableInjury(injuries, selected, 'treatment');
  const wounded = stabilizeDvFor(status.hp.current, status.hp.max) !== null;
  const visit = status.hospital;
  const off = busy || inFight;

  async function run(act: () => Promise<string>) {
    setBusy(true);
    setNote(null);
    try {
      setNote({ text: await act(), failed: false });
    } catch (err) {
      setNote({ text: err instanceof Error ? err.message : 'Failed', failed: true });
    } finally {
      await Promise.all([timePassed(campaignId), characterChanged(campaignId)]).catch(() => undefined);
      setBusy(false);
    }
  }
  const stabilize = () => run(async () => {
    await apiClient.post('/api/game/hospital', { campaign_id: campaignId, care: 'stabilize' });
    return 'Stabilized.';
  });
  const treat = () => run(async () => {
    if (!injury) return '';
    const part = replacementBody(injury, 'treatment', cybertech, { ...replacement, bought: false });
    const done = await apiClient.post<HospitalCareResult>('/api/game/hospital', {
      campaign_id: campaignId, care: 'treat', injury_name: injury.name, body_part: injury.body_part, ...(injurySide(injury) ? { side: injurySide(injury) } : {}),
      ...(cybertech ? { cybertech: true } : {}), ...(part ? { replacement: part } : {}),
    });
    setSelected('');
    setCybertech(false);
    setReplacement(INCLUDED_CLONE);
    return [`${done.care} treated${done.injury ? replacedText(done.injury) : ''}, ${HOSPITAL_TREATMENT_HOURS} hours later.`, ...eventLines(done.living ?? [])].join(' ');
  });
  const checkout = () => run(async () => livingEventText((await apiClient.post<HospitalCheckout>('/api/game/hospital/checkout', { campaign_id: campaignId })).event));

  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        The staff needs no roll. A Treatment takes {HOSPITAL_TREATMENT_HOURS} hours. The bill at the end counts only the hardest treatment of the visit, and every night in a bed: say so when the character rests.
      </p>
      {inFight && <p className="text-sm text-warning" role="status">Not during a fight.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" disabled={off || !wounded || status.stabilized} onClick={() => void stabilize()}>Stabilize</Button>
        {(!wounded || status.stabilized) && <span className="text-xs text-muted-foreground">{wounded ? 'Stabilized already' : 'Not wounded'}</span>}
      </div>
      {choices.length === 0 ? <p className="text-sm text-muted-foreground">No untreated injuries.</p> : (
        <div className="space-y-2">
          <select
            aria-label="Injury for the hospital" className="w-full border border-border bg-surface px-3 py-2 text-sm text-text" value={injury ? selected : ''} disabled={off}
            onChange={(e) => { setSelected(e.target.value); setReplacement(INCLUDED_CLONE); }}
          >
            <option value="">Select injury</option>
            {choices.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </select>
          {injury && (
            <>
              <div className="flex items-center gap-2">
                <Checkbox id="hospital-cybertech" checked={cybertech} onCheckedChange={(v) => setCybertech(v === true)} />
                <label htmlFor="hospital-cybertech" className="text-sm">Injured body part is cyberware</label>
              </div>
              {!cybertech && <ReplacementPicker injury={injury} value={replacement} onChange={setReplacement} included />}
              <Button size="sm" disabled={off} onClick={() => void treat()}>Treat ({HOSPITAL_TREATMENT_HOURS} hours)</Button>
            </>
          )}
        </div>
      )}
      {visit && (
        <div className="border border-border px-3 py-2 space-y-2 text-sm">
          <p className="break-words">In the hospital: {visit.treated.join(', ')}{visit.nights > 0 ? `; ${visit.nights} ${visit.nights === 1 ? 'night' : 'nights'} in bed` : ''}</p>
          <Button size="sm" disabled={off || visit.bill === null} onClick={() => void checkout()}>
            {visit.bill ? `Check out and pay ${visit.bill.eb.toLocaleString()} eb` : 'The bill is not in the catalog'}
          </Button>
          <p className="text-xs text-muted-foreground">What the money does not cover is due when the next month begins.</p>
        </div>
      )}
      {note && note.text !== '' && <p role={note.failed ? 'alert' : 'status'} className={`text-sm break-words ${note.failed ? 'text-danger' : 'text-neon-green'}`}>{note.text}</p>}
    </div>
  );
}
