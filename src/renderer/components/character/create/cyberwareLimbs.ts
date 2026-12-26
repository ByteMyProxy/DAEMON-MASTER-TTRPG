/**
 * Wizard cyberlimb and natural-limb helpers (issue #477). Pure: every rule comes from the shared derived install
 * rules (`CyberwareLookup`), so the wizard counts slots and hosts the way the server's install engine does.
 */
import {
  countByMeaning, fitsFoundation, foundationCapacity, hasNoPlace, hasSpeedware, limbKindOf, needsMet, optionSlotCost, readChosenCyberware,
  type CyberwareLookup, type CyberwareState, type LimbKind,
} from '@shared/data/cyberwareInstall';
import { statMinimumsMet } from '@shared/data/bodyEffects';
import type { CharacterCyberware } from '@shared/types/character';
import type { Cyberware } from '@shared/types/gamedata';
import type { WizardState } from './wizardState';
import { clampSlotCount } from './slotCount';
import { parseDiceExpression } from './diceUtils';

type Side = 'left' | 'right';
type Entry = string | CharacterCyberware;

/** Fixed compliance text for an unmet prerequisite, an over-full natural limb or an over-full foundation (no names). */
export const CYBERWARE_PREREQ_ERROR = 'Cyberware prerequisites or placement not met';
export const NATURAL_LIMB_FULL_TEXT = 'A natural limb holds only one piece of cyberware';
export const BORGWARE_STAT_TEXT = 'Needs a higher STAT';
export const BORGWARE_NEEDS_TEXT = 'Needs other cyberware first';

/** Upper bound on the re-key lists a wizard action carries (the reducer also caps them). */
export const REKEY_MAX = 20;

/** The `installed_in` key a foundation gives its options. */
export const hostKey = (c: CharacterCyberware): string => (c.location ? `${c.name}:${c.location}` : c.name);

/** `installed_in` key of the natural limb of a kind on a side. */
export function naturalLimbKey(kind: LimbKind, side: Side): string {
  return `natural-${kind}:${side}`;
}

function isEntry(c: Entry): c is CharacterCyberware {
  return typeof c !== 'string';
}

/** Option slots a foundation block shows: the catalog value, else the `FOUNDATION_SLOTS` fallback (clamped for display). */
export function blockCapacity(lookup: CyberwareLookup, foundationName: string, children: readonly CharacterCyberware[] = []): number {
  const extra = children.reduce((sum, c) => sum + (lookup(c.name)?.extra_slots ?? 0), 0); // #554: a Sensor Array in it
  return clampSlotCount(foundationCapacity(lookup(foundationName) ?? { name: foundationName }) + extra);
}

/** Slots an option takes in its host (derived rules; a catalog miss costs 1). */
export function optionCost(lookup: CyberwareLookup, name: string): number {
  const r = lookup(name);
  return r === undefined ? 1 : optionSlotCost(r);
}

/** Slots used by a block's children. */
export function usedSlotsIn(children: readonly CharacterCyberware[], lookup: CyberwareLookup): number {
  return children.reduce((sum, c) => sum + optionCost(lookup, c.name), 0);
}

/** Catalog rows whose derived hosts include the foundation. */
export function optionsFor(foundationName: string, catalog: readonly Cyberware[], lookup: CyberwareLookup): Cyberware[] {
  return catalog.filter((c) => fitsFoundation(lookup, c.name, foundationName));
}

/** Catalog rows that may be the piece in a natural limb of this kind. */
export function naturalLimbOptions(kind: LimbKind, catalog: readonly Cyberware[], lookup: CyberwareLookup): Cyberware[] {
  return catalog.filter((c) => lookup(c.name)?.natural_limb === kind);
}

function nonStandardCount(entries: readonly Entry[], key: string, lookup: CyberwareLookup): number {
  return entries.filter((c) => isEntry(c) && c.installed_in === key && lookup(c.name)?.standard_end !== true).length;
}

/** True when the natural limb already holds its one non-standard piece. */
export function naturalLimbBlocked(kind: LimbKind, side: Side, cyberware: readonly Entry[], lookup: CyberwareLookup): boolean {
  return nonStandardCount(cyberware, naturalLimbKey(kind, side), lookup) >= 1;
}

/**
 * Names of a removed cyberlimb's children that move back to the natural limb: only pieces whose `natural_limb` is the
 * limb's kind; every standard end plus at most one non-standard piece (the earliest; none when the natural limb
 * already holds one). Everything else is removed with the limb.
 */
export function rekeyNaturalOnRemove(
  foundationName: string, side: Side, cyberware: readonly Entry[], lookup: CyberwareLookup,
): string[] {
  const kind = limbKindOf(foundationName);
  if (kind === undefined) return [];
  const key = `${foundationName}:${side}`;
  let pieceTaken = nonStandardCount(cyberware, naturalLimbKey(kind, side), lookup) >= 1;
  const out: string[] = [];
  for (const c of cyberware) {
    if (out.length >= REKEY_MAX) break;
    if (!isEntry(c) || c.installed_in !== key) continue;
    const r = lookup(c.name);
    if (r?.natural_limb !== kind) continue;
    if (r.standard_end === true) out.push(c.name);
    else if (!pieceTaken) {
      out.push(c.name);
      pieceTaken = true;
    }
  }
  return out;
}

/** Names of the natural-limb entries (same kind and side) that move into a cyberlimb being added. */
export function rekeyIntoLimbOnAdd(
  foundationName: string, side: Side, cyberware: readonly Entry[], _lookup: CyberwareLookup,
): string[] {
  const kind = limbKindOf(foundationName);
  if (kind === undefined) return [];
  const key = naturalLimbKey(kind, side);
  return cyberware.filter(isEntry).filter((c) => c.installed_in === key).slice(0, REKEY_MAX).map((c) => c.name);
}

