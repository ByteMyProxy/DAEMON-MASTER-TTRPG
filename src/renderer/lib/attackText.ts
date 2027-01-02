/** One attack as a line of the log, whoever set it up: the form, or the GM for an enemy (#788). Pure. */
import { rangeText } from '@/lib/attackRange';
import { hitDamageText } from '@/lib/combatLog';
import { burstText } from '@/lib/fireModes';
import { humanShieldText } from '@/lib/grapple';
import { againstText, aimedText, ammoText, defenseLogText, poolBreakdown, resistText, shieldText, shooterText } from '@/pages/combatHelpers';
import { STABILIZATION_LOST } from '@shared/combat/rules';
import { windowHitText } from '@shared/data/vehicleState';
import type { CombatResult } from '@shared/types/combat';

/** The attack roll and what it had to beat. */
export const attackNumbers = (r: CombatResult): string => `${poolBreakdown(r.attack, r.attack.rollResult)} ${againstText(r)}`;

export function attackLogText(r: CombatResult, attacker: string, target: string, weapon: string, aim: string): string {
  const details = [
    rangeText(r), defenseLogText(r), hitDamageText(r), r.window && windowHitText(r.window), shieldText(r.shield), humanShieldText(r.human_shield), burstText(r),
    resistText(r), ammoText(r), aimedText(r), shooterText(r.shooter), r.death_save_failed && 'the Death Save fails at once', r.stabilization_lost && STABILIZATION_LOST,
  ].filter(Boolean).join('; ');
  return `${attacker.slice(0, 100)} → ${target.slice(0, 100)} with ${weapon}${r.damage_dice ? ` (${r.damage_dice})` : ''}${aim}: ${r.attack.hit ? 'HIT' : 'MISS'} (${attackNumbers(r)})${details ? `; ${details}` : ''}${r.weapon_jammed ? ' [WEAPON JAMMED]' : ''}`;
}
