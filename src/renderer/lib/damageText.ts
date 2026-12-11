// #472: the Combat page Damage tab request body and result line, and the injury-name cleaner GM chat shares.
import type { AttackKind } from '@shared/combat/rules';
import type { CombatResult } from '@shared/types/combat';
import { capCodePoints, stripInvisible } from '@shared/utils/displayText';

/** Damage tab location choice: an attack hit to the body or head, or direct damage (no SP, no location). */
export type DamageTarget = 'body' | 'head' | 'direct';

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
  if (target === 'direct') return { campaign_id: campaignId, amount };
  return { campaign_id: campaignId, amount, location: target, attack_kind: attackKind };
}

/** The hit itself: `raw N vs SP s: HP a → b` for an attack, `N direct: HP a → b` otherwise, plus the injury. */
export function damageSummary(result: CombatResult): string {
  const d = result.damage;
  const hp = `HP ${result.hp_before} → ${result.hp_after}`;
  let text: string;
  if (d && d.location !== undefined && d.kind !== 'direct' && d.kind !== 'brain') {
    const sp = d.effective_sp ?? d.armor_sp;
    const mult = d.multiplier !== undefined && d.multiplier > 1 ? ` x${d.multiplier}` : '';
    text = `raw ${d.raw_damage} vs SP ${sp}${mult}: ${hp}`;
  } else {
    text = `${d?.raw_damage ?? Math.max(0, result.hp_before - result.hp_after)} direct: ${hp}`;
  }
  if (d?.bonus_damage) text += ` (+${d.bonus_damage} Critical Injury bonus)`;
  const injury = result.critical_injury ? injuryNameText(result.critical_injury.name) : '';
  if (injury) text += `, Critical Injury: ${injury}`;
  return text;
}

/** Damage tab log line: `<name> took <damageSummary>`. */
export function damageResultText(result: CombatResult, name: string): string {
  return `${name.slice(0, 100)} took ${damageSummary(result)}`;
}
