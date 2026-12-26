/**
 * Harvesting cyberware from a corpse (#558, Core Rulebook PDF p.227). The GM offers what is in the body (a `HARVEST` fence), the
 * player takes a piece, the server reads the stored message and rolls. Pure: server and renderer share it. Fence text is untrusted.
 */
import type { CyberwareLookup } from '../data/cyberwareInstall.js';
import { isChip } from '../data/quickChange.js';
import { limbKindOf } from '../data/cyberwarePrereqs.js';
import { KEY_DENY } from '../data/catalogGuards.js';
import { readFence, withoutFences } from '../utils/chatFence.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { asObject, ownValue } from '../utils/rawObject.js';

const FENCE = 'HARVEST';
/** Invented caps: pieces per body, characters of a name. */
export const HARVEST_LIMITS = { pieces: 6, name: 200 } as const;

export const HARVEST_ERRORS = Object.freeze({
  NOT_NEWEST: 'Only the body in the newest message of the GM can be harvested',
  NOTHING: 'This message offers no such cyberware',
  TAKEN: 'This piece was already taken',
  UNKNOWN: 'This cyberware is not in the catalog',
  SURGEON: 'Harvesting this takes a Medtech',
  NOT_NEEDED: 'This comes off with an Action, without a surgeon',
  NO_CHARACTER: 'This campaign has no character with an inventory. Assign the character again.',
});

export interface HarvestPiece { name: string; /** A Cyberarm on a Quick Change Mount. */ quick_change?: true }

/** The pieces of the first valid `HARVEST` fence, null without one. An unreadable entry is left out. */
export const readHarvestFence = (text: string): HarvestPiece[] | null => readFence(text, FENCE, (block) => {
  const list = ownValue(block, 'cyberware');
  if (!Array.isArray(list)) return null;
  const pieces = list.slice(0, HARVEST_LIMITS.pieces).flatMap((entry): HarvestPiece[] => {
    const raw = ownValue(asObject(entry), 'name');
    if (typeof raw !== 'string' || raw.length > HARVEST_LIMITS.name) return [];
    const name = capCodePoints(stripInvisible(raw.replace(/\s/g, ' ')).replace(/\s+/g, ' ').trim(), HARVEST_LIMITS.name).trim();
    if (name === '' || /[<>]/.test(name) || KEY_DENY.has(name.toLowerCase()) || KEY_DENY.has(name)) return [];
    return [{ name, ...(ownValue(asObject(entry), 'quick_change') === true ? { quick_change: true as const } : {}) }];
  });
  return pieces.length > 0 ? pieces : null;
});

export const withoutHarvestFences = (text: string): string => withoutFences(text, FENCE);

/** A Cyberarm the GM says is on a Quick Change Mount. */
export const isQuickArm = (piece: HarvestPiece, lookup: CyberwareLookup): boolean =>
  piece.quick_change === true && lookup(piece.name)?.foundational === true && limbKindOf(piece.name) === 'arm';

/** Whether it comes off with an Action instead of surgery: a chip, or such an arm. */
export function comesOffFree(piece: HarvestPiece, lookup: CyberwareLookup): boolean {
  const rules = lookup(piece.name);
  return rules !== undefined && (isChip(rules, lookup) || isQuickArm(piece, lookup));
}

/** World-state `harvest`: the last body something was taken from. */
export interface HarvestRecord {
  message_id: string;
  /** ISO time of the last piece. */
  at: string;
  /** The names offered; absent once the character has left the campaign. */
  offered?: string[];
  taken: { index: number; success: boolean }[];
}

/** Whether nothing can be taken from this message any more: a later one's body was harvested (a deleted session makes an old one the newest). */
export const harvestPast = (done: HarvestRecord | undefined, message: { id: string; created_at: string }): boolean =>
  done !== undefined && done.message_id !== message.id && Date.parse(message.created_at) <= Date.parse(done.at);

/** What the GM reads of that body. */
export function harvestForGM(done: HarvestRecord | undefined): { taken: { cyberware: string; intact: boolean }[]; left: string[] } | undefined {
  if (!done?.offered) return undefined;
  const offered = done.offered;
  return {
    taken: done.taken.flatMap((t) => (offered[t.index] === undefined ? [] : [{ cyberware: offered[t.index], intact: t.success }])),
    left: offered.filter((_, i) => !done.taken.some((t) => t.index === i)),
  };
}
