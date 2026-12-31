// #498: `inventory.add` mutations of a GM message go to the server, which checks each entry and stores the items for the
// message campaign's own character. Refusals are shown only by the shared fixed texts.
import type { MechanicsBlock, StateMutation } from '@shared/types/chat';
import { ammoTypeText } from '@shared/data/ammoUnit';
import { GRANT_ERRORS, GRANT_LIMITS, GRANT_REFUSALS, type GrantResult } from '@shared/data/gmGrant';
import { capCodePoints, stripInvisible } from '@shared/utils/displayText';
import { ApiError } from '@/lib/api';
import { GM_COMBAT_ERRORS, type GmCombatOutcome, type GmPost } from '@/lib/gmCombat';

export const isGrant = (m: StateMutation): boolean => m.field === 'inventory.add';

export function hasGmGrant(block: MechanicsBlock): boolean {
  return (block.state_mutations ?? []).some(isGrant);
}

const refused = (text: string): GmCombatOutcome => ({ kind: 'refused', text });

function resultText(r: Extract<GrantResult, { status: 'granted' }>): string {
  const amount = r.rounds !== undefined ? ` (${r.rounds} ${r.rounds === 1 ? 'round' : 'rounds'}, ${ammoTypeText(r.ammo_type ?? '')})` : r.quantity > 1 ? ` ×${r.quantity}` : '';
  return `Received ${r.name}${amount}${r.in_catalog ? '' : ' (not in catalog)'}`;
}

/** Sends the message's items in one request; `characterId` is null when nothing was added. */
export async function applyGmGrant(
  campaignId: string, block: MechanicsBlock, post: GmPost,
): Promise<{ outcomes: GmCombatOutcome[]; characterId: string | null }> {
  const all = (block.state_mutations ?? []).filter(isGrant);
  const items = all.slice(0, GRANT_LIMITS.items).map(({ value, category, delta, ammo_type }) => ({ value, category, delta, ammo_type }));
  const extra = all.slice(GRANT_LIMITS.items).map(() => refused(GRANT_ERRORS.TOO_MANY));
  try {
    const res = await post('/api/game/grant-items', { campaign_id: campaignId, items }) as { character_id: string; results: GrantResult[] };
    const outcomes = res.results.map((r): GmCombatOutcome => (r.status === 'granted'
      ? { kind: 'applied', text: resultText(r) }
      : refused(GRANT_REFUSALS.has(r.reason) ? r.reason : GRANT_ERRORS.FAILED)));
    return { outcomes: [...outcomes, ...extra], characterId: res.results.some((r) => r.status === 'granted') ? res.character_id : null };
  } catch (err) {
    const text = err instanceof ApiError && err.status === 429 ? GM_COMBAT_ERRORS.RATE_LIMITED
      : err instanceof ApiError && GRANT_REFUSALS.has(err.message) ? err.message : GRANT_ERRORS.FAILED;
    return { outcomes: [refused(text), ...extra], characterId: null };
  }
}

/** What the card shows for the mutation itself. */
export function grantLabel(m: StateMutation): string {
  return typeof m.value === 'string' ? capCodePoints(stripInvisible(m.value).trim(), GRANT_LIMITS.freeName) : '?';
}
