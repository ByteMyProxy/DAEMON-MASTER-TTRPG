/**
 * Stasis gear (#540, Core Rulebook PDF p.150, p.353-354): a Cryopump or a Cryotank keeps somebody out of it and alive. What a device does is
 * read from its catalog text at use time; a text that does not say all of it makes the device unusable here, never a default (#252). Pure,
 * server and UI.
 */
import type { RollModifier } from '../dice/modifiers.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { isValidUUID } from '../utils/uuid.js';

/** Given to Medtechs only, one level for each point of Medicine put into it (p.150). */
export const STASIS_SKILL = 'Medical Tech';
export const STASIS_KINDS = ['pump', 'tank'] as const;
export type StasisKind = (typeof STASIS_KINDS)[number];

export const STASIS_ERRORS = {
  /** 400s */
  INVALID: 'Invalid stasis request',
  DEVICE: 'Your character needs a device of their own: choose it',
  LEVEL: `Their ${STASIS_SKILL} is 1 to the Rank of their Medicine: type it`,
  /** 409s */
  MEDTECH: 'Only a Medtech can operate it: their Role has to be entered',
  NOT_GEAR: 'This is no Cryopump or Cryotank the rulebook data describes',
  NO_DATA: 'The rulebook data for this device is missing: import the Core Rulebook first',
  SELF: 'Nobody can put themselves into stasis',
  ALREADY: 'They are in stasis already',
  NOT_IN: 'They are not in stasis',
  AWAKE: 'They are awake: it takes somebody willing or Unconscious',
  TEAM: 'The team brings a Cryopump',
  EMPTY: 'The Cryopump has no charge left: refuel it',
  FULL: 'The Cryopump does not take that many charges',
  OCCUPIED: 'Somebody is in it',
  BROKEN: 'It is broken',
  SHORTED: 'An EMP put this device out of order',
  NOT_BROKEN: 'It is not broken',
  SAVE: 'In stasis nobody rolls Death Saves',
  INSIDE: 'They are in stasis: nobody gets hold of them',
  OUT: 'The character is in stasis',
  PUSHED: 'Somebody in stasis cannot push on',
  FAILED: 'The stasis could not be changed',
} as const;

/** What the text of a device says. `hours`: how long the charge of a pump lasts; `healing`: times the normal rate. */
export type StasisGear =
  | { kind: 'pump'; hp: number; charges: number; hours: number; refuel_eb: number }
  | { kind: 'tank'; hp: number; dv: number; healing: number };

const HOURS: Readonly<Record<string, number>> = { day: 24, week: 168 };
const between = (n: number, lo: number, hi: number): boolean => Number.isInteger(n) && n >= lo && n <= hi;

/** Null: no such device, or a text that leaves something out. */
export function readStasisGear(description: unknown): StasisGear | null {
  if (typeof description !== 'string') return null;
  const text = stripInvisible(description.slice(0, 4000)).replace(/\s+/g, ' ');
  const number = (pattern: RegExp): number => Number(pattern.exec(text)?.[1]?.replace(/,/g, '') ?? NaN);
  const hp = number(/considered to be behind a piece of cover that has (\d{1,3}) HP/i);
  if (!between(hp, 1, 200) || !/who is not a Medtech cannot operate/i.test(text)) return null;
  const dv = number(/DV ?(\d{1,2}) Medical Tech Check/i);
  if (between(dv, 1, 30) && /heal at (?:double|twice) the normal rate/i.test(text)) return { kind: 'tank', hp, dv, healing: 2 };
  const charges = number(/has only (\d{1,2}) charges?\b/i);
  const refuel = number(/Refueling a [a-z ]{1,40} costs ([\d,]{1,7}) ?eb/i);
  const hours = HOURS[/no longer roll any Death Saves for up to a (day|week)\b/i.exec(text)?.[1].toLowerCase() ?? ''];
  return between(charges, 1, 20) && between(refuel, 1, 100000) && hours !== undefined ? { kind: 'pump', hp, charges, hours, refuel_eb: refuel } : null;
}

/** Server-only keys of a device's inventory row: the charges left (absent: all), and that it was shot to pieces. */
export const CHARGES_KEY = 'stasis_charges';
export const STASIS_BROKEN_KEY = 'stasis_broken';
export const isDeviceBroken = (itemData: unknown): boolean => ownValue(asObject(itemData), STASIS_BROKEN_KEY) === true;
export function chargesLeft(itemData: unknown, gear: StasisGear): number {
  if (gear.kind !== 'pump') return 0;
  const stored = ownValue(asObject(itemData), CHARGES_KEY);
  return typeof stored === 'number' && between(stored, 0, gear.charges) ? stored : gear.charges;
}

/** Server-owned: on the world-state character, or among the conditions of an NPC in the fight. `item`: the row of the character's own device. */
export interface Stasis { kind: StasisKind; name: string; hp: number; max: number; item?: string; hours?: number; healing?: number }

/** Also stands in prompts; brackets go last, `stripInvisible` can make one. */
const cleanName = (raw: unknown): string => (typeof raw === 'string' ? capCodePoints(stripInvisible(raw.slice(0, 400)).replace(/[<>\s]+/g, ' ').trim(), 60).trim() : '');

