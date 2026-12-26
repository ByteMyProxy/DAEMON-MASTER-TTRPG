/**
 * What is changed with an Action instead of surgery, and what is paid for once (#546; Core PDF p.113, p.116, p.360, p.366,
 * FAQ p.6). Pure, server and renderer.
 *
 * - A chip goes in and out of its socket with an Action; its Humanity Loss is taken only the first time.
 * - A Cyberarm with an intact Quick Change Mount (also one an EMP shorted out: its latch is mechanical) comes off whole and goes back whole with an Action, at no Humanity Loss.
 *   While it is off, the arm and everything in it carry `item_data.loose_arm {arm, side}` (server-only): `arm` is the row id
 *   of the arm. A deck built into it carries the link in place of `in_cyberarm`.
 */
import { uninstallCascade, type CyberwareInstallRules, type CyberwareLookup, type CyberwareState, type Side } from './cyberwareInstall.js';
import { isSide } from './cyberwareMounts.js';
import { limbKindOf } from './cyberwarePrereqs.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { canonicalCyberwareName } from '../utils/cyberware.js';
import { readHlInstall } from '../rules/humanity.js';

export const LOOSE_ARM_KEY = 'loose_arm';
export const HL_PAID_KEY = 'hl_paid';

/** Fixed 400 texts. */
export const LOOSE_ARM_ERRORS = {
  PIECE: 'It is in a Cyberarm that is off: put the arm back on or take it apart first',
  HOLDS_DECK: 'There is a cyberdeck in this Cyberarm: take the arm apart first',
  SIDE: 'This Cyberarm goes back on the side it came from',
  MOUNT: 'Its Quick Change Mount does not work: repair it or take the arm apart',
  IN_THE_WAY: 'Other cyberware is in the way on that side',
} as const;

export interface LooseArm { arm: string; side: Side }

const MOUNT = canonicalCyberwareName('Quick Change Mount');
export const isQuickChangeMount = (name: string): boolean => canonicalCyberwareName(name) === MOUNT;

/** The link of a row to the loose arm it is in (the arm's own row links to itself); null when there is none or it is unreadable. */
export function readLooseArm(itemData: unknown): LooseArm | null {
  const link = asObject(ownValue(asObject(itemData), LOOSE_ARM_KEY));
  const arm = ownValue(link, 'arm');
  const side = ownValue(link, 'side');
  return typeof arm === 'string' && arm !== '' && arm.length <= 100 && isSide(side) ? { arm, side } : null;
}

/** Whether the Humanity Loss of this piece was taken before: marked, with an install record, or installed at creation (`active`). */
export function isHlPaid(itemData: unknown): boolean {
  const data = asObject(itemData);
  return ownValue(data, HL_PAID_KEY) === true || ownValue(data, 'active') === true || readHlInstall(data) !== null;
}

/** Chipware: marked in the catalog, or a piece that goes into a Chipware Socket. */
export function isChip(rules: CyberwareInstallRules, lookup: CyberwareLookup): boolean {
  return rules.chipware === true || (rules.hosts ?? []).some((h) => lookup(h)?.chipware_socket === true);
}

const inPlace = (s: CyberwareState): boolean => s.inactiveReason !== 'invalid_placement';

/** An installed, intact Cyberarm that an intact Quick Change Mount lets come off whole. */
export function comesOffWhole(states: readonly CyberwareState[], id: string): boolean {
  const arm = states.find((s) => s.id === id);
  return arm !== undefined && arm.installed && !arm.destroyed && !arm.medicalGrade && arm.side !== null && arm.instanceKey !== null
    && arm.rules.foundational === true && limbKindOf(arm.name) === 'arm'
    && states.some((s) => s.installed && s.parentKey === arm.instanceKey && isQuickChangeMount(s.name) && !s.destroyed && inPlace(s));
}

/** The rows that stay together when such an arm comes off: the arm and what is properly in it. */
export function wholeArm(states: readonly CyberwareState[], id: string): string[] {
  const placed = new Set(states.filter(inPlace).map((s) => s.id));
  return uninstallCascade(states, id).filter((x) => x === id || placed.has(x));
}

/** Whether taking this row out (installed) or putting it in is an Action instead of surgery. */
export function changesWithAnAction(states: readonly CyberwareState[], id: string, itemData: unknown, lookup: CyberwareLookup): boolean {
  const s = states.find((x) => x.id === id);
  if (!s) return false;
  if (isChip(s.rules, lookup)) return true;
  return s.installed ? comesOffWhole(states, id) : readLooseArm(itemData)?.arm === id;
}
