// #537: hazards the GM starts and ends in `state_mutations`: the field says which, the value names the combatant. The server decides.
import type { MechanicsBlock, StateMutation } from '@shared/types/chat';
import { HAZARD_ERRORS, HAZARD_NAMES, HAZARD_REFUSALS, type HazardName } from '@shared/combat/hazards';
import { GRAPPLE_ERRORS } from '@shared/combat/grapple';
import { DYING_ERRORS } from '@shared/combat/dying';
import type { HazardResult } from '@shared/types/combat';
import { ApiError } from '@/lib/api';
import { GM_COMBAT_ERRORS, type GmCombatOutcome, type GmPost } from '@/lib/gmCombat';
import { hazardResultText } from '@/lib/hazards';
import { restoredSince } from '@/state/restoreRevisionStore';

/** Invented cap for one message. */
export const MAX_GM_HAZARDS = 3;
const REFUSALS: ReadonlySet<string> = new Set([...HAZARD_REFUSALS, GRAPPLE_ERRORS.NO_BODY, DYING_ERRORS.DEAD]);

export const isGmHazard = (m: StateMutation): boolean => m.field.toLowerCase().startsWith('hazard.');
export const hasGmHazard = (block: MechanicsBlock): boolean => (block.state_mutations ?? []).some(isGmHazard);
/** What the card shows for the mutation itself; stored model text can have any shape. */
export const hazardLabel = (m: StateMutation): string => (typeof m.value === 'string' ? m.value : '?');

/** `hazard.<name>[.<level>|.now]` or `hazard.end.<name>`; the server checks the level. */
function stepOf({ field, value }: StateMutation): { end: boolean; body: Record<string, unknown> } | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const [, first, second, ...more] = field.split('.');
  const end = first === 'end';
  const hazard = HAZARD_NAMES.find((h): h is HazardName => h === (end ? second : first));
  if (!hazard || more.length > 0) return null;
  if (end || second === undefined) return { end, body: { name: value, hazard } };
  return { end, body: { name: value, hazard, ...(second === 'now' ? { out_of_breath: true } : { level: second }) } };
}

export async function applyGmHazards(campaignId: string, block: MechanicsBlock, post: GmPost): Promise<GmCombatOutcome[]> {
  const all = (block.state_mutations ?? []).filter(isGmHazard);
  const out: GmCombatOutcome[] = [];
  const restored = restoredSince();
  for (const mutation of all.slice(0, MAX_GM_HAZARDS)) {
    if (restored()) return out;
    const step = stepOf(mutation);
    if (!step) { out.push({ kind: 'refused', text: HAZARD_ERRORS.INVALID }); continue; }
    try {
      const result = await post(step.end ? '/api/game/hazard/end' : '/api/game/hazard', { campaign_id: campaignId, ...step.body });
      out.push({ kind: 'applied', text: hazardResultText(result as HazardResult, step.end) });
    } catch (err) {
      const limited = err instanceof ApiError && err.status === 429;
      out.push({ kind: 'refused', text: limited ? GM_COMBAT_ERRORS.RATE_LIMITED : err instanceof ApiError && REFUSALS.has(err.message) ? err.message : HAZARD_ERRORS.FAILED });
      if (limited) return out;
    }
  }
  if (all.length > MAX_GM_HAZARDS) out.push({ kind: 'refused', text: HAZARD_ERRORS.TOO_MANY });
  return out;
}
