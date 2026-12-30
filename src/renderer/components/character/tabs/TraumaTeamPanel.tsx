import { useMemo, useState } from 'react';
import { ApiError, apiClient } from '@/lib/api';
import { useCatalogStore } from '@/state/catalogStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { Button } from '@/components/ui/button';
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel';
import { getEconomy } from '@shared/data/GameDataLoader';
import { dateText } from '@shared/rules/calendar';
import { readLiving } from '@shared/rules/living';
import { TIER_TEXT, TRAUMA_TEAM_ERRORS, TRAUMA_TIERS, surgeryIncluded, traumaTeamRow, type TraumaTier } from '@shared/rules/traumaTeam';
import type { CyberpunkCharacter } from '@shared/types/character';
import { useGmControlledSheet } from '../GmControl';

const eb = (n: number | undefined): string => (n === undefined ? 'cost not in catalog' : `${n.toLocaleString()} eb`);
const SURGERY = { true: 'Surgery included', false: 'Surgery costs what a hospital charges' } as const;

/** #541: Trauma Team coverage (Core PDF p.224-225): bought for the month under way, then paid on the 1st with the other monthly costs. */
export function TraumaTeamPanel({ character, characterId, onSaved }: { character: CyberpunkCharacter; characterId?: string; onSaved?: () => void | Promise<void> }) {
  const snapshot = useCatalogStore((s) => s.snapshotVersion);
  const rows = useMemo(() => getEconomy(), [snapshot]); // eslint-disable-line react-hooks/exhaustive-deps
  const gmControlled = useGmControlledSheet(); // #557
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const team = readLiving(character.living)?.trauma_team;
  const listed = TRAUMA_TIERS.filter((t) => traumaTeamRow(rows, t));
  const off = busy || gmControlled;

  async function choose(tier: TraumaTier | 'none') {
    if (!characterId) return;
    setBusy(true);
    setError(null);
    try {
      const { balance } = await apiClient.put<{ balance: number }>(`/api/inventory/${encodeURIComponent(characterId)}/trauma-team`, { tier });
      useInventoryStore.getState().noteBalance(characterId, balance);
      await onSaved?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not change the coverage');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScanPanel>
      <SectionLabel label="Trauma Team" />
      <div className="px-3 py-2 space-y-2 text-xs">
        {team ? (
          <div>
            <p className="text-[#a8c4d4]">{`${TIER_TEXT[team.tier]}, ${eb(traumaTeamRow(rows, team.tier)?.cost)} a month`}</p>
            <p className="text-[#5a8a9a]">{`${SURGERY[`${surgeryIncluded(team.tier)}`]}.${team.since ? ` Covered since ${dateText(team.since)}.` : ''}`}</p>
          </div>
        ) : <p className="text-[#a8c4d4]">No coverage</p>}
        {characterId && onSaved && !team && (listed.length === 0
          ? <p className="text-[#5a8a9a]">{TRAUMA_TEAM_ERRORS.NO_PRICE}</p>
          : (
            <ul className="space-y-1">
              {listed.map((t) => (
                <li key={t} className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="outline" disabled={off} onClick={() => void choose(t)} className="h-7 px-3 text-xs rounded-none">
                    {`${TIER_TEXT[t]}, this month ${eb(traumaTeamRow(rows, t)?.cost)}`}
                  </Button>
                  <span className="text-[#5a8a9a]">{SURGERY[`${surgeryIncluded(t)}`]}</span>
                </li>
              ))}
            </ul>
          ))}
        {characterId && onSaved && team && (
          <label className="block text-[#5a8a9a] space-y-1">
            <span>From next month</span>
            <select
              className="w-full border border-border bg-surface px-3 py-2 text-sm text-text"
              value={team.next ?? team.tier}
              disabled={off}
              onChange={(e) => void choose(e.target.value as TraumaTier | 'none')}
            >
              {TRAUMA_TIERS.filter((t) => t === team.tier || t === team.next || listed.includes(t)).map((t) => <option key={t} value={t}>{`${TIER_TEXT[t]}, ${eb(traumaTeamRow(rows, t)?.cost)} a month`}</option>)}
              <option value="none">No coverage</option>
            </select>
          </label>
        )}
        {error && <p role="alert" className="text-danger">{error}</p>}
      </div>
    </ScanPanel>
  );
}
