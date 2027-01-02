import { useState } from 'react';
import { ApiError } from '@/lib/api';
import { saveSplit, useAwareness } from '@/lib/combatAwareness';
import { AWARENESS_ERRORS, awarenessEffect, BY_THE_TABLE, isStored, pointsOf, type AwarenessCosts, type Split } from '@shared/rules/combatAwareness';
import { MAX_RANK } from '@shared/rules/roleRanks';
import { AWARENESS_ABILITIES } from '@shared/types/gamedata';
import { stripInvisible } from '@shared/utils/displayText';
import type { CyberpunkCharacter } from '@shared/types/character';

const STEP = 'h-6 w-6 border border-border text-sm leading-none disabled:opacity-30 hover:border-[#00f0ff]/60';

/** The points of a Solo on six abilities: only what fits the rank can be chosen (Core PDF p.147). */
export function SplitEditor({ rank, costs, value, onChange, disabled = false }: {
  rank: number; costs: AwarenessCosts; value: Split; onChange: (split: Split) => void; disabled?: boolean;
}) {
  const left = rank - pointsOf(value, costs);
  return (
    <div className="space-y-1 text-xs" role="group" aria-label="Combat Awareness">
      <p className="text-text-muted">{left} of {rank} points left</p>
      {AWARENESS_ABILITIES.map((ability) => {
        const { cost, max = MAX_RANK } = costs[ability];
        const name = stripInvisible(costs[ability].name);
        const steps = value[ability] ?? 0;
        return (
          <div key={ability} className="flex items-start gap-2">
            <div className="flex shrink-0 items-center gap-1">
              <button type="button" className={STEP} aria-label={`Less ${name}`} disabled={disabled || steps === 0} onClick={() => onChange({ ...value, [ability]: steps - 1 })}>-</button>
              <span className="w-4 text-center tabular-nums" aria-label={`${name} steps`}>{steps}</span>
              <button type="button" className={STEP} aria-label={`More ${name}`} disabled={disabled || steps >= max || cost > left} onClick={() => onChange({ ...value, [ability]: steps + 1 })}>+</button>
            </div>
            <div className="min-w-0">
              <div>{name} <span className="text-text-muted">({cost} {cost === 1 ? 'point' : 'points'} a step)</span></div>
              {steps > 0 && <div className="text-text-muted">{awarenessEffect(ability, steps)}{BY_THE_TABLE.has(ability) ? ' (the GM applies this)' : ''}</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Why nothing can be changed, with the sentence for the missing rulebook; null when it can. */
export const splitProblem = (costs: AwarenessCosts | null, rank: number, problem?: string): string | null =>
  (costs === null ? AWARENESS_ERRORS.NO_TABLE : rank === 0 ? problem ?? null : null);

interface CombatAwarenessProps {
  character: CyberpunkCharacter;
  characterId?: string;
  /** The campaign of this character; without it a library character. */
  campaignId?: string;
  disabled?: boolean;
  onSaved?: () => void | Promise<void>;
}

/** #505: how a Solo splits the points now, and a new split. Nothing for anybody else. */
export function CombatAwareness({ character, characterId, campaignId, disabled = false, onSaved }: CombatAwarenessProps) {
  const { view, costs } = useAwareness(character);
  const [draft, setDraft] = useState<Split | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!view) return null;
  const closed = splitProblem(costs, view.rank, view.problem);
  if (closed !== null || costs === null) return <p className="text-xs text-text-muted">{closed}</p>;
  // A rank that fell since the draft was begun leaves it behind
  const value = draft !== null && pointsOf(draft, costs) <= view.rank ? draft : view.split;
  const unchanged = isStored(character, value);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await saveSplit(characterId!, campaignId, value);
      setDraft(null);
      await onSaved?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not split the points');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      {view.problem && <p role="status" className="text-xs text-warning">{view.problem}.</p>}
      <SplitEditor rank={view.rank} costs={costs} value={value} onChange={setDraft} disabled={disabled || busy || !characterId} />
      {characterId && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button type="button" className="border border-[#00f0ff]/40 px-2 py-0.5 text-[#00f0ff] hover:bg-[#00f0ff]/10 disabled:opacity-30" disabled={disabled || busy || unchanged} onClick={() => void save()}>Split like this</button>
          {campaignId && <span className="text-text-muted">Free outside a fight and a Netrun, and before Initiative; otherwise it takes your Action.</span>}
        </div>
      )}
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </div>
  );
}
