/** #615: the Role of an NPC and the rank of its Role Ability. Pure, shared by server and renderer. */
import { CYBERPUNK_ROLES, roleAbilityName, type CyberpunkRole } from '../types/character.js';

export const NPC_RANK_MIN = 1;
export const NPC_RANK_MAX = 10;

export const NPC_ROLE_ERRORS = {
  NO_ROLE: 'An NPC without a Role has no Role Ability rank',
} as const;

/** `position` is the NPC's job in words ("Ripperdoc"); `role` is one of the ten Roles of the rules. */
export interface NpcRole {
  role: CyberpunkRole | null;
  role_ability_rank: number | null;
}

/** What a model wrote: anything that is no Role or no rank is left out, and a rank needs its Role. */
export function readNpcRole(role: unknown, rank: unknown): NpcRole {
  const known = CYBERPUNK_ROLES.find((r) => typeof role === 'string' && r.toLowerCase() === role.trim().toLowerCase()) ?? null;
  const valid = known !== null && Number.isInteger(rank) && (rank as number) >= NPC_RANK_MIN && (rank as number) <= NPC_RANK_MAX;
  return { role: known, role_ability_rank: valid ? rank as number : null };
}

/**
 * The rank an NPC adds for a Role Ability ("Operator"): 0 without that Role, null when they have the Role but nobody entered the rank
 * (the caller refuses the roll then, #252).
 */
export function npcAbilityRank(npc: NpcRole, ability: string): number | null {
  return roleAbilityName(npc.role) === ability ? npc.role_ability_rank : 0;
}

/** For the GM: undefined without a Role. */
export function npcRoleForGM(npc: NpcRole): { role: string; name: string; rank: number | 'not entered' } | undefined {
  const name = roleAbilityName(npc.role);
  return npc.role && name ? { role: npc.role, name, rank: npc.role_ability_rank ?? 'not entered' } : undefined;
}

/** "Fixer (Operator 5)"; '' without a Role. */
export function npcRoleText(npc: NpcRole): string {
  const name = roleAbilityName(npc.role);
  return npc.role && name ? `${npc.role} (${name} ${npc.role_ability_rank ?? 'rank not entered'})` : '';
}
