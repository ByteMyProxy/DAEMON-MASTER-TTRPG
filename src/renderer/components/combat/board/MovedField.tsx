import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCombatStore } from '@/state/combatStore';
import { INJURY_ERRORS, MOVED_MAX } from '@shared/combat/injuredParts';
import { movingCosts } from '@shared/combat/injuryEffects';
import type { CombatantView } from '@shared/types/combat';

/** #533: how far whoever has the Turn went on foot, asked only when one of their injuries goes by it. The app has no map; the server settles it at End Turn. */
export function MovedField({ campaignId, active }: { campaignId: string; active: CombatantView }) {
  const [text, setText] = useState(active.moved > 0 ? String(active.moved) : '');
  const [error, setError] = useState('');
  const costs = movingCosts(active.critical_injuries);
  if (costs.length === 0 || active.defeated || active.defense_spot !== null || active.can_move === false || active.driving) return null; // #589: a driver is not on foot
  const typed = text.trim();
  const distance = /^\d{1,4}$/.test(typed) ? Number(typed) : typed === '' ? 0 : NaN;
  const save = () => {
    if (!(distance <= MOVED_MAX)) { setError(INJURY_ERRORS.DISTANCE); return; }
    setError('');
    useCombatStore.getState().setMoved(campaignId, active.id, distance).catch((err: unknown) => setError(err instanceof Error ? err.message : 'Failed'));
  };
  return (
    <form className="flex w-full flex-wrap items-center gap-2 text-xs" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <label htmlFor="moved-on-foot" className="text-warning">{active.name} on foot this Turn (m/yds)</label>
      <Input id="moved-on-foot" inputMode="numeric" className="h-8 w-20" value={text} onChange={(e) => setText(e.target.value)} />
      <Button type="submit" size="sm" variant="outline" disabled={distance === active.moved}>Set</Button>
      <span className="text-muted-foreground">{costs.join('; ')}.</span>
      {error && <span className="text-danger" role="alert">{error}</span>}
    </form>
  );
}
