/**
 * Street drugs (#611, Core Rulebook PDF p.228, p.353, p.358): a dose out of an Airhypo has its Primary Effect at once and for some hours; another
 * dose makes it last longer. When it is over, whoever took it resists the Secondary Effect, an addiction until therapy (#556). Hours and DV are
 * read from the live catalog text of the drug; a text that leaves one out is no dose the app can give (#252). Pure, server and UI.
 *
 * Not the poisons and drugs of p.182 (`combat/doses.ts`), which are resisted at once. What a drug does: `drugEffects.ts` (#612).
 */
import { dedupNameKey } from '../types/gamedata.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { dateText } from './calendar.js';

export interface StreetDrug { /** How long the Primary Effect lasts. */ hours: number; /** Of the Secondary Effect. */ dv: number }
/** A drug in somebody: what is left of its Primary Effect. `humanity` (#612): what its doses took from the character, until its Secondary Effect is settled. */
export interface ActiveDrug { name: string; hours_left: number; humanity?: number }
const HELD_MAX = 1000;

/** Invented caps. */
export const DRUG_LIMITS = Object.freeze({ active: 10, hours: 365 * 24, name: 100 });

export const DRUG_ERRORS = Object.freeze({
  /** 400s */
  INVALID: 'Invalid street drug',
  AIRHYPO_ONLY: 'A dose is forced on somebody with an Airhypo, in one Melee Attack of its own that is not aimed',
  NO_DOSE: 'An Airhypo deals no damage: choose the dose it gives',
  /** 409s */
  UNREADABLE: 'The catalog does not say how long this drug lasts or what DV its Secondary Effect has. Settle it at the table',
  UNKNOWN: 'The catalog knows no street drug of this name',
  NO_AIRHYPO: 'It takes a working Airhypo',
  AIRHYPO_OUT: 'The Airhypo does not work or is not in your hands',
  FULL: 'There are too many drugs in them already',
  TOO_LONG: 'This drug lasts longer than the app can count already',
  NOT_ON: 'This drug is not in them',
  DEFENSE: 'A Defense or a vehicle is a machine: drugs do nothing to it',
  MACHINE: 'Nothing of them is flesh: drugs do nothing',
  /** The window's own */
  FAILED: 'The dose could not be given',
});

