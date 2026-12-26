import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ammoText } from '@/pages/combatHelpers';
import { suppressedText, suppressionRollText } from '@/lib/fireModes';
import { useCombatStore } from '@/state/combatStore';
import type { SuppressionResult } from '@shared/types/combat';

/** #523: what Suppressive Fire did: one roll, and everybody's own against it. For somebody without a known WILL the GM decides here. */
export function SuppressionOutcome({ campaignId, result }: { campaignId: string; result: SuppressionResult }) {
  const setCover = useCombatStore((s) => s.setCover);
  const combatants = useCombatStore((s) => s.encounter?.combatants);
  const [error, setError] = useState('');
  const [settled, setSettled] = useState<{ of: SuppressionResult; ids: readonly string[] }>({ of: result, ids: [] }); // answered for this result: not asked again
  const answered = settled.of === result ? settled.ids : [];
  const keepDown = (id: string) => {
    setError('');
    setCover(campaignId, id, true).then(() => setSettled((s) => ({ of: result, ids: [...(s.of === result ? s.ids : []), id] }))).catch((err: unknown) => setError(err instanceof Error ? err.message : 'Not saved'));
  };
  const ammo = ammoText({ ammo: result.ammo });
  return (
    <div className="rounded border border-border p-3 space-y-1 text-sm font-mono bg-surface/30" aria-live="polite">
      <div className="font-semibold">{suppressionRollText(result)}</div>
      {result.targets.map((t) => (
        <div key={t.target_id} className="flex flex-wrap items-center gap-2">
          <span>{suppressedText(t)}</span>
          {t.open && !answered.includes(t.target_id) && combatants?.some((c) => c.id === t.target_id && !c.must_take_cover) && (
            <Button size="sm" variant="outline" onClick={() => keepDown(t.target_id)} aria-label={`${t.name} has to take cover`}>Has to take cover</Button>
          )}
        </div>
      ))}
      {ammo && <div>{ammo}</div>}
      {error && <p className="text-danger" role="alert">{error}</p>}
    </div>
  );
}
