import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiClient } from '@/lib/api';
import { characterChanged, readCampaignCharacter } from '@/lib/campaignCharacter';
import { isOtherCampaign } from '@/state/activeCampaign';
import { useCharacterChanges } from '@/state/characterStore';
import { useCombatStore } from '@/state/combatStore';
import { refreshInventoryOf } from '@/state/inventoryStore';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel';
import { DANGER_LABELS, JOB_PAY_MAX, plainText, type JobView } from '@shared/rules/jobs';

const eb = (n: number): string => `${n.toLocaleString()} eb`;
type Outcome = 'success' | 'partial' | 'failure';

/** #622: the jobs under way and how they ended, which pays the character. `children` stands in while there are none. */
export function MissionPayout({ campaignId, children }: { campaignId: string; children: React.ReactNode }) {
  const [jobs, setJobs] = useState<JobView[]>([]);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; failed: boolean } | null>(null);

  // An undo or a restored snapshot can bring a job back, or take one away
  const version = useCharacterChanges((s) => s.version);
  const status = useCombatStore((s) => s.status);
  const asked = useRef(0);
  const load = useCallback(async () => {
    const mine = ++asked.current;
    const now = await apiClient.get<JobView[]>(`/api/missions/active/${campaignId}`).catch(() => null);
    if (now && mine === asked.current && !isOtherCampaign(campaignId)) setJobs(now);
  }, [campaignId]);
  useEffect(() => { void load(); }, [load, version, status]);

  async function finish(job: JobView, outcome: Outcome) {
    const fixed = outcome === 'success' && job.pay !== undefined;
    setBusy(true);
    setNote(null);
    try {
      const { paid } = await apiClient.post<{ paid: number }>(`/api/missions/complete/${campaignId}/${job.id}`, { outcome, ...(fixed ? {} : { pay: Number(typed[job.id] ?? 0) }) });
      setNote({ text: `${plainText(job.name)}: ${paid > 0 ? `${eb(paid)} paid.` : 'nothing paid.'}`, failed: false });
    } catch (err) {
      setNote({ text: err instanceof ApiError ? err.message : 'Could not finish the job', failed: true });
    } finally {
      await load();
      await characterChanged(campaignId).catch(() => undefined);
      await readCampaignCharacter(campaignId).then((c) => refreshInventoryOf(c.characterId)).catch(() => undefined);
      setBusy(false);
    }
  }

  const said = note && <p role={note.failed ? 'alert' : 'status'} className={`px-3 py-2 text-xs ${note.failed ? 'text-danger' : 'text-[#a8c4d4]'}`}>{note.text}</p>;
  if (jobs.length === 0) return <>{said}{children}</>;
  return (
    <ScanPanel>
      <SectionLabel label="Jobs under way" />
      {said}
      {jobs.map((job) => {
        const amount = Number(typed[job.id] || 0);
        const valid = Number.isInteger(amount) && amount >= 0 && amount <= JOB_PAY_MAX;
        const button = (label: string, outcome: Outcome, off: boolean) => (
          <Button size="sm" variant="outline" disabled={busy || off} onClick={() => void finish(job, outcome)} className="h-7 px-3 text-xs rounded-none">{label}</Button>
        );
        return (
          <div key={job.id} role="group" aria-label={plainText(job.name)} className="px-3 py-2 space-y-2 border-t border-[#1a2a3a]">
            <p className="text-sm text-[#a8c4d4]">{plainText(job.name)}</p>
            <p className="text-xs text-[#5a8a9a]">{[job.danger ? DANGER_LABELS[job.danger] : 'No danger tier', job.pay !== undefined ? `pays ${eb(job.pay)} per person` : 'pay agreed at the table', `from ${plainText(job.fixer)}`].join(' · ')}</p>
            <div className="flex flex-wrap items-center gap-2">
              {button(job.pay !== undefined ? `Done, ${eb(job.pay)}` : 'Done, with the pay entered', 'success', job.pay === undefined && (!valid || !typed[job.id]))}
              {button('Partly done', 'partial', !valid)}
              {button('Failed', 'failure', !valid)}
              <Input value={typed[job.id] ?? ''} onChange={(e) => setTyped({ ...typed, [job.id]: e.target.value })} inputMode="numeric" maxLength={7} placeholder="0" aria-label="Pay in eurobucks when it is not the full pay" className="w-24 h-7 text-xs" />
              <span className="text-xs text-[#5a8a9a]">{job.pay !== undefined ? 'eb if partly done or failed (the GM\'s call)' : 'eb'}</span>
            </div>
          </div>
        );
      })}
    </ScanPanel>
  );
}
