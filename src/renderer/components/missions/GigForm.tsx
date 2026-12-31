import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useCatalogStore } from '@/state/catalogStore';
import { useMissionStore } from '@/state/missionStore';
import { getEconomy } from '@shared/data/GameDataLoader';
import { DANGER_LABELS, jobPay } from '@shared/rules/jobs';
import { MISSION_LIMITS } from '@shared/rules/missions';
import { DANGER_TIERS, type DangerTier } from '@shared/types/gamedata';
import type { MissionType } from '@shared/types/mission';
import { TYPE_LABELS, eb } from './missionLabels';


/** #24: asks a Fixer (the model) for a gig. What it pays goes by its danger alone (#622). */
export function GigForm() {
  const { writing, generate } = useMissionStore();
  const [type, setType] = useState<MissionType>('datasteal');
  const [danger, setDanger] = useState<DangerTier>('typical');
  const [idea, setIdea] = useState('');
  const snapshot = useCatalogStore((s) => s.snapshotVersion);
  const rows = useMemo(() => getEconomy(), [snapshot]); // eslint-disable-line react-hooks/exhaustive-deps
  const dangerText = (d: DangerTier) => { const pay = jobPay(rows, d); return `${DANGER_LABELS[d]}${pay === undefined ? '' : ` (${eb(pay)})`}`; };

  return (
    <section aria-label="Ask for a gig" className="border border-border p-3 space-y-3">
      <h3 className="text-sm font-semibold text-text">Ask for a gig</h3>
      <div className="flex flex-wrap gap-3">
        <div className="flex-1 min-w-40">
          <span id="gig-type" className="text-xs text-text-muted">Kind of job</span>
          <Select value={type} onValueChange={(v) => setType(v as MissionType)} disabled={writing !== null}>
            <SelectTrigger aria-labelledby="gig-type" className="mt-1"><SelectValue /></SelectTrigger>
            <SelectContent>{(Object.keys(TYPE_LABELS) as MissionType[]).map((t) => <SelectItem key={t} value={t}>{TYPE_LABELS[t]}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="flex-1 min-w-40">
          <span id="gig-danger" className="text-xs text-text-muted">Danger and pay per person</span>
          <Select value={danger} onValueChange={(v) => setDanger(v as DangerTier)} disabled={writing !== null}>
            <SelectTrigger aria-labelledby="gig-danger" className="mt-1"><SelectValue /></SelectTrigger>
            <SelectContent>{DANGER_TIERS.map((d) => <SelectItem key={d} value={d}>{dangerText(d)}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>
      <label htmlFor="gig-idea" className="block text-xs text-text-muted">
        What should it be about? (optional)
        <textarea
          id="gig-idea"
          className="mt-1 w-full border border-border bg-surface px-3 py-2 text-sm text-text"
          rows={2}
          maxLength={MISSION_LIMITS.idea}
          value={idea}
          disabled={writing !== null}
          onChange={(e) => setIdea(e.target.value)}
        />
      </label>
      <div className="flex justify-end">
        <Button size="sm" disabled={writing !== null} onClick={() => { void generate({ type, danger, idea }).then((done) => { if (done) setIdea(''); }); }}>
          {writing === 'gig' ? 'Asking around...' : 'Ask for a gig'}
        </Button>
      </div>
    </section>
  );
}
