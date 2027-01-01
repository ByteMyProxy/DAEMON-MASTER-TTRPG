/**
 * Installing cyberware (#558, Core Rulebook PDF p.111, p.150, p.227): who does the surgery, for which fee or against which DV. Both
 * come from the player's catalog (`medical-services`, kind `install`), never from code (#252). Pure: server and renderer share it.
 */
import { INSTALL_VENUES, type InstallServiceRow, type InstallVenue, type MedicalServiceRow } from '../types/gamedata.js';
import type { CyberwareLookup, CyberwareState } from '../data/cyberwareInstall.js';
import { changesWithAnAction, isHlPaid } from '../data/quickChange.js';
import { GM_GRANTED_KEY } from '../data/gmGrant.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { inRange, medtechFits } from './medtech.js';

/** A hospital (the venue's fee, it works), another Medtech, or the character, who is one; both roll. */
export const SURGERY_METHODS = ['hospital', 'medtech', 'self'] as const;
export type SurgeryMethod = (typeof SURGERY_METHODS)[number];

/** Hours of surgery, and those a failed one wastes. */
export const SURGERY_HOURS = 4;
export const SURGERY_FAILED_HOURS = 2;

export const SURGERY_ERRORS = Object.freeze({
  CHOOSE: 'Its price does not cover this installation: choose a hospital or a Medtech',
  NOT_NEEDED: 'This cyberware needs no surgeon',
  NO_TABLE: 'No installation data in the catalog. Import the Core Rulebook.',
  NO_VENUE: 'The catalog does not say where this cyberware is installed',
  MEDTECH: 'A Medtech needs TECH 1-20 and Surgery 1-10',
  LEVEL: 'Your own Surgery is 1-10 and at most twice your Medicine rank',
  NOT_A_MEDTECH: 'Only a Medtech can operate',
  SELF: 'Nobody can operate on themselves unless the cyberware is usually installed at a Mall',
  FUNDS: 'Insufficient funds',
});

/** The surgeon of an install (`method`) or a harvest (`by`, never a hospital). */
export interface SurgeryOrder {
  method: SurgeryMethod;
  /** The other Medtech's own TECH (`medtech` only). */
  tech?: number;
  /** The surgeon's Surgery (`medtech`, `self`). */
  skill_level?: number;
}

/** `action`: changed with an Action (#546). `included`: bought and never installed, so its price covers it. `surgery`: everything else. */
type InstallNeed = 'action' | 'included' | 'surgery';

export function installNeed(states: readonly CyberwareState[], id: string, itemData: unknown, lookup: CyberwareLookup): InstallNeed {
  if (changesWithAnAction(states, id, itemData, lookup)) return 'action';
  return paidBefore(itemData) ? 'surgery' : 'included';
}

/** It was installed once, or came from the GM: no price covers its installation any more. */
export const paidBefore = (itemData: unknown): boolean => isHlPaid(itemData) || ownValue(asObject(itemData), GM_GRANTED_KEY) === true;

/** Where it is usually installed: the live catalog row, else the copy the item was stored with. */
export function venueOf(catalogItem: unknown, itemData: unknown): InstallVenue | null {
  const [live, stored] = [catalogItem, itemData].map((o) => ownValue(asObject(o), 'install'));
  return INSTALL_VENUES.find((v) => v === (live ?? stored)) ?? null;
}

export const installRow = (rows: readonly MedicalServiceRow[], venue: InstallVenue): InstallServiceRow | undefined =>
  rows.find((r): r is InstallServiceRow => r.kind === 'install' && r.venue === venue);

/** What the rules have against this surgeon; null when nothing. `character`: the sheet, for its Role and rank. */
export function surgeonProblem(order: SurgeryOrder, character: unknown): string | null {
  if (order.method === 'hospital') return null;
  if (order.method === 'medtech') return medtechFits(order) ? null : SURGERY_ERRORS.MEDTECH;
  const sheet = asObject(character);
  if (ownValue(sheet, 'role') !== 'Medtech') return SURGERY_ERRORS.NOT_A_MEDTECH;
  const rank = ownValue(sheet, 'role_ability_rank');
  return inRange(order.skill_level, Math.min(10, 2 * (typeof rank === 'number' ? rank : 0))) ? null : SURGERY_ERRORS.LEVEL;
}

/** The same for putting it into the character's own body. */
export function installOrderProblem(order: SurgeryOrder, venue: InstallVenue, character: unknown): string | null {
  return order.method === 'self' && venue !== 'mall' ? SURGERY_ERRORS.SELF : surgeonProblem(order, character);
}
