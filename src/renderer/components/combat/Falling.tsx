// #538 (Core Rulebook PDF p.182): a fall and exposure, on the table's word. The server rolls and decides.
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { apiClient } from '@/lib/api';
import { characterChanged } from '@/lib/campaignCharacter';
import { useCombatStore } from '@/state/combatStore';
import { EXPOSURE_ERRORS, exposedText, type Exposure } from '@shared/combat/exposure';
import { FALL_ERRORS, FALL_MAX, fallText } from '@shared/combat/falling';
import type { FallResult } from '@shared/types/combat';

const said = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

/** `combatantId` on the board, absent outside a fight (the character). `npc`: the app does not know what they carry. */
export function FallForm({ campaignId, name, combatantId, npc = false }: { campaignId: string; name: string; combatantId?: string; npc?: boolean }) {
  const id = useId();
  const [distance, setDistance] = useState('');
  const [on, setOn] = useState({ edge: false, grapple: false, cyberlegs: false, fatal: false });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const fall = async () => {
    const metres = /^\d{1,3}$/.test(distance.trim()) ? Number(distance) : 0;
    if (!on.fatal && (metres < 1 || metres > FALL_MAX)) return setError(FALL_ERRORS.DISTANCE);
    setError('');
    setPending(true);
    const { setLastResult, refreshFight, logFor } = useCombatStore.getState();
    try {
      const result = await apiClient.post<FallResult>('/api/game/fall', {
        campaign_id: campaignId, ...(combatantId === undefined ? {} : { combatant_id: combatantId }), ...(on.fatal ? { fatal: true } : { distance: metres }),
        ...(on.edge ? { edge: true } : {}), ...(on.edge && on.grapple ? { grapple: true } : {}), ...(npc && on.cyberlegs ? { cyberlegs: true } : {}),
      });
      setLastResult(null, fallText(result), campaignId, logFor ?? undefined);
      setDistance('');
    } catch (err) {
      setError(said(err, FALL_ERRORS.FAILED));
    } finally {
      await refreshFight(campaignId);
      setPending(false);
    }
  };
  const box = (key: keyof typeof on, label: string) => (
    <div className="flex items-center gap-2">
      <Checkbox id={`${id}-${key}`} checked={on[key]} onCheckedChange={(v) => setOn((o) => ({ ...o, [key]: v === true }))} />
      <label htmlFor={`${id}-${key}`} className="text-sm">{label}</label>
    </div>
  );
  return (
    <div className="space-y-1" role="group" aria-label={`Fall of ${name}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Input value={distance} disabled={on.fatal} inputMode="numeric" maxLength={3} placeholder="m/yds" aria-label={`Distance ${name} falls in m/yds`} className="w-24" onChange={(e) => setDistance(e.target.value)} />
        <Button size="sm" variant="outline" disabled={pending} onClick={() => void fall()}>Falls</Button>
      </div>
      {box('edge', 'An edge is in reach')}
      {on.edge && box('grapple', npc ? 'Has a Grapple Hand or Grapple Gun' : 'A line catches them (the app knows your own Grapple Hand and Grapple Gun)')}
      {npc && box('cyberlegs', 'Has two Cyberlegs')}
      {box('fatal', 'From a height nobody survives')}
      {error && <p className="text-danger text-sm" role="alert">{error}</p>}
    </div>
  );
}

/** Whether the character is out in the elements: what that costs comes with the days. */
export function ExposureSwitch({ campaignId, exposed }: { campaignId: string; exposed: Exposure | null | undefined }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const change = async () => {
    setError('');
    setPending(true);
    try {
      await apiClient.post('/api/game/exposure', { campaign_id: campaignId, on: !exposed });
      characterChanged(campaignId);
    } catch (err) {
      setError(said(err, EXPOSURE_ERRORS.INVALID));
    } finally {
      await useCombatStore.getState().refreshFight(campaignId);
      setPending(false);
    }
  };
  return (
    <div className="space-y-1">
      <p className={exposed ? 'text-sm text-warning' : 'text-sm text-muted-foreground'} role={exposed ? 'status' : undefined}>
        {exposed ? exposedText(exposed) : 'Extreme cold, heat or the like without the proper gear costs HP at the end of each day and stops natural healing.'}
      </p>
      <Button size="sm" variant={exposed ? 'secondary' : 'outline'} disabled={pending} onClick={() => void change()}>{exposed ? 'In shelter, or geared up' : 'Exposed to the elements'}</Button>
      {error && <p className="text-danger text-sm" role="alert">{error}</p>}
    </div>
  );
}