/** The stay a device begins. */
export const stasisIn = (gear: StasisGear, name: string, item?: string): Stasis => ({
  kind: gear.kind, name: cleanName(name) || 'Device', hp: gear.hp, max: gear.hp, ...(item === undefined ? {} : { item }),
  ...(gear.kind === 'pump' ? { hours: gear.hours } : { healing: gear.healing }),
});

/** Null: not in stasis, or nothing that can be read. */
export function readStasis(raw: unknown): Stasis | null {
  const o = asObject(raw);
  const kind = STASIS_KINDS.find((k) => k === ownValue(o, 'kind'));
  const name = cleanName(ownValue(o, 'name'));
  const int = (key: string, lo: number, hi: number): number | undefined => {
    const v = ownValue(o, key);
    return typeof v === 'number' && between(v, lo, hi) ? v : undefined;
  };
  const max = int('max', 1, 200);
  const hp = max === undefined ? undefined : int('hp', 1, max);
  const [hours, healing, item] = [int('hours', 1, 8760), int('healing', 1, 4), ownValue(o, 'item')];
  if (!kind || name === '' || max === undefined || hp === undefined || (kind === 'pump' && hours === undefined)) return null;
  return { kind, name, hp, max, ...(isValidUUID(item as string) ? { item: item as string } : {}), ...(hours === undefined ? {} : { hours }), ...(healing === undefined ? {} : { healing }) };
}

/** The level the operator has: the stored one, else what was typed, at most the Rank of their Medicine; null: neither. */
export function stasisLevel(stored: number | undefined, typed: number | undefined, rank: number | undefined): number | null {
  if (stored !== undefined && stored >= 1) return stored;
  return typed !== undefined && between(typed, 1, Math.min(10, rank ?? 10)) ? typed : null;
}

export interface StasisRequest {
  /** A row of the fight; absent: the character. */
  patient?: string;
  /** A device of the character's; absent: `gear`, one the operator brings along. */
  item?: string;
  gear?: StasisKind;
  /** Who operates it: somebody in the fight, or an NPC of the campaign who is not; neither: the character. */
  combatant?: string;
  treater?: string;
  tech?: number;
  level?: number;
  /** Somebody who is awake lets it happen. */
  willing?: true;
}

/** The body of `POST /api/game/stasis` next to `campaign_id`; null: refused. */
export function readStasisRequest(raw: unknown): StasisRequest | null {
  const o = asObject(raw);
  const known = ['campaign_id', 'patient_id', 'item_id', 'gear', 'combatant_id', 'treater_id', 'actor_tech', 'skill_level', 'willing'];
  if (!o || Object.keys(o).some((k) => !known.includes(k))) return null;
  const [patient, item, combatant, treater] = ['patient_id', 'item_id', 'combatant_id', 'treater_id'].map((k) => ownValue(o, k));
  if ([patient, item, combatant, treater].some((id) => id !== undefined && !isValidUUID(id as string))) return null;
  const gear = STASIS_KINDS.find((k) => k === ownValue(o, 'gear'));
  const [tech, level, willing] = [ownValue(o, 'actor_tech'), ownValue(o, 'skill_level'), ownValue(o, 'willing')];
  if ((ownValue(o, 'gear') !== undefined && !gear) || (item === undefined) === (gear === undefined) || (combatant !== undefined && treater !== undefined)) return null;
  if ((tech !== undefined && !(typeof tech === 'number' && between(tech, 1, 20))) || (level !== undefined && !(typeof level === 'number' && between(level, 1, 10)))) return null;
  if (willing !== undefined && willing !== true) return null;
  const id = (key: string, value: unknown) => (value === undefined ? {} : { [key]: (value as string).toLowerCase() });
  return {
    ...id('patient', patient), ...id('item', item), ...id('combatant', combatant), ...id('treater', treater), ...(gear ? { gear } : {}),
    ...(tech === undefined ? {} : { tech: tech as number }), ...(level === undefined ? {} : { level: level as number }), ...(willing ? { willing } : {}),
  };
}

const hoursText = (hours: number): string => (hours >= 24 ? `${Math.floor(hours / 24)} ${hours < 48 ? 'day' : 'days'}` : `${hours} ${hours === 1 ? 'hour' : 'hours'}`);
export const stasisLine = (s: Stasis): string => `In stasis: ${s.name}, HP ${s.hp}/${s.max}${s.hours === undefined ? '' : `, ${hoursText(s.hours)} left`}`;

/** What a device took in place of whoever is in it. */
export const deviceText = (d: { name: string; hp_before: number; hp_after: number; destroyed: boolean }): string =>
  `${d.name} takes it: HP ${d.hp_before} → ${d.hp_after}${d.destroyed ? ', destroyed: they are out of stasis' : ''}.`;

export const stasisOverText = (device: string): string => `The charge of the ${device} is used up: they are out of stasis.`;

/** One line for the log. */
export function stasisText({ patient, by, device, success, roll, dv, applied_modifiers: terms }: { patient: string; by: string; device: string; success: boolean; roll?: number; dv?: number; applied_modifiers?: readonly RollModifier[] }): string {
  const check = roll === undefined ? '' : ` ${STASIS_SKILL} ${roll}${terms?.length ? ` (${terms.map((t) => `${t.label} ${t.value > 0 ? '+' : ''}${t.value}`).join(', ')})` : ''} vs DV ${dv}:`;
  return `${by} puts ${patient} into a ${device}:${check} ${success ? 'in stasis' : 'it does not work'}.`;
}
