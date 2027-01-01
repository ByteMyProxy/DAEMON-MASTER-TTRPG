/**
 * Cyberware tab view model for destroyed, repaired and medical-grade cyberware (#293). Pure: the rules come from
 * `@shared/data/cyberwareCondition`, `@shared/data/itemRepair` and `@shared/data/cyberwareInstall`; this module
 * only picks the fixed texts and which controls a row gets.
 */
import {
  MEDICAL_GRADE_COST,
  activeInjuryFoundations,
  isMedicalGradeFoundation,
  lostPartHasSide,
} from '@shared/data/cyberwareCondition';
import { REPAIR_SKILL, hoursText, readRepairJob, repairCost, repairRule } from '@shared/data/itemRepair';
import type { ItemRepairRow } from '@shared/types/gamedata';
import { parseJsonObject } from '@shared/utils/rawObject';
import { repairRuleText } from '@/lib/repairText';
import { prereqLabel } from '@shared/data/cyberwarePrereqs';
import { LOCATION_FULL_TEXT, canonicalCyberwareName } from '@shared/utils/cyberware';
import { MOUNT_ERRORS, sideShort, sideSuffix } from '@shared/data/cyberwareMounts';
import { SPEEDWARE_LIMIT_TEXT } from '@shared/data/speedware';
import { isFitted } from '@shared/data/cyberwareInstall';
import { WORN_ERRORS } from '@shared/data/wornHosts';
import type { CyberwareInstallRules, CyberwareState, InstallError, Side } from '@shared/data/cyberwareInstall';

/** Title of the disabled Install buttons of a destroyed row (same text as the server's install error). */
export const DESTROYED_INSTALL_TITLE = 'Repair this cyberware before installing it';
export const MEDICAL_GRADE_BUTTON = `Replace with medical-grade (${MEDICAL_GRADE_COST}eb)`;
export const MEDICAL_GRADE_BADGE = 'Medical-grade (no slots, no HL)';
export const DESTROYED_BADGE = 'Destroyed';
export const SHORTED_BADGE = 'Shorted out';
export const SHIELDED_BADGE = 'EMP-shielded';
export const SHORT_OUT_TITLE = 'The GM chose this piece for an EMP: it does not work for 1 minute (20 Rounds in a fight)';
export const WORKS_AGAIN_TITLE = 'Ends the outage now. It also ends after its Rounds, with the fight, or when an hour passes';

/** "needs <prerequisites>" from the derived rules (#477), never the raw `requires` text. */
function needsText(s: CyberwareState): string {
  if (s.rules.requires_unreadable === true) return 'inactive: requirements unreadable';
  return `inactive: needs ${prereqLabel(s.rules) || 'foundation'}`;
}

/**
 * #477: title of a disabled Install button when the client check fails a prerequisite (same texts as the server's
 * install errors); null for any other reason (the server still decides every install).
 */
const REQUIREMENT_TITLES: ReadonlyMap<InstallError, string> = new Map<InstallError, string>([
  ['requirement_missing', 'Install the required cyberware first'],
  ['stat_too_low', 'A STAT requirement is not met'],
  ['stat_unknown', 'Character STAT is not set'],
  ['requirement_unreadable', "This cyberware's requirements could not be read"],
  ['natural_limb_taken', 'A natural limb holds only one piece of cyberware'],
  ['injury_active', 'Treat the Critical Injury first'],
  ['location_full', LOCATION_FULL_TEXT],
  ['speedware_limit', SPEEDWARE_LIMIT_TEXT],
  ['mount_missing', MOUNT_ERRORS.MISSING],
  ['in_worn_item', WORN_ERRORS.TAKE_OUT],
]);

export function requirementInstallTitle(reason: InstallError): string | null {
  return REQUIREMENT_TITLES.get(reason) ?? null;
}

/** Not-installed hosted option: where it installs from (derived hosts), never the raw `requires` text. */
export function hostedOptionText(rules: CyberwareInstallRules): string {
  if (rules.requires_unreadable === true) return 'Requirements could not be read';
  return `Install from ${prereqLabel(rules) || 'foundation'}`;
}

/** Installed-row inactive label; a destroyed parent instance reads "foundation destroyed". */
export function inactiveLabel(s: CyberwareState, parentDestroyed = false): string | null {
  if (s.working || !isFitted(s)) return null;
  switch (s.inactiveReason) {
    case 'needs_pair': return 'inactive: needs pair';
    case 'invalid_placement': return 'inactive: invalid placement';
    case 'destroyed': return 'inactive: destroyed';
    case 'shorted': return 'inactive: shorted out';
    case 'covered': return 'inactive: under the glove';
    case 'not_worn': return 'inactive: it is not worn';
    case 'cross_slot_missing': return `inactive: needs ${(s.rules.cross_slots ?? []).join(', ')}`;
    case 'parent_not_working':
      if (parentDestroyed) return 'inactive: foundation destroyed';
      if (s.carrierId !== null) return s.rules.foundational ? 'inactive: its mount does not work' : 'inactive: its extra slot does not work';
      return 'inactive: its foundation does not work';
    default: return needsText(s);
  }
}

