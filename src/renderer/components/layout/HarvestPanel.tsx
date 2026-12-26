import { useEffect, useRef, useState } from 'react';
import { apiClient } from '@/lib/api';
import { characterChanged, timePassed, useCampaignCharacter } from '@/lib/campaignCharacter';
import { useCyberwareLookup } from '@/hooks/useCyberwareLookup';
import { useCombatStore } from '@/state/combatStore';
import { getCyberware } from '@shared/data/GameDataLoader';
import { comesOffFree, HARVEST_ERRORS, type HarvestPiece } from '@shared/rules/harvest';
import { venueOf, type SurgeryOrder } from '@shared/rules/surgery';
import type { HarvestResult } from '@shared/types/humanity';
import { useGmControlled } from '../character/GmControl';
import { SurgeonPicker } from '../character/SurgeonPicker';
import { findCatalogByName } from '../character/create/compliance';
import { harvestResultLine } from '../character/tabs/humanityView';

const BUTTON = 'px-3 py-1.5 text-xs border border-neon-cyan/50 text-neon-cyan hover:bg-neon-cyan/10 transition-colors font-mono disabled:opacity-50 disabled:cursor-not-allowed';

/** #558: the cyberware in the body the GM's newest message offers. The player takes a piece, the server reads the message and rolls. */
export function HarvestPanel({ campaignId, messageId, pieces, newest }: { campaignId: string; messageId: string; pieces: HarvestPiece[]; newest: boolean }) {
  // Before the status is read nobody knows what was taken; the server decides anyway
  const known = useCombatStore((s) => s.statusFor === campaignId && s.status !== null);
  const record = useCombatStore((s) => (s.statusFor === campaignId && s.status?.harvest?.message_id === messageId ? s.status.harvest : null));
  const gmControlled = useGmControlled(campaignId);
  const character = useCampaignCharacter(campaignId)?.character ?? null;
  const lookup = useCyberwareLookup();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // A restored snapshot can bring a piece back into the body: what the dice said about it is then void
  const count = record?.taken.length ?? 0;
  const before = useRef(count);
  useEffect(() => {
    if (known && count < before.current) setDone(null);
    if (known) before.current = count;
  }, [known, count]);

  const take = async (index: number, order?: SurgeryOrder) => {
    setBusy(true);
    setError(null);
    try {
      const { method, ...numbers } = order ?? {};
      const result = await apiClient.post<HarvestResult>('/api/game/harvest', {
        campaign_id: campaignId, message_id: messageId, index, ...(method ? { by: method, ...numbers } : {}),
      });
      setDone(harvestResultLine(result));
      setOpen(null);
      await Promise.all([characterChanged(campaignId), timePassed(campaignId)]).catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Harvest failed');
    } finally {
      setBusy(false);
    }
  };

  const offers = newest && known;
  if (!offers && count === 0 && !done) return null;
  return (
    <div className="mt-2 space-y-2 border border-border px-3 py-2 text-xs font-mono">
      <p className="text-text-muted">Cyberware in the body</p>
      <ul className="space-y-2">
        {pieces.map((piece, index) => {
          const taken = record?.taken.find((t) => t.index === index);
          const row = findCatalogByName(getCyberware(), piece.name);
          const free = comesOffFree(piece, lookup);
          return (
            <li key={index} className="space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <span className="flex-1 min-w-32 break-words">{piece.name}{piece.quick_change ? ' (Quick Change Mount)' : ''}</span>
                {taken ? <span className="text-text-muted">{taken.success ? 'Taken' : 'Destroyed'}</span>
                  : !offers ? null
                  : !row ? <span className="text-text-muted">{HARVEST_ERRORS.UNKNOWN}</span>
                  : (
                    <button
                      type="button" className={BUTTON} disabled={busy || gmControlled} aria-label={`Take ${piece.name}`}
                      aria-expanded={free ? undefined : open === index}
                      onClick={() => (free ? void take(index) : setOpen(open === index ? null : index))}
                    >
                      {free ? 'Take (Action)' : 'Take out…'}
                    </button>
                  )}
              </div>
              {offers && !taken && open === index && row && (
                <SurgeonPicker
                  what="harvest" venue={venueOf(row, null)} character={character} inCampaign disabled={busy || gmControlled}
                  go={busy ? 'Working…' : 'Operate'} onGo={(order) => void take(index, order)} onCancel={() => setOpen(null)}
                />
              )}
            </li>
          );
        })}
      </ul>
      {done && <p role="status" className="text-neon-cyan">{done}</p>}
      {error && <p role="alert" className="text-red-400">{error}</p>}
    </div>
  );
}
