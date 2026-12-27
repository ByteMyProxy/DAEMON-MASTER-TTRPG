import { CYBERPUNK_ROLES, roleAbilityName, type CyberpunkRole } from '@shared/types/character';
import { NPC_RANK_MAX, NPC_RANK_MIN, type NpcRole } from '@shared/data/npcRole';

const RANKS = Array.from({ length: NPC_RANK_MAX - NPC_RANK_MIN + 1 }, (_, i) => NPC_RANK_MIN + i);
const SELECT = 'bg-muted border border-border text-text-muted text-xs px-2 py-1.5 rounded-sm focus:outline-none focus:border-neon-cyan/40 disabled:opacity-50';

/** #615: one of the ten Roles and the rank of its Role Ability, next to the job in words (`RoleInput`). */
export function NpcRoleAbilityInput({ value, onChange }: { value: NpcRole; onChange: (value: NpcRole) => void }) {
  const ability = roleAbilityName(value.role);
  return (
    <div className="flex gap-2">
      <select
        aria-label="Role Ability"
        className={`flex-1 min-w-0 ${SELECT}`}
        value={value.role ?? ''}
        onChange={(e) => onChange({ role: (e.target.value || null) as CyberpunkRole | null, role_ability_rank: null })}
      >
        <option value="">No Role Ability</option>
        {CYBERPUNK_ROLES.map((r) => <option key={r} value={r}>{r}: {roleAbilityName(r)}</option>)}
      </select>
      <select
        aria-label={ability ? `${ability} rank` : 'Role Ability rank'}
        className={SELECT}
        disabled={!value.role}
        value={value.role_ability_rank ?? ''}
        onChange={(e) => onChange({ ...value, role_ability_rank: e.target.value ? Number(e.target.value) : null })}
      >
        <option value="">Rank not entered</option>
        {RANKS.map((n) => <option key={n} value={n}>Rank {n}</option>)}
      </select>
    </div>
  );
}
