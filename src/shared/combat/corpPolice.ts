/**
 * #640: where the Threat Rating is Corporate, a fight brings Corporate police: a die says after how many Rounds, and they want everybody with a
 * weapon (Core Rulebook PDF p.418). Who they are is an entry of the encounter tables, read when they come. The player never learns the number,
 * the GM only that they are on their way. Pure.
 */
import { dedupNameKey, type EncounterRow, type EncounterTable } from '../types/gamedata.js';
import { capCodePoints } from '../utils/displayText.js';
import { asObject, ownValue, parseJsonObject } from '../utils/rawObject.js';
import { COMBATANT_LIMITS } from './combatants.js';
import { fightGroups, placedLines, plain, type FightGroups } from './encounterRoll.js';
import type { EncounterCatalog } from './encounters.js';
import { fitsPrompt } from '../utils/promptBytes.js';

export const POLICE_DIE = 10;
/** The title of their entry in each of the three tables. */
const TITLE = 'Corporate Guards';
/** Without a usable entry they are here all the same, and nobody is invented (#252). */
export const NOBODY_READY = `${TITLE} (not in the catalog): the GM says who and how many`;
export const POLICE_LIMITS = Object.freeze({ lines: 24, line: 400 });
export const POLICE_GM_BYTES = 2048;

/**
 * `encounters.corp_police`: `round`: the one they come with; `here`: since when they are, their rows, and in a line each whoever the player has to
 * add by hand. Server-only, gone with the fight.
 */
export interface PoliceCall { round: number; here?: { round: number; ids: string[]; left: string[] } }

/** The fight breaks out with Round 1: so many whole Rounds later, as Trauma Team is counted (#542). */
export const policeCall = (roll: number): PoliceCall => ({ round: 1 + roll });

export const policeDue = (call: PoliceCall | null, round: number | null): boolean => call !== null && !call.here && round !== null && round >= call.round;

/** They are here. There is always somebody: on the board, or named. */
export function policeHere(call: PoliceCall, round: number, ids: readonly string[], left: readonly string[]): PoliceCall {
  const lines = left.map(plain).filter((l) => l !== '').slice(0, POLICE_LIMITS.lines).map((l) => capCodePoints(l, POLICE_LIMITS.line));
  return { round: call.round, here: { round, ids: ids.slice(0, COMBATANT_LIMITS.combatants), left: ids.length + lines.length === 0 ? [NOBODY_READY] : lines } };
}

const texts = (v: unknown, most: number, longest: number): string[] | null =>
  (Array.isArray(v) && v.length <= most && v.every((t) => typeof t === 'string' && t !== '' && Array.from(t).length <= longest) ? [...v] as string[] : null);

/** The stored call; null for none, or for anything `policeCall` and `policeHere` do not write. */
export function readPolice(json: unknown): PoliceCall | null {
  const o = parseJsonObject(json);
  const [round, rawHere] = [ownValue(o, 'round'), ownValue(o, 'here')];
  if (typeof round !== 'number' || !Number.isInteger(round) || round < 2 || round > 1 + POLICE_DIE) return null;
  if (rawHere === undefined) return { round };
  const here = asObject(rawHere);
  const since = ownValue(here, 'round');
  const [ids, left] = [texts(ownValue(here, 'ids'), COMBATANT_LIMITS.combatants, 100), texts(ownValue(here, 'left'), POLICE_LIMITS.lines, POLICE_LIMITS.line)];
  if (typeof since !== 'number' || !Number.isSafeInteger(since) || since < round || !ids || !left) return null;
  return { round, here: { round: since, ids, left } };
}

export const policeRow = (rows: readonly EncounterRow[], table: EncounterTable): EncounterRow | undefined =>
  rows.find((r) => r.table === table && dedupNameKey(r.title) === dedupNameKey(TITLE));

/** The people of their entry; a group without a name of its own goes by the entry's. */
export function policeGroups(row: EncounterRow | undefined, c: EncounterCatalog): FightGroups {
  if (!row) return { specs: [], left: [] };
  const { specs, left } = fightGroups(row, {}, c);
  return { specs: specs.map((s) => ({ ...s, name: s.name ?? TITLE })), left };
}

/** Everybody in a line each, for when none of them can be put on the board. */
export const policeLines = ({ specs, left }: FightGroups): string[] => [...placedLines(specs), ...left];

export interface PoliceView { since: number; left: string[] }
/** What the player's window gets: nothing until they are here. */
export const policeView = (call: PoliceCall | null): PoliceView | undefined => call?.here && { since: call.here.round, left: call.here.left };

export type GMPolice = string | { here_since_round: number; they_want: string; not_on_the_board?: string[]; more?: true };
/** `[WORLD STATE].combat.corporate_police`, within `POLICE_GM_BYTES`. */
export function policeForGM(call: PoliceCall | null): GMPolice | undefined {
  if (!call) return undefined;
  if (!call.here) return 'on their way because of this fight; never say that a count runs or when they will be here';
  const base = { here_since_round: call.here.round, they_want: 'everybody at the scene with a weapon killed or detained' };
  const kept: string[] = [];
  for (const line of call.here.left) {
    if (!fitsPrompt({ ...base, not_on_the_board: [...kept, line], more: true }, POLICE_GM_BYTES)) break;
    kept.push(line);
  }
  return { ...base, ...(kept.length > 0 ? { not_on_the_board: kept } : {}), ...(kept.length < call.here.left.length ? { more: true } : {}) };
}

/** For the model that plays the Turn of one of them. */
export const POLICE_NOTE = 'of the Corporate police who came because of the fight, with colleagues, whom they never attack: they kill or detain everybody with a weapon who is not one of them';
