import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { apiClient } from '@/lib/api';
import { useCharacterStore } from '@/state/characterStore';
import { useSessionStore } from '@/state/sessionStore';
import { currentLuck, roleLuckRoll } from '@shared/rules/luck';
import { roleAbilityName } from '@shared/types/character';
import type { CyberpunkCharacter } from '@shared/types/character';
import type { RollRequestBlock } from '@shared/types/chat';

/** Goes up whenever Luck may have changed on the server: every reader of the pool reads it again. */
export const useLuckChanges = create<{ version: number }>(() => ({ version: 0 }));

/** After a roll that carried Luck (a refused or failed one too: the pool on screen may be old) and after a snapshot restore. */
export function luckChanged(campaignId: string): void {
  useLuckChanges.setState((s) => ({ version: s.version + 1 }));
  useCharacterStore.getState().refreshShown(campaignId);
}

/** The Luck the player can spend in this campaign; `role` decides whether their Role Ability takes any. */
export interface LuckPool { left: number; role: string }

/**
 * The Luck Pool of the active campaign's character (#494): its own request, never the shared `characterStore`, which may be
 * empty, older, or hold the character of another open sheet. Null while unknown, after a failed read, and without a pool
 * (no character of its own, no LUCK STAT).
 */
export function useLuckPool(campaignId: string | null | undefined): LuckPool | null {
  const version = useLuckChanges((s) => s.version);
  const session = useSessionStore((s) => s.currentSession?.id);
  const character = useCharacterStore((s) => s.activeCharacter);
  const [state, setState] = useState<{ campaignId: string; pool: LuckPool | null } | null>(null);

  useEffect(() => {
    if (!campaignId) return;
    let cancelled = false; // also for the same campaign: an answer from before a spend must not land last
    const read = async (): Promise<LuckPool | null> => {
      const a = await apiClient.get<{ character: CyberpunkCharacter | null; campaign_character_id: string | null }>(`/api/game/character/${encodeURIComponent(campaignId)}`);
      const left = a.campaign_character_id ? currentLuck(a.character) : null;
      return left === null ? null : { left, role: String(a.character?.role ?? '') };
    };
    void read().catch(() => null).then((pool) => { if (!cancelled) setState({ campaignId, pool }); });
    return () => { cancelled = true; };
  }, [campaignId, version, session, character]);

  return state !== null && state.campaignId === campaignId ? state.pool : null;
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
