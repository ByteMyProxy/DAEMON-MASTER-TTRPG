import { useMemo, useState } from 'react';
import { characterChanged, useCampaignCharacter } from '@/lib/campaignCharacter';
import type { CampaignCharacter } from '@/lib/campaignCharacter';
import { currentLuck, roleLuckRoll } from '@shared/rules/luck';
import { roleAbilityName } from '@shared/types/character';
import type { RollRequestBlock } from '@shared/types/chat';

/** After a roll that carried Luck (a refused or failed one too: the pool on screen may be old) and after a snapshot restore. */
export function luckChanged(campaignId: string): void {
  void characterChanged(campaignId);
}

/** The Luck the player can spend in this campaign; `role` decides whether their Role Ability takes any. */
export interface LuckPool { left: number; role: string }

/** The Luck Pool of a campaign's character (#494). Null while unknown, after a failed read, and without a pool (no character of its own, no LUCK STAT). */
export function useLuckPool(campaignId: string | null | undefined): LuckPool | null {
  return useLuckPoolOf(useCampaignCharacter(campaignId));
}

/** The same for a character that is already read. */
export function useLuckPoolOf(own: (CampaignCharacter & { failed: boolean }) | null): LuckPool | null {
  const left = own?.campaignCharacterId && !own.failed ? currentLuck(own.character) : null;
  const role = String(own?.character?.role ?? '');
  return useMemo(() => (left === null ? null : { left, role }), [left, role]);
}

/** The points typed for the next roll; they belong to one campaign and are gone after a switch. */
export function useLuckPoints(campaignId: string | null | undefined): [number, (points: number) => void] {
  const [typed, setTyped] = useState<{ campaignId: string | null | undefined; points: number }>({ campaignId, points: 0 });
  return [typed.campaignId === campaignId ? typed.points : 0, (points) => setTyped({ campaignId, points })];
}

/** Whether a GM roll request is a check that takes Luck: one d10 with a STAT or skill, no Death Save, and no Role Ability but the two that do. */
export function takesLuck(request: RollRequestBlock, role: string): boolean {
  if (/death save/i.test(request.label) || request.dice !== '1d10' || (!request.skill && !request.stat)) return false;
  const ability = roleAbilityName(role)?.toLowerCase();
  return !request.skill || request.skill.trim().toLowerCase() !== ability || roleLuckRoll(role) !== null;
}

/** What the player typed, held to what is left. */
export const luckToSpend = (points: number, pool: LuckPool | null): number => Math.max(0, Math.min(points, pool?.left ?? 0));

/** Adds `luck_spent` to a roll's body; nothing for 0. */
export function withLuck(body: Record<string, unknown>, points: number): Record<string, unknown> {
  return points > 0 ? { ...body, luck_spent: points } : body;
}
