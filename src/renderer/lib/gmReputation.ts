// #625: a `reputation.award` mutation of a GM message goes to the server, which decides whether the deed takes the place of the Reputation there is.
// The old `reputation.base` deltas change nothing: Reputation is no counter (Core PDF p.194).
import type { MechanicsBlock, StateMutation } from '@shared/types/chat';
import { cleanDeed, levelText, REPUTATION_ERRORS, REPUTATION_REFUSALS, type AwardResult } from '@shared/rules/reputation';
import { ApiError } from '@/lib/api';
import { GM_COMBAT_ERRORS, type GmCombatOutcome, type GmPost } from '@/lib/gmCombat';

export const isAward = (m: StateMutation): boolean => m.field === 'reputation.award';
/** An award or an old delta: both get their own line on the card, never the "Applied" badge. */
export const isGmReputation = (m: StateMutation): boolean => isAward(m) || m.field === 'reputation.base';
export const hasGmReputation = (block: MechanicsBlock): boolean => (block.state_mutations ?? []).some(isGmReputation);

const refused = (text: string): GmCombatOutcome => ({ kind: 'refused', text });

/** What the server did with an award, for the card and the Reputation page. */
export const awardText = ({ replaced, current }: AwardResult): string => (replaced
  ? `Reputation is now ${levelText(current)}${current.deed ? `: ${current.deed}` : ''}`
  : `Reputation stays ${levelText(current)}`);

export async function applyGmReputation(campaignId: string, block: MechanicsBlock, post: GmPost): Promise<GmCombatOutcome[]> {
  const all = (block.state_mutations ?? []).filter(isGmReputation);
  const old = all.some((m) => !isAward(m)) ? [refused(REPUTATION_ERRORS.OLD)] : [];
  const [first, ...more] = all.filter(isAward);
  const rest = [...(more.length > 0 ? [refused(REPUTATION_ERRORS.TOO_MANY)] : []), ...old];
  if (!first) return rest;
  // Rebuilt key by key: a correction is the player's, on the Reputation page
  const { level, deed, negative, replace } = first;
  try {
    const result = await post('/api/game/reputation', { campaign_id: campaignId, level, deed, negative, replace }) as AwardResult;
    return [{ kind: result.replaced ? 'applied' : 'note', text: awardText(result) }, ...rest];
  } catch (err) {
    const text = err instanceof ApiError && err.status === 429 ? GM_COMBAT_ERRORS.RATE_LIMITED
      : err instanceof ApiError && REPUTATION_REFUSALS.has(err.message) ? err.message : REPUTATION_ERRORS.FAILED;
    return [refused(text), ...rest];
  }
}

/** What the card shows for the mutation itself; stored model text can have any shape. */
export function awardLabel(m: StateMutation): string {
  const level = typeof m.level === 'number' ? `Level ${m.level}` : '?';
  return `${level}${m.negative === true ? ' (negative)' : ''} ${cleanDeed(m.deed)}`.trim();
}
