/** What the working cyberware in the body does to the character's attacks (#551), and what connects a Smartgun (#605). Pure, for the server. */
import { limbKindOf, readCyberware, type CyberwareLookup, type CyberwareRowInput } from './cyberwareInstall.js';
import type { AttackBonusView } from './attackBonus.js';
import type { Side } from './cyberwareMounts.js';

/** A Subdermal Grip: the arm it is in. */
export interface SmartGrip { side: Side | null; parentKey: string | null }
/** `plugs`: sets of Interface Plugs, each for one thing at a time. */
export interface AttackGear { bonuses: readonly AttackBonusView[]; plugs: number; grips: readonly SmartGrip[] }

export const NO_ATTACK_GEAR: AttackGear = Object.freeze({ bonuses: Object.freeze([]), plugs: 0, grips: Object.freeze([]) });

/** Working pieces only; rows of other categories are ignored. */
export function attackGear(rows: readonly (CyberwareRowInput & { item_category?: string })[], lookup: CyberwareLookup): AttackGear {
  const cyberware = rows.filter((r) => r.item_category === undefined || r.item_category === 'cyberware');
  if (cyberware.length === 0) return NO_ATTACK_GEAR;
  const states = readCyberware(cyberware, lookup);
  const working = states.filter((s) => s.working && !s.medicalGrade);
  // Both need the Neural Link; the plugs sit in it, a grip only takes one of its slots
  const connectors = working.filter((s) => s.rules.smartgun === true && s.crossKeys.every((key) => states.some((o) => o.instanceKey === key && o.working)));
  const inArm = (s: (typeof working)[number]): boolean => s.rules.natural_limb === 'arm' || s.rules.hosts?.some((h) => limbKindOf(h) === 'arm') === true;
  return {
    bonuses: working.flatMap(({ name, rules }) => (rules.attack_bonus ? [{ name, ...rules.attack_bonus }] : [])),
    plugs: connectors.filter((s) => !inArm(s)).length,
    grips: connectors.filter(inArm).map(({ side, parentKey }) => ({ side, parentKey })),
  };
}

/** What the hands and the plugs are doing. `lost`: arms out of use because of an injury that says no side; `shieldArm`: the Cyberarm with the popup shield out. */
export interface Connecting { plugsInUse: number; implant: boolean; dead: ReadonlySet<Side>; lost: number; shieldArm: string | null }

/**
 * #605 (Core PDF p.116, p.345, p.367): whether a Smartgun is connected. Free plugs are put into whatever gun is used, which takes no Action; a grip
 * connects the gun held in its hand, never one inside an implant. Which hand holds the gun is not stored: any that can will do.
 */
export function isConnected({ plugs, grips }: AttackGear, { plugsInUse, implant, dead, lost, shieldArm }: Connecting): boolean {
  if (plugs > plugsInUse) return true;
  return !implant && grips.filter((g) => !(g.side !== null && dead.has(g.side)) && !(shieldArm !== null && g.parentKey === shieldArm)).length > lost;
}
