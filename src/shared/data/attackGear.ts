/** What the working cyberware in the body does to the character's attacks (#551). Pure, for the server. */
import { readCyberware, type CyberwareLookup, type CyberwareRowInput } from './cyberwareInstall.js';
import type { AttackBonusView } from './attackBonus.js';

export interface AttackGear { bonuses: readonly AttackBonusView[]; smartgun: boolean }

export const NO_ATTACK_GEAR: AttackGear = Object.freeze({ bonuses: Object.freeze([]), smartgun: false });

/** Working pieces only; rows of other categories are ignored. */
export function attackGear(rows: readonly (CyberwareRowInput & { item_category?: string })[], lookup: CyberwareLookup): AttackGear {
  const cyberware = rows.filter((r) => r.item_category === undefined || r.item_category === 'cyberware');
  if (cyberware.length === 0) return NO_ATTACK_GEAR;
  const working = readCyberware(cyberware, lookup).filter((s) => s.working && !s.medicalGrade);
  return {
    bonuses: working.flatMap(({ name, rules }) => (rules.attack_bonus ? [{ name, ...rules.attack_bonus }] : [])),
    smartgun: working.some((s) => s.rules.smartgun === true),
  };
}
