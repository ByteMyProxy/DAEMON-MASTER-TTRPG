/**
 * Dice Tray server roll (#470, plan Assumption 4 / A7): pure helpers for `POST /api/game/roll`.
 *
 * With an active campaign and a picked skill that names a STAT, the body carries `campaign_id` and `stat_name` (never
 * `stat`): the server reads that STAT itself, adds the character's wound term and applies the worn-armor penalty
 * (REF/DEX/MOVE) or Humanity (EMP). Otherwise (no campaign, or no STAT key such as a role ability) the body is the old
 * free roll with the typed `stat`: the server refuses a campaign roll without `stat_name`.
 */
import { CPR_STATS } from '@shared/combat/combatants';
import type { CprStat } from '@shared/combat/combatants';
import type { RequestTerm } from '@shared/dice/modifiers';

export interface DiceTrayRollInput {
  campaignId: string | null | undefined;
  /** The picked skill's STAT key; anything outside CPR_STATS (e.g. a role ability) sends the typed `stat` as a free roll. */
  statName: string | null | undefined;
  stat: number;
  skill: number;
  dv: number;
  terms: readonly RequestTerm[];
}

function cprStat(name: string | null | undefined): CprStat | undefined {
  return CPR_STATS.find((s) => s === name);
}

export function diceTrayRollBody(i: DiceTrayRollInput): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const statName = cprStat(i.statName);
  if (i.campaignId && statName !== undefined) {
    body.campaign_id = i.campaignId;
    body.stat_name = statName;
  } else {
    body.stat = i.stat;
  }
  body.skill = i.skill;
  body.dv = i.dv;
  if (i.terms.length > 0) body.modifiers = [...i.terms];
  return body;
}

const isStat = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 20;

/**
 * The STAT the chat roll block shows: the server's echoed effective `stat` when present (never the typed value), and
 * its `base_stat` when the server changed it (armor penalty, Humanity).
 */
export function diceTrayChatStat(resp: { stat?: unknown; base_stat?: unknown }, typedStat: number): { stat: number; base_stat?: number } {
  const stat = isStat(resp.stat) ? resp.stat : typedStat;
  return isStat(resp.base_stat) && resp.base_stat !== stat ? { stat, base_stat: resp.base_stat } : { stat };
}
