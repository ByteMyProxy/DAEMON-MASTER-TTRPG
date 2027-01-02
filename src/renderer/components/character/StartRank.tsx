import { useState } from 'react';
import { ApiError, apiClient } from '@/lib/api';
import { MAX_RANK, START_RANK } from '@shared/rules/roleRanks';

const RANKS = Array.from({ length: MAX_RANK - START_RANK + 1 }, (_, i) => START_RANK + i);

/** #501: a Role Ability rank that is missing, or below the start, is set here once; from then on it goes up with IP. */
export function StartRank({ rank, characterId, onSaved }: { rank: number | undefined; characterId?: string; onSaved?: () => void | Promise<void> }) {
  const [choice, setChoice] = useState<number>(START_RANK);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await apiClient.post(`/api/characters/${encodeURIComponent(characterId!)}/role-rank`, { rank: choice });
      await onSaved?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not set the rank');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-1 text-[10px] text-text-muted">
      <p>{rank === undefined ? 'The rank is not set.' : `Nobody starts below rank ${START_RANK}.`} More than {START_RANK} only with your GM's permission (Core PDF p.143).</p>
      {characterId && onSaved && (
        <div className="flex items-center gap-1.5">
          <select aria-label="Starting rank" value={choice} onChange={(e) => setChoice(Number(e.target.value))} className="bg-surface border border-border text-text px-1">
            {RANKS.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
          <button type="button" disabled={saving} onClick={() => void save()} className="px-1.5 border border-[#00f0ff]/40 text-[#00f0ff] disabled:opacity-30 hover:bg-[#00f0ff]/10">
            Set rank
          </button>
        </div>
      )}
      {error && <p role="alert" className="text-[#f03a47]">{error}</p>}
    </div>
  );
}
