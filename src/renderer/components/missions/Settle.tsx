import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useMissionStore, type Outcome } from '@/state/missionStore';
import { JOB_PAY_MAX } from '@shared/rules/jobs';
import type { MissionView } from '@shared/rules/missions';
import { eb } from './missionLabels';

/** #622: how the job ended, which pays the character. */
export function Settle({ job }: { job: MissionView }) {
  const { writing, complete } = useMissionStore();
  const [typed, setTyped] = useState('');
  const amount = Number(typed || 0);
  const valid = Number.isInteger(amount) && amount >= 0 && amount <= JOB_PAY_MAX;
  const button = (label: string, outcome: Outcome, off: boolean) => (
    <Button size="sm" variant="outline" disabled={writing !== null || off} onClick={() => void complete(job.id, outcome, outcome === 'success' && job.pay !== undefined ? undefined : amount)}>{label}</Button>
  );
  return (
    <section aria-label="How did it end?" className="border-t border-border pt-3 space-y-2">
      <h4 className="text-xs font-semibold text-neon-cyan/80 uppercase tracking-wider">How did it end?</h4>
      <div className="flex flex-wrap items-center gap-2">
        {button(job.pay !== undefined ? `Done, ${eb(job.pay)}` : 'Done, with the pay entered', 'success', job.pay === undefined && (!valid || !typed))}
        {button('Partly done', 'partial', !valid)}
        {button('Failed', 'failure', !valid)}
        <Input value={typed} onChange={(e) => setTyped(e.target.value)} inputMode="numeric" maxLength={7} placeholder="0" aria-label="Pay in eurobucks when it is not the full pay" className="w-24" />
        <span className="text-xs text-text-muted">{job.pay !== undefined ? 'eb if partly done or failed (the GM\'s call)' : 'eb'}</span>
      </div>
      <p className="text-xs text-text-muted">A failed job raises your corpo heat by 1.</p>
    </section>
  );
}
