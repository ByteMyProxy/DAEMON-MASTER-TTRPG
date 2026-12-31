// #638: the GM's ENCOUNTER fence asks for a roll on a street encounter table, says that it comes to blows, that they part, or what share of a bounty the character has earned (#639). The server checks and rolls.
import type { ChatMessage } from '@shared/types/chat';
import { ENCOUNTER_ROLL_ERRORS, ENCOUNTER_ROLL_REFUSALS, rollLine, type EncounterAct, type StreetEncounterView } from '@shared/combat/encounterRoll';
import { ENCOUNTER_ERRORS } from '@shared/combat/combatants';
import { ApiError } from '@/lib/api';
import { GM_COMBAT_ERRORS, type GmCombatOutcome, type GmPost } from '@/lib/gmCombat';

/** What the server answers; `text`: why nothing was rolled. */
export type EncounterAnswer = StreetEncounterView & { message?: ChatMessage; text?: string };

export const encounterPath = (campaignId: string, act?: EncounterAct['act']): string => `/api/encounters/${act ? `${act}/` : ''}${encodeURIComponent(campaignId)}`;

/** `sessionId`: where the roll is written into the chat. */
export function encounterBody(act: EncounterAct, sessionId?: string): Record<string, unknown> {
  if (act.act === 'bounty') return { id: act.id, eb: act.eb };
  if (act.act !== 'roll') return { id: act.id };
  return { ...(act.time ? { time: act.time } : {}), ...(act.whole_table ? { whole_table: true } : {}), ...(sessionId ? { session_id: sessionId } : {}) };
}

/** A refusal has a text of the server's; without an answer nobody knows. */
export function encounterFailure(err: unknown): string {
  if (!(err instanceof ApiError)) return 'It is not certain that this worked';
  if (err.status === 429) return GM_COMBAT_ERRORS.RATE_LIMITED;
  return ENCOUNTER_ROLL_REFUSALS.has(err.message) || err.message === ENCOUNTER_ERRORS.ENCOUNTER_FULL || err.message === ENCOUNTER_ERRORS.NO_CHARACTER ? err.message : ENCOUNTER_ROLL_ERRORS.FAILED;
}

/** Sends the fence of a message for its own campaign and session. Never rejects. */
export async function applyGmEncounter(campaignId: string, sessionId: string, act: EncounterAct, post: GmPost): Promise<{ outcome: GmCombatOutcome; answer?: EncounterAnswer }> {
  try {
    const answer = await post(encounterPath(campaignId, act.act), encounterBody(act, sessionId)) as EncounterAnswer;
    const e = answer.encounter;
    const text = act.act === 'fight' ? 'The people of the encounter are on the board' : act.act === 'over' ? 'The encounter is over' : act.act === 'bounty' ? `Bounty paid: ${act.eb} eb` : answer.text ?? (e ? `Rolled an encounter: ${e.table}, 1d100 ${rollLine(e)}` : ENCOUNTER_ROLL_ERRORS.FAILED);
    return { outcome: { kind: act.act === 'roll' && (answer.text !== undefined || !e) ? 'refused' : 'applied', text }, answer };
  } catch (err) {
    return { outcome: { kind: 'refused', text: encounterFailure(err) } };
  }
}