/** Marking destroyed and repairing belong to play: a library character has no campaign. */
export const NEEDS_CAMPAIGN = 'Only for a character in a campaign';

/** #495: the open repair of a destroyed row, or the check that would start one, or why there is none. */
export function repairHintLine(
  row: { item_name: string; item_data: string; purchase_price: number | null }, catalogItem: object | undefined, table: readonly ItemRepairRow[],
): string {
  const data = parseJsonObject(row.item_data);
  const job = readRepairJob(data);
  if (job) return `Being repaired: ${hoursText(job.hours)} left${job.failed ? ' (the check failed)' : ''}. Time passes in the Combat window, Repair tab.`;
  const found = repairRule(repairCost({ ...row, item_data: data }, catalogItem), table);
  return 'problem' in found ? found.problem : `Repair: ${repairRuleText({ skill: REPAIR_SKILL.cyberware, rule: found.rule })}`;
}

/** "k of N destroyed" for a pooled parent when some, but not all, owners are destroyed; else null. */
export function pooledDestroyedLabel(destroyed: number, total: number): string | null {
  return destroyed > 0 && destroyed < total ? `${destroyed} of ${total} destroyed` : null;
}

/** Nobody buys destroyed cyberware (Core PDF p.227). */
export function sellLabel(destroyed: boolean): string {
  return destroyed ? 'Throw away' : 'Sell';
}

/** Mirrors the server: only an installed, destroyed Cybereye/Cyberarm/Cyberleg can be replaced (Core p.893). */
export function canReplaceWithMedicalGrade(s: CyberwareState): boolean {
  return s.installed && s.destroyed && s.rules.foundational === true && isMedicalGradeFoundation(s.name);
}

export function destroyConfirmText(name: string, side: Side | null): string {
  return `Mark ${name}${sideSuffix(side)} destroyed? It stops working until repaired; its options stay installed but inactive.`;
}

export function medicalGradeConfirmText(name: string, side: Side | null, options: number): string {
  const back = options === 0 ? 'No options to return' : `${options} ${options === 1 ? 'option goes' : 'options go'} back to the inventory`;
  return `Replace ${name}${sideSuffix(side)} with medical-grade for ${MEDICAL_GRADE_COST}eb? ${back}; no option slots; no Humanity Loss.`;
}

export interface InjuryHint {
  foundation: string;
  /** One fixed line per canonical injury name (never the world-state string). */
  lines: string[];
  /** Installed, not yet destroyed owners of that foundation: one "Mark destroyed" shortcut each. */
  targets: { id: string; label: string }[];
}

/**
 * Active Critical Injuries that keep related cyberware out (Core PDF p.111, p.227; the server refuses the install,
 * #315), whether or not the foundation is installed. With it installed the Effect applies to the cyberware (p.225).
 */
export function injuryHints(injuries: unknown, states: readonly CyberwareState[]): InjuryHint[] {
  // #584: a trap's injury ends by itself after a minute and cannot be treated.
  const lasting = activeInjuryFoundations(Array.isArray(injuries) ? injuries.filter((i) => !i?.until) : []);
  const place = (n: string, foundation: string) => (lostPartHasSide(foundation) && /\((?:left|right)\)$/.test(n) ? ' on that side' : ''); // #533
  return [...activeInjuryFoundations(injuries)].map(([foundation, names]) => {
    const canonical = canonicalCyberwareName(foundation);
    const owners = states.filter((s) => s.installed && s.instanceKey !== null && s.rules.foundational === true
      && canonicalCyberwareName(s.name) === canonical);
    // #533: only the side that is hurt; an injury without one can be to either
    const sides = names.map((n) => (lostPartHasSide(foundation) ? (/\((left|right)\)$/.exec(n)?.[1] as Side | undefined) : undefined));
    const hurt = sides.every((s) => s !== undefined) ? sides as Side[] : [];
    const onCyberware = owners.length > 0 ? ' The Injury Effect still applies to cyberware; Cybertech can Quick Fix or Treat it.' : '';
    return {
      foundation,
      lines: names.map((n) => !lasting.get(foundation)?.includes(n)
        ? `${n}: ends by itself after a minute; until then no ${foundation} or its options can be installed${place(n, foundation)} (Core PDF p.111).${onCyberware}`
        : `${n}: treat it before installing a ${foundation} or its options${place(n, foundation)}; a Quick Fix is not enough (Core PDF p.111, p.227).${onCyberware}`),
      targets: owners.filter((s) => !s.destroyed && (hurt.length === 0 || s.side === null || hurt.includes(s.side))).map((s) => ({
        id: s.id,
        label: `Mark destroyed${s.side ? ` (${sideShort(s.side)})` : ''}`,
      })),
    };
  });
}
