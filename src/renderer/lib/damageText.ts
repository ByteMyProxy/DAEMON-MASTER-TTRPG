// #472: the Combat page Damage tab request body and result line, and the injury-name cleaner GM chat shares.
import { STABILIZATION_LOST, type AttackKind } from '@shared/combat/rules';
import { injuryTitle } from '@shared/combat/injuredParts';
import { fellText } from '@shared/combat/injuries';
import type { CombatResult, DamageBreakdown } from '@shared/types/combat';
import { capCodePoints, stripInvisible } from '@shared/utils/displayText';

/** Damage tab location choice: an attack hit to the body or head, or direct damage (no SP, no location). */
export type DamageTarget = 'body' | 'head' | 'weak_point' | 'direct';

/** #590: what a vehicle loses is SDP. */
export const unitOf = (r: { vehicle?: unknown }): 'SDP' | 'HP' => (r.vehicle ? 'SDP' : 'HP');

/** Max code points of an injury name in a result line. */
export const INJURY_NAME_MAX = 60;

/** A catalog injury name for display: invisible characters stripped, trimmed, capped. */
export function injuryNameText(name: string): string {
  return capCodePoints(stripInvisible(name).trim(), INJURY_NAME_MAX).trim();
}

/**
 * `POST /api/game/damage` body. A location makes it an attack hit (SP, ablation, head x2, `attack_kind`); `direct`
 * omits `location` and `attack_kind`. An interposed shield takes the whole hit, so no location is sent.
 */
export function damageRequestBody(
  campaignId: string, amount: number, target: DamageTarget, attackKind: AttackKind, interposeShield: boolean,
): Record<string, unknown> {
  if (interposeShield) return { campaign_id: campaignId, amount, interpose_shield: true };
  return { campaign_id: campaignId, ...npcDamageBody(amount, target, attackKind) };
}

/** Refusal text of an invalid typed damage amount (Damage tab and NPC tracker). */
export const DAMAGE_AMOUNT_ERROR = 'Enter a whole damage amount from 1 to 1000';

/** A typed damage amount: an integer 1-1000, else null. */
export function parseDamageAmount(text: string): number | null {
  const trimmed = text.trim();
  const n = /^\d{1,4}$/.test(trimmed) ? Number(trimmed) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : null;
}

/** #655: body of the NPC damage route, with the same location rule; the ids are in the path. */
export function npcDamageBody(amount: number, target: DamageTarget, attackKind: AttackKind): Record<string, unknown> {
  return target === 'direct' ? { amount } : { amount, location: target, attack_kind: attackKind };
}

/** The armor a hit met; #602: a weapon may ignore armor this weak. */
export const spText = ({ armor_sp, armor_ignored }: Pick<DamageBreakdown, 'armor_sp' | 'armor_ignored'>): string => `SP ${armor_sp}${armor_ignored ? ' (ignored)' : ''}`;

/** #603: a hit that only takes SP off the armor. */
export const loweredText = (d: Pick<DamageBreakdown, 'armor_sp' | 'sp_after_ablation'>): string =>
  (d.armor_sp > 0 ? `no damage, armor SP ${d.armor_sp} → ${d.sp_after_ablation}` : 'no damage, and no armor there to lose SP');
/** #603: a stun weapon stops at 1 HP. */
export const KNOCKED_OUT = 'Unconscious at 1 HP';

/** The hit itself: `raw N vs SP s: HP a → b` for an attack, `N direct: HP a → b` otherwise, plus the injury. */
export function damageSummary(result: CombatResult): string {
  const d = result.damage;
  const hp = `${unitOf(result)} ${result.hp_before} → ${result.hp_after}${result.vehicle?.destroyed ? ', Destroyed' : ''}`;
  let text: string;
  if (d?.armor_lowered) text = loweredText(d); // #603
  else if (d && d.location !== undefined && d.kind !== 'direct' && d.kind !== 'brain') {
    const sp = d.armor_ignored ? spText(d) : `SP ${d.effective_sp ?? d.armor_sp}`;
    const mult = d.multiplier !== undefined && d.multiplier > 1 ? ` x${d.multiplier}` : '';
    text = `raw ${d.raw_damage} vs ${sp}${mult}: ${hp}`;
  } else {
    text = `${d?.raw_damage ?? Math.max(0, result.hp_before - result.hp_after)} direct: ${hp}`;
  }
  if (d?.bonus_damage) text += ` (+${d.bonus_damage} Critical Injury bonus)`;
  const injury = (result.critical_injuries ?? []).map((i) => injuryNameText(injuryTitle(i))).filter(Boolean).join(', ');
  if (injury) text += `, Critical Injury: ${injury}`;
  if (result.unconscious) text += `, ${KNOCKED_OUT}`; // #603
  if (result.dropped_by_injury) text += `, ${fellText(result.dropped_by_injury)}`; // #533
  return text;
}

/** Damage tab log line: `<name> took <damageSummary>`. */
export function damageResultText(result: CombatResult, name: string): string {
  return `${name.slice(0, 100)} took ${damageSummary(result)}${result.stabilization_lost ? `, ${STABILIZATION_LOST}` : ''}`;
}
