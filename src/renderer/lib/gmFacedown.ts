// #626: what the GM says about Facedowns in `state_mutations`: the opponent's choice, and who defeated whom outside the tracker. The server decides.
import type { MechanicsBlock, StateMutation } from '@shared/types/chat';
import { FACEDOWN_ERRORS, FACEDOWN_REFUSALS } from '@shared/combat/facedown';
import { ApiError } from '@/lib/api';
import { GM_COMBAT_ERRORS, type GmCombatOutcome, type GmPost } from '@/lib/gmCombat';
import { restoredSince } from '@/state/restoreRevisionStore';

/** Invented cap for one message. */
export const MAX_GM_FACEDOWNS = 3;

export const isGmFacedown = (m: StateMutation): boolean => m.field.toLowerCase().startsWith('facedown.');
export const hasGmFacedown = (block: MechanicsBlock): boolean => (block.state_mutations ?? []).some(isGmFacedown);

/** What the card shows for the mutation itself, the opponent's name; stored model text can have any shape. */
export const facedownLabel = (m: StateMutation): string => (typeof m.value === 'string' ? m.value : '?');

interface Step { path: string; body: Record<string, unknown>; text: string }

/** Null: not one of the four. Each names the opponent. */
function stepOf({ field, value }: StateMutation): Step | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const choice = field === 'facedown.stands' ? 'stand' : field === 'facedown.backs_down' ? 'back_down' : null;
  if (choice !== null) return { path: '/api/game/facedown/choice', body: { by: 'gm', name: value, choice }, text: choice === 'stand' ? 'The opponent stands firm' : 'The opponent backs down' };
  const winner = field === 'facedown.defeated' ? 'player' : field === 'facedown.defeated_by' ? 'npc' : null;
  if (winner === null) return null;
  return {
    path: '/api/game/facedown/over', body: { name: value, winner },
    text: winner === 'player' ? 'Your fear from the Facedown is over' : 'Their fear from the Facedown is over',
  };
}

export async function applyGmFacedowns(campaignId: string, block: MechanicsBlock, post: GmPost): Promise<GmCombatOutcome[]> {
  const all = (block.state_mutations ?? []).filter(isGmFacedown);
  const out: GmCombatOutcome[] = [];
  const restored = restoredSince();
  for (const mutation of all.slice(0, MAX_GM_FACEDOWNS)) {
    if (restored()) return out;
    const step = stepOf(mutation);
    if (!step) { out.push({ kind: 'refused', text: FACEDOWN_ERRORS.INVALID }); continue; }
    try {
      await post(step.path, { campaign_id: campaignId, ...step.body });
      out.push({ kind: 'applied', text: step.text });
    } catch (err) {
      const limited = err instanceof ApiError && err.status === 429;
      out.push({ kind: 'refused', text: limited ? GM_COMBAT_ERRORS.RATE_LIMITED : err instanceof ApiError && FACEDOWN_REFUSALS.has(err.message) ? err.message : FACEDOWN_ERRORS.FAILED });
      if (limited) return out;
    }
  }
  if (all.length > MAX_GM_FACEDOWNS) out.push({ kind: 'refused', text: FACEDOWN_ERRORS.TOO_MANY });
  return out;
}
