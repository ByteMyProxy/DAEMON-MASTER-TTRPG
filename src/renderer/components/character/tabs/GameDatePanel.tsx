import { useState } from 'react';
import { ApiError, apiClient } from '@/lib/api';
import { characterChanged, timePassed, useCampaignCharacter } from '@/lib/campaignCharacter';
import { passedText } from '@/lib/livingText';
import { useCampaignStore } from '@/state/campaignStore';
import { refreshInventoryOf } from '@/state/inventoryStore';
import { useGmControlled } from '@/components/character/GmControl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel';
import { dateText, isGameDate } from '@shared/rules/calendar';
import type { PassTimeResult } from '@shared/types/combat';

/** The in-game date of a campaign (#618): shown, moved on by a day or a week, or set. */
export function GameDatePanel({ campaignId, onChanged }: { campaignId: string; onChanged?: () => void | Promise<void> }) {
  const theirs = useCampaignCharacter(campaignId);
  const date = theirs?.gameDate ?? null;
  const active = useCampaignStore((s) => s.activeCampaign?.id) === campaignId;
  const gmPlays = useGmControlled(campaignId);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; failed: boolean } | null>(null);
  const [typed, setTyped] = useState<string | null>(null);

  async function run(act: () => Promise<string>) {
    setBusy(true);
    setNote(null);
    try {
      setNote({ text: await act(), failed: false });
    } catch (err) {
      setNote({ text: err instanceof ApiError ? err.message : 'Could not change the date', failed: true });
    } finally {
      // Also after a refusal: the date may have moved on elsewhere
      await (active ? timePassed(campaignId) : refreshInventoryOf(theirs?.characterId ?? undefined)).catch(() => undefined);
      await characterChanged(campaignId).catch(() => undefined);
      await onChanged?.();
      setBusy(false);
    }
  }
  const pass = (days: number) => run(async () => passedText(await apiClient.post<PassTimeResult>('/api/game/pass-time', { campaign_id: campaignId, hours: days * 24, from: date })));
  const hustle = () => run(async () => passedText(await apiClient.post<PassTimeResult>('/api/game/hustle', { campaign_id: campaignId, from: date })));
  const save = () => run(async () => {
    const { date: now } = await apiClient.put<{ date: string }>('/api/game/date', { campaign_id: campaignId, date: typed });
    setTyped(null);
    return `It is ${dateText(now)}.`;
  });

  return (
    <ScanPanel>
      <SectionLabel label="In-game date" />
      <div className="px-3 py-2 space-y-2">
        <p className="text-sm text-[#a8c4d4]">{date ? dateText(date) : '—'}</p>
        {date && (typed === null
          ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void pass(1)} className="h-7 px-3 text-xs rounded-none">1 day passes</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void pass(7)} className="h-7 px-3 text-xs rounded-none">1 week passes</Button>
              {theirs?.characterId && <Button size="sm" variant="outline" disabled={busy || gmPlays} onClick={() => void hustle()} className="h-7 px-3 text-xs rounded-none">Hustle for a week</Button>}
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setTyped(date)} className="h-7 px-3 text-xs rounded-none">Set the date</Button>
            </div>
          )
          : (
            <div className="flex flex-wrap items-center gap-2">
              <Input value={typed} onChange={(e) => setTyped(e.target.value)} maxLength={10} placeholder="YYYY-MM-DD" aria-label="In-game date, YYYY-MM-DD" className="w-36 h-7 text-xs" />
              <Button size="sm" variant="outline" disabled={busy || !isGameDate(typed)} onClick={() => void save()} className="h-7 px-3 text-xs rounded-none">Save</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setTyped(null)} className="h-7 px-3 text-xs rounded-none">Cancel</Button>
              <p className="w-full text-xs text-[#5a8a9a]">No time passes, and what is paid stays paid.</p>
            </div>
          ))}
        <p className="text-xs text-[#5a8a9a]">Rent and Lifestyle are due on the 1st. Passing time alone does not heal; a rest does, and moves the date by a day. A week of hustling pays by a d6 on the table of the Role, and leaves no time for repairs.</p>
        {note && <p role={note.failed ? 'alert' : 'status'} className={`text-xs ${note.failed ? 'text-danger' : 'text-[#a8c4d4]'}`}>{note.text}</p>}
      </div>
    </ScanPanel>
  );
}
