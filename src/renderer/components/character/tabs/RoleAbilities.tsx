import { useState } from 'react';
import { ApiError, apiClient } from '@/lib/api';
import { useCharacterStore } from '@/state/characterStore';
import { usePlayerIpStore } from '@/state/playerIpStore';
import { roleIpCost, roleIpCostOrNull } from '@shared/rules/improvement';
import { MAX_RANK, needsStartRank, newRoleProblem, readRoleRanks, type RoleRank } from '@shared/rules/roleRanks';
import { CYBERPUNK_ROLES, ROLE_ABILITIES, roleAbilityName, type CyberpunkCharacter, type CyberpunkRole } from '@shared/types/character';
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel';
import { AWARENESS_ROLE } from '@shared/rules/combatAwareness';
import { CombatAwareness } from '../CombatAwareness';
import { useGmControlledSheet } from '../GmControl';
import { StartRank } from '../StartRank';

interface RoleAbilitiesProps {
  character: CyberpunkCharacter;
  characterId?: string;
  /** The campaign this sheet belongs to (#742); without it (a library character) nothing can be bought. */
  campaignId?: string;
  onSaved?: () => void | Promise<void>;
}

const BUTTON = 'text-[10px] px-1.5 py-0.5 border border-[#00f0ff]/40 text-[#00f0ff] disabled:opacity-30 disabled:cursor-not-allowed hover:bg-[#00f0ff]/10 transition-colors';

/** Every Role Ability of the character, the newest Role first, and what Improvement Points can do for them (#501, #503, Core PDF p.144). */
export function RoleAbilities({ character, characterId, campaignId, onSaved }: RoleAbilitiesProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controlled = useGmControlledSheet();
  const ranks = readRoleRanks(character);
  const ip = character.ip ?? 0;
  const ability = roleAbilityName(character.role);
  if (!ability) return null;

  async function spend(body: Record<string, unknown>) {
    if (!campaignId) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient.post(`/api/campaigns/${encodeURIComponent(campaignId)}/ip/spend`, body);
      await useCharacterStore.getState().refreshShown(campaignId);
      await usePlayerIpStore.getState().fetchHistory(campaignId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not spend the IP');
    } finally {
      setBusy(false);
    }
  }

  const raise = (r: RoleRank) => spend({
    role: r.role, role_ability_rank_to: r.gains.length + 1, cost: roleIpCost(r.gains.length + 1),
    notes: `${roleAbilityName(r.role)} rank ${r.gains.length}→${r.gains.length + 1}`,
  });

  return (
    <>
      {ranks.length === 0 && (
        <ScanPanel>
          <SectionLabel label={ability} />
          <div className="px-3 py-2 space-y-1.5">
            <Rank rank={0} />
            <StartRank rank={undefined} characterId={characterId} onSaved={onSaved} />
          </div>
        </ScanPanel>
      )}
      {[...ranks].reverse().map((r, i) => {
        const rank = r.gains.length;
        const cost = roleIpCostOrNull(rank + 1);
        const name = ROLE_ABILITIES[r.role].name;
        return (
          <ScanPanel key={r.role}>
            <SectionLabel label={ranks.length > 1 ? `${name} (${r.role})` : name} />
            <div className="px-3 py-2 space-y-1.5">
              <div className="flex items-baseline justify-between">
                <Rank rank={rank} />
                {cost === null ? <span className="text-[9px] text-[#3a6a80] font-mono">MAX</span> : (
                  <div className="flex items-center gap-1.5">
                    <span className="text-[9px] text-[#3a6a80] tabular-nums font-mono">{cost} IP</span>
                    <button
                      type="button" className={BUTTON} disabled={ip < cost || busy || !campaignId} onClick={() => void raise(r)}
                      aria-label={`Raise ${name}`} title={ip < cost ? `Need ${cost} IP` : `Upgrade to rank ${rank + 1}`}
                    >
                      {busy ? '…' : '^'}
                    </button>
                  </div>
                )}
              </div>
              <div className="flex gap-0.5" aria-hidden="true">
                {Array.from({ length: MAX_RANK }, (_, n) => <div key={n} className="flex-1 h-1" style={{ backgroundColor: n < rank ? '#00f0ff' : '#1a2030' }} />)}
              </div>
              {ranks.length > 1 && i === 0 && <p className="text-[10px] text-text-muted">The Role the Street sees.</p>}
              {r.role === AWARENESS_ROLE && <CombatAwareness key={characterId} character={character} characterId={characterId} campaignId={campaignId} disabled={controlled} onSaved={onSaved} />}
              {needsStartRank(ranks) && <StartRank rank={rank} characterId={characterId} onSaved={onSaved} />}
            </div>
          </ScanPanel>
        );
      })}
      {campaignId && ranks.length > 0 && !needsStartRank(ranks) && ranks.length < CYBERPUNK_ROLES.length && (
        <NewRole ranks={ranks} ip={ip} busy={busy} onBuy={(role) => spend({ new_role: role, cost: roleIpCost(1), notes: `New Role: ${role}` })} />
      )}
      {error && <p role="alert" className="px-3 text-[10px] text-danger">{error}</p>}
    </>
  );
}

function Rank({ rank }: { rank: number }) {
  return <span className="text-2xl font-bold text-[#00f0ff] font-mono">{rank > 0 ? rank : 'Not set'}</span>;
}

/** #503: the first rank of another Role; who somebody becomes is agreed at the table. */
function NewRole({ ranks, ip, busy, onBuy }: { ranks: readonly RoleRank[]; ip: number; busy: boolean; onBuy: (role: CyberpunkRole) => void }) {
  const [picked, setPicked] = useState('');
  const open = CYBERPUNK_ROLES.filter((role) => !ranks.some((r) => r.role === role));
  const role = open.find((r) => r === picked);
  const cost = roleIpCost(1);
  const why = newRoleProblem(ranks, role ?? open[0]) ?? (ip < cost ? `Needs ${cost} IP` : null);
  return (
    <ScanPanel>
      <SectionLabel label="New Role" />
      <div className="px-3 py-2 space-y-1.5 text-[10px] text-text-muted">
        <p>You keep the Roles you have, but the Street sees you as the new one. Talk it over with your GM first (Core PDF p.144).</p>
        <div className="flex items-center gap-1.5">
          <select aria-label="New Role" value={role ?? ''} disabled={busy || why !== null} onChange={(e) => setPicked(e.target.value)} className="bg-surface border border-border text-text px-1">
            <option value="">Choose a Role</option>
            {open.map((r) => <option key={r} value={r}>{r} ({ROLE_ABILITIES[r].name})</option>)}
          </select>
          <button type="button" className={BUTTON} disabled={busy || why !== null || role === undefined} onClick={() => role && onBuy(role)}>Buy rank 1, {cost} IP</button>
        </div>
        {why !== null && <p>{why}.</p>}
      </div>
    </ScanPanel>
  );
}
