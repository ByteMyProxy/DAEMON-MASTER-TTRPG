import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { AreaTargets } from '@/components/combat/AreaTargets';
import { apiClient } from '@/lib/api';
import { areaLogText, areaTargets, coverProblem, NOBODY, type AreaPick } from '@/lib/fireModes';
import { canAvoid } from '@/pages/combatHelpers';
import { isOtherCampaign } from '@/state/activeCampaign';
import { useCombatStore } from '@/state/combatStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { BLAST_AREA } from '@shared/combat/blast';
import type { AreaAttackResult, EncounterView } from '@shared/types/combat';

interface PlaceBlastProps {
  campaignId: string;
  encounter: EncounterView | null;
  onPlaced: () => Promise<void>;
}

/** #524: a blast that missed goes off where the GM says (Core PDF p.175); who is there is entered here. */
export function PlaceBlast({ campaignId, encounter, onPlaced }: PlaceBlastProps) {
  const setLastResult = useCombatStore((s) => s.setLastResult);
  const defenses = useNetrunningStore((s) => s.defenses);
  const own = useCombatStore((s) => (s.statusFor === campaignId ? s.status : null));
  const [area, setArea] = useState<{ of: string; pick: AreaPick }>({ of: '', pick: NOBODY });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const blast = encounter?.blast ?? null;
  if (!encounter || !blast) return null;

  const unseen = blast.unseen ?? []; // #528: they did not sense it coming
  const live = encounter.combatants.filter((c) => !c.defeated).map((c) => (unseen.includes(c.id) ? { ...c, shield: null } : c))
    .map((c) => (c.steered_by && unseen.includes(c.steered_by.id) ? { ...c, steered_by: undefined } : c)); // #595: nor does their driver swerve then
  const pick = area.of === blast.id ? area.pick : NOBODY;
  const canDodge = (c: (typeof live)[number]) => canAvoid(c, encounter.combatants.find((a) => a.id === blast.attacker_id), unseen.includes(c.id), live, defenses, own);
  const problem = coverProblem(pick, live);
  const targets = areaTargets(pick, live, canDodge);
  const place = async () => {
    if (problem) return;
    setBusy(true);
    setError('');
    let refused = '';
    try {
      const result = await apiClient.post<AreaAttackResult>(`/api/game/encounter/${campaignId}/blast`, { blast_id: blast.id, targets });
      setLastResult(result, areaLogText(blast.attacker, blast.weapon, result), campaignId, encounter.id);
    } catch (err) {
      refused = err instanceof Error ? err.message : 'Not saved';
    } finally {
      await onPlaced().catch(() => undefined);
      // Settled meanwhile (another tab): this form is gone, so the board says it, where it can be dismissed
      if (refused && useCombatStore.getState().encounter?.blast?.id === blast.id) setError(refused);
      else if (refused && !isOtherCampaign(campaignId)) useCombatStore.setState({ error: refused });
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <h3 className="font-semibold">A blast is still to go off</h3>
        <p className="text-sm text-muted-foreground">
          {blast.attacker} missed with {blast.weapon} ({blast.total}). The GM says where it lands, inside the {BLAST_AREA} by {BLAST_AREA} m/yds around the square it was aimed at. Ending the fight drops it.
        </p>
        {blast.gm_rule && <p className="text-xs text-warning" role="status">{blast.gm_rule} has a rule of its own: settle it with the GM first. If it hits after all, choose who was in the first area.</p>}
        <AreaTargets
          label={`Inside the ${BLAST_AREA} by ${BLAST_AREA} m/yds around where it lands`} targets={live} canDodge={canDodge} cover shield value={pick} attacker={encounter.combatants.find((c) => c.id === blast.attacker_id)}
          onChange={(next) => setArea({ of: blast.id, pick: next })}
        />
        {problem && <p className="text-xs text-warning" role="status">{problem}.</p>}
        <Button onClick={() => void place()} disabled={busy || problem !== ''} className="w-full">{targets.length === 0 ? 'It goes off and hits nobody' : 'It goes off here'}</Button>
        {error && <p className="text-danger text-sm" role="alert">{error}</p>}
      </CardContent>
    </Card>
  );
}
