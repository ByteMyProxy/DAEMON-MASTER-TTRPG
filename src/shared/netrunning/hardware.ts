/**
 * Cyberdeck hardware (#571, Core PDF p.209, p.369): what a piece does, read from the catalog row's own text at use time.
 * Wording this cannot read means no effect, never a guess (#252). Pure: server and UI share it.
 */
import type { NetrunnerProgram } from '../types/gamedata.js';
import { ownValue, parseJsonObject } from '../utils/rawObject.js';
import { installedOn, savedIn, type DeckRow, type ProgramOf } from './deck.js';
import type { ProgramLookup } from './programEffects.js';

/** How far away an access point can be without a Range Upgrade, in metres (Core PDF p.199). */
export const ACCESS_RANGE_M = 6;

export interface HardwareEffect {
  /** Keeps programs that would be Destroyed (Backup Drive). */
  saves?: true;
  /** DV to get past the lock without its key (DNA Lock). */
  lockDv?: number;
  /** Only Black ICE can disable the deck (Hardened Circuitry). Shown only: no effect in the app disables a deck. */
  hardened?: true;
  /** No program sets it on fire (Insulated Wiring). */
  insulated?: true;
  /** No program forces the runner out (KRASH Barrier). */
  stays?: true;
  /** Access point range in metres (Range Upgrade). */
  rangeM?: number;
}

const TEXT_MAX = 2000;
const SAVES_RE = /\bsaves?\b[^.]{0,20}\bnon-black ice\b[^.]{0,80}\bprograms\b[^.]{0,20}\bdestroyed\b/i;
const LOCK_RE = /\block(?:ed)?\b[\s\S]{0,400}\bDV ?(\d{1,2}) electronics\/security tech\b/i;
const HARDENED_RE = /\bcannot be\b[^.]{0,80}\b(?:disabled|inoperable|destroyed)\b[^.]{0,40}\bEMP\b/i;
const INSULATED_RE = /\bcannot catch fire\b/i;
const STAYS_RE = /\bimmune to\b[^.]{0,60}\bjack out\b/i;
const RANGE_RE = /\baccess point\b[^.]{0,30}\b(\d{1,2}) ?m(?:et(?:er|re)s?)?\b/i;

export function readHardware(row: NetrunnerProgram | undefined | null): HardwareEffect {
  // #258 example rows carry placeholder text, not rulebook data
  if (!row || row.type !== 'hardware' || row.source === 'template') return {};
  const text = [row.effect, row.notes].map((t) => (typeof t === 'string' ? t.slice(0, TEXT_MAX) : '')).join('. ');
  const dv = Number(LOCK_RE.exec(text)?.[1] ?? 0);
  const range = Number(RANGE_RE.exec(text)?.[1] ?? 0);
  return {
    ...(SAVES_RE.test(text) ? { saves: true } : {}),
    ...(dv > 0 ? { lockDv: dv } : {}),
    ...(HARDENED_RE.test(text) ? { hardened: true } : {}),
    ...(INSULATED_RE.test(text) ? { insulated: true } : {}),
    ...(STAYS_RE.test(text) ? { stays: true } : {}),
    ...(range > ACCESS_RANGE_M ? { rangeM: range } : {}),
  };
}

/** What a piece does, in a few fixed words; none when its text cannot be read. */
export function hardwareNotes(row: NetrunnerProgram | undefined | null): string[] {
  const effect = readHardware(row);
  return [
    ...(effect.saves ? ['Saves a program that would be Destroyed'] : []),
    ...(effect.lockDv ? ['Locks the deck to its owner'] : []),
    ...(effect.hardened ? ['Only Black ICE can disable the deck'] : []),
    ...(effect.insulated ? ['The deck cannot catch fire'] : []),
    ...(effect.stays ? ['No program can force a Jack Out'] : []),
    ...(effect.rangeM ? [`Access point up to ${effect.rangeM} m away`] : []),
  ];
}

/** The first piece of a deck that does one thing, or undefined. */
export const pieceThat = <T extends { name: string }>(pieces: readonly T[] | undefined, does: keyof HardwareEffect, lookup: ProgramLookup): T | undefined =>
  pieces?.find((p) => readHardware(lookup(p.name))[does] !== undefined);

/** How far away an access point can be with these pieces, in metres. */
export const accessRangeM = (pieces: readonly { name: string }[] | undefined, lookup: ProgramLookup): number =>
  Math.max(ACCESS_RANGE_M, ...(pieces ?? []).map((p) => readHardware(lookup(p.name)).rangeM ?? 0));

/** Pieces that work on a deck: installed, their hour over. */
const working = <R extends DeckRow>(rows: readonly R[], deckId: string, programOf: ProgramOf, does: keyof HardwareEffect): R[] =>
  installedOn(rows, deckId).filter(({ row, job }) => job?.kind !== 'install' && readHardware(programOf(row))[does] !== undefined).map(({ row }) => row);

/** The locks on a deck that answer to somebody else (a lock without an owner answers to whoever has the deck). */
export function foreignLocks<R extends DeckRow>(rows: readonly R[], deckId: string, characterId: string, programOf: ProgramOf): R[] {
  return working(rows, deckId, programOf, 'lockDv').filter((row) => {
    const owner = ownValue(parseJsonObject(row.item_data), 'locked_to');
    return typeof owner === 'string' && owner !== characterId;
  });
}

/** What the Backup Drives on a deck hold, oldest first. */
export function savedOnDeck<R extends DeckRow>(rows: readonly R[], deckId: string, programOf: ProgramOf): R[] {
  return working(rows, deckId, programOf, 'saves').flatMap((drive) => savedIn(rows, drive.id));
}
