import { useState } from 'react';
import { SplitEditor, splitProblem } from '@/components/character/CombatAwareness';
import { useCampaignCharacter } from '@/lib/campaignCharacter';
import { saveSplit, useAwareness } from '@/lib/combatAwareness';
import { AWARENESS_ERRORS, isStored, pointsOf, type Split } from '@shared/rules/combatAwareness';
import { Bar, cut, firstOf, type MoreProps } from './MoreAction';

/** #505 (Core PDF p.147): a Solo splits the points anew, an Action once Initiative is rolled. */
export function AwarenessAction({ campaignId, encounter, actor, out, gm, used, busy, run }: MoreProps) {
  const own = useCampaignCharacter(campaignId);
  const { view, costs } = useAwareness(own?.character);
  const [draft, setDraft] = useState<{ of: string | null; split: Split } | null>(null); // for this character only
  const counts = encounter.round !== null;
  if (!view || !own?.character) return null;
  const closed = splitProblem(costs, view.rank, view.problem);
  if (closed !== null || costs === null) return <p className="text-xs text-muted-foreground">{closed}</p>;
  const value = draft !== null && draft.of === own.campaignCharacterId && pointsOf(draft.split, costs) <= view.rank ? draft.split : view.split;
  const go = () => run(async () => {
    await saveSplit(own.campaignCharacterId!, campaignId, value);
    setDraft(null);
    return { text: `${cut(actor.name)} splits the points of Combat Awareness anew` };
  });
  return (
    <>
      {view.problem && <p role="status" className="text-xs text-warning">{view.problem}.</p>}
      <SplitEditor rank={view.rank} costs={costs} value={value} onChange={(split) => setDraft({ of: own.campaignCharacterId, split })} disabled={busy} />
      <Bar
        label={`Split like this${counts ? ' (Action)' : ''}`} busy={busy} onClick={() => void go()}
        why={firstOf(out, gm, !own.campaignCharacterId && 'This campaign has no character of its own.', isStored(own.character, value) && `${AWARENESS_ERRORS.SAME}.`, counts && used)}
      />
    </>
  );
}