/**
 * Why a row cannot be taken yet: `'stat'` (a STAT minimum the build's own `character.stats` does not meet, BODY as
 * raised by the other chosen implants, #487; integers only), `'needs'` (other cyberware not selected, counted by meaning key; or unreadable prerequisite text), else null.
 */
export function borgwareBlockReason(
  row: { name: string }, state: WizardState, lookup: CyberwareLookup,
): 'stat' | 'needs' | null {
  const r = lookup(row.name);
  if (r === undefined) return null;
  if (r.requires_unreadable === true) return 'needs';
  const names = (state.character.cyberware ?? []).map((c) => (isEntry(c) ? c.name : c));
  if (r.stat_min !== undefined) {
    const at = names.indexOf(row.name);
    const build = at < 0 ? [...names, row.name] : names;
    if (!statMinimumsMet(build, state.character.stats, lookup)[at < 0 ? names.length : at]) return 'stat';
  }
  if (r.needs !== undefined) {
    if (!needsMet(r.needs, countByMeaning(names))) return 'needs';
  }
  return null;
}

/** Fixed text for a block reason. */
export function blockReasonText(reason: 'stat' | 'needs'): string {
  return reason === 'stat' ? BORGWARE_STAT_TEXT : BORGWARE_NEEDS_TEXT;
}

/** The build's catalog cyberware as the server will read it (#544). */
export function buildStates(cyberware: readonly Entry[] | undefined, lookup: CyberwareLookup): CyberwareState[] {
  return readChosenCyberware((cyberware ?? []).filter(isEntry).filter((c) => lookup(c.name) !== undefined), lookup);
}

/** The rows to choose from: with a Speedware in the build no other one is offered (#548). */
export function withoutSecondSpeedware(catalog: readonly Cyberware[], cyberware: readonly Entry[], lookup: CyberwareLookup): readonly Cyberware[] {
  if (!hasSpeedware(buildStates(cyberware, lookup))) return catalog;
  const chosen = new Set(cyberware.filter(isEntry).map((c) => c.name));
  return catalog.filter((c) => chosen.has(c.name) || !lookup(c.name)?.speedware);
}

/** Slots of the foundation `key` (`hostKey`) taken by pieces that sit elsewhere, such as a grip that needs a Neural Link slot. */
export function crossSlotsIn(key: string, cyberware: readonly Entry[], lookup: CyberwareLookup): number {
  return buildStates(cyberware, lookup).reduce((sum, s) => sum + s.crossKeys.filter((k) => k === key).length, 0);
}

const unplaced = (cyberware: readonly Entry[], lookup: CyberwareLookup): CyberwareState[] =>
  buildStates(cyberware, lookup).filter((s) => hasNoPlace(s) || s.inactiveReason === 'cross_slot_missing');

/** The piece goes into a foundation that is not in the build (a Sensor Array without its Suite, #559). */
export function foundationMissing(item: Cyberware, installedIn: string, cyberware: readonly Entry[], lookup: CyberwareLookup): boolean {
  return buildStates([...cyberware, ...additions(item, installedIn, cyberware)], lookup).at(-1)?.inactiveReason === 'parent_missing';
}

/** True when the server would find a place for the added pieces without pushing another one out (#545). */
export function placeable(cyberware: readonly Entry[], added: readonly CharacterCyberware[], lookup: CyberwareLookup): boolean {
  // A paired option may go into one side first (#545)
  const lost = (build: readonly Entry[]) => unplaced(build, lookup).filter((s) => s.inactiveReason !== 'needs_pair').length;
  return lost([...cyberware, ...added]) <= lost(cyberware);
}

/**
 * The entries one Add creates. `installedIn` is a side for a foundation, else the host key ('' for none). A paired
 * option goes into both sides at once, unless the other side has no foundation or already has more copies (#545).
 */
export function additions(item: Cyberware, installedIn: string, cyberware: readonly Entry[]): CharacterCyberware[] {
  const piece: CharacterCyberware = {
    name: item.name, type: item.type, humanity_cost: parseDiceExpression(item.humanity_loss).preset, active: true,
  };
  if (item.foundational) return [installedIn === 'left' || installedIn === 'right' ? { ...piece, location: installedIn } : piece];
  if (!installedIn) return [piece];
  const added = [{ ...piece, installed_in: installedIn }];
  if (!item.paired || !installedIn.includes(':')) return added;
  const [foundation, side] = installedIn.split(':');
  const otherSide: Side = side === 'left' ? 'right' : 'left';
  const otherKey = `${foundation}:${otherSide}`;
  const entries = cyberware.filter(isEntry);
  const copiesIn = (key: string) => entries.filter((c) => c.name === item.name && c.installed_in === key).length;
  if (entries.some((c) => c.name === foundation && c.location === otherSide) && copiesIn(otherKey) <= copiesIn(installedIn)) {
    added.push({ ...piece, installed_in: otherKey });
  }
  return added;
}

/**
 * Number of placement/prerequisite problems in a build: each entry with a block reason, and each piece the server
 * would find no place for (a full natural limb, foundation, chip socket or body location, a missing foundation, partner or cross slot;
 * #704: a starting kit puts its options into a foundation the player had filled).
 */
export function cyberwarePrereqProblems(state: WizardState, lookup: CyberwareLookup): number {
  const entries = (state.character.cyberware ?? []).filter(isEntry);
  let n = 0;
  for (const c of entries) if (borgwareBlockReason(c, state, lookup) !== null) n += 1;
  return n + unplaced(entries, lookup).length;
}