const TEXT_MAX = 2000;
const LASTS_RE = /\bPrimary Effect:? *\(?Lasts (\d{1,3}) Hours?\b/gi;
const SECONDARY_RE = /\bSecondary Effect \(DV ?(\d{1,2})\)/gi;

export function readStreetDrug(description: unknown): StreetDrug | null {
  if (typeof description !== 'string') return null;
  const text = description.slice(0, TEXT_MAX);
  const [hours, dvs] = [LASTS_RE, SECONDARY_RE].map((re) => [...text.matchAll(re)].map((m) => Number(m[1])));
  return hours.length === 1 && dvs.length === 1 && hours[0] >= 1 && hours[0] <= 168 && dvs[0] >= 1 && dvs[0] <= 40 ? { hours: hours[0], dv: dvs[0] } : null;
}

/** The text says that it gives one dose, to who wants it and to who does not. */
export function isAirhypo(description: unknown): boolean {
  if (typeof description !== 'string') return false;
  const text = description.slice(0, TEXT_MAX);
  return /\bsingle dose of a desired drug to a willing target\b/i.test(text) && /\bMelee Weapon Attack\b/i.test(text) && /\bunwilling target\b/i.test(text);
}

/** As it is stored and told: it also stands in prompts. */
export const drugName = (raw: unknown): string => (typeof raw === 'string'
  ? capCodePoints(stripInvisible(raw.slice(0, 1000).replace(/\s+/g, ' ')).replace(/[<>\s]+/g, ' ').trim(), DRUG_LIMITS.name).trim() : '');

/** The stored list (untrusted): one entry per drug; whatever is not one is left out. */
export function readActiveDrugs(raw: unknown): ActiveDrug[] {
  const out = new Map<string, ActiveDrug>();
  for (const entry of Array.isArray(raw) ? raw.slice(0, DRUG_LIMITS.active) : []) {
    const o = asObject(entry);
    const name = drugName(ownValue(o, 'name'));
    const hours = ownValue(o, 'hours_left');
    if (name === '' || typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > DRUG_LIMITS.hours) continue;
    const held = ownValue(o, 'humanity');
    const humanity = typeof held === 'number' && Number.isInteger(held) && held >= 1 ? { humanity: Math.min(held, HELD_MAX) } : {};
    if (!out.has(dedupNameKey(name))) out.set(dedupNameKey(name), { name, hours_left: hours, ...humanity });
  }
  return [...out.values()];
}

/** The list with one more dose, which adds its whole duration to what is left; or why not. */
export function withDose(list: readonly ActiveDrug[], name: string, hours: number): ActiveDrug[] | string {
  const key = dedupNameKey(name);
  const before = list.find((d) => dedupNameKey(d.name) === key);
  if (!before) return list.length >= DRUG_LIMITS.active ? DRUG_ERRORS.FULL : [...list, { name, hours_left: hours }];
  const left = before.hours_left + hours;
  return left > DRUG_LIMITS.hours ? DRUG_ERRORS.TOO_LONG : list.map((d) => (d === before ? { ...d, hours_left: left } : d));
}

/** Those whose Primary Effect ends within these hours, in the order in which they end, and what is left of the others. */
export function afterHours(list: readonly ActiveDrug[], hours: number): { over: ActiveDrug[]; left: ActiveDrug[] } {
  return {
    over: list.filter((d) => d.hours_left <= hours).sort((a, b) => a.hours_left - b.hours_left),
    left: list.filter((d) => d.hours_left > hours).map((d) => ({ ...d, hours_left: d.hours_left - hours })),
  };
}

// ── Requests ─────────────────────────────────────────────────────────────────

/** Out of the character's own things, for themself or somebody willing; or a drug the table says the character got from somebody else. */
export type DrugRequest = { item: string; patient?: string } | { name: string };

const only = (o: object, ...keys: string[]): boolean => Object.keys(o).every((k) => k === 'campaign_id' || keys.includes(k));
const nameOf = (o: object): string | null => {
  const name = ownValue(o, 'name');
  return typeof name === 'string' && name.trim() !== '' && name.length <= 200 ? name.trim() : null;
};

export function readDrugRequest(body: unknown, isId: (v: string) => boolean): DrugRequest | null {
  const o = asObject(body);
  if (!o) return null;
  if (Object.hasOwn(o, 'name')) {
    const name = only(o, 'name') ? nameOf(o) : null;
    return name === null ? null : { name };
  }
  const [item, patient] = [ownValue(o, 'item_id'), ownValue(o, 'patient_id')];
  if (!only(o, 'item_id', 'patient_id') || typeof item !== 'string' || !isId(item)) return null;
  if (patient === undefined) return { item };
  return typeof patient === 'string' && isId(patient) ? { item, patient } : null;
}
/** A drug the table takes back: out of a combatant, or out of the character. */
export function readDrugOver(body: unknown, isId: (v: string) => boolean): { name: string; combatant?: string } | null {
  const o = asObject(body);
  const name = o && only(o, 'name', 'combatant_id') ? nameOf(o) : null;
  const combatant = ownValue(o, 'combatant_id');
  if (name === null || (combatant !== undefined && !(typeof combatant === 'string' && isId(combatant)))) return null;
  return { name, ...(typeof combatant === 'string' ? { combatant } : {}) };
}

// ── What is said about it ────────────────────────────────────────────────────

/** A dose that landed. `hours_left`: with what was in them before; absent for an NPC, whose drugs last for the fight. */
export interface Dosed {
  name: string; drug: string; hours_left?: number;
  /** #612: what the dose took; as dice when the app keeps no Humanity for this character. */
  humanity?: number | string;
}
/** A Primary Effect that is over. `check` null: nobody knows the WILL. `clean`: in the year after therapy, so it failed without a roll. */
export interface DrugOver {
  drug: string;
  dv?: number;
  check: { total: number; passed: boolean } | null;
  clean?: true;
  /** `new`: addicted from now on; `already`: they were; `full`: the list on the sheet has no room. */
  addicted?: 'new' | 'already' | 'full';
  /** #612: what its doses took, and whether it came back. */
  humanity?: number;
  returned?: boolean;
}

/** What is in the character, with the game time at which each Primary Effect ends. */
export interface StreetDrugView extends ActiveDrug { ends: string }
/** A dose the character owns. */
export interface DrugDose extends StreetDrug { inventory_id: string; name: string; quantity: number }
/** The Airhypo to use; `problem`: why it cannot be used now. */
export interface AirhypoView { inventory_id: string; problem?: string }

/** The list on the sheet with one more addiction, or why it stays as it is. */
export function withAddiction(list: readonly string[], drug: string, max: number): { addicted: NonNullable<DrugOver['addicted']>; list: string[] } {
  if (list.some((a) => dedupNameKey(a) === dedupNameKey(drug))) return { addicted: 'already', list: [...list] };
  return list.length >= max ? { addicted: 'full', list: [...list] } : { addicted: 'new', list: [...list, drug] };
}

const hoursText = (n: number): string => `${n} ${n === 1 ? 'hour' : 'hours'}`;
const costText = (humanity: Dosed['humanity']): string => (humanity === undefined ? '' : typeof humanity === 'number' ? ` It costs ${humanity} Humanity for now.` : ` It costs ${humanity} Humanity: settle it at the table.`);
export const dosedText = ({ name, drug, hours_left, humanity }: Dosed): string => `${name} is on ${drug} now${hours_left === undefined ? '' : `: the Primary Effect lasts ${hoursText(hours_left)}`}.${costText(humanity)}`;

/** What is in the character, for the sheet. */
export const streetDrugText = ({ name, hours_left, ends, humanity }: StreetDrugView): string => `${name}: ${hoursText(hours_left)} left, until ${dateText(ends.slice(0, 10))}${humanity === undefined ? '' : `, ${humanity} Humanity at stake`}`;

/** A longer name is cut here, so that the sentence fits into an event of the sheet (`EVENT_NAME_MAX`). */
const NAME_IN_TEXT = 70;
export function drugOverText({ drug: name, dv, check, clean, addicted, humanity, returned }: DrugOver): string {
  const back = humanity === undefined ? '' : returned ? ` ${humanity} Humanity comes back.` : ` ${humanity} Humanity stays lost.`;
  const drug = capCodePoints(name, NAME_IN_TEXT);
  const start = `${drug} wears off. Secondary Effect`;
  if (check === null && !clean) return `${start}: nobody knows the WILL or the DV. Settle it at the table.${back}`;
  const roll = clean ? `${start}: failed, less than a year after therapy` : `${start}: WILL + Resist Torture/Drugs ${check!.total} vs DV ${dv}, ${check!.passed ? 'resisted' : 'failed'}`;
  if (addicted === undefined) return `${roll}.${back}`;
  return `${roll}. ${addicted === 'new' ? `Addicted to ${drug} until therapy.` : addicted === 'already' ? `Still addicted to ${drug}.` : `Addicted to ${drug}, but the list on the sheet is full: note it yourself.`}${back}`;
}
