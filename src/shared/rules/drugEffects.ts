/**
 * What street drugs do (#612, Core Rulebook PDF p.228-230, p.358-359): while their Primary Effect lasts, and to whoever is addicted to them.
 * Everything is read from the catalog text of the drug when it is asked for; a sentence with a number that the app does not know gives
 * nothing and is said to be the table's (#252). Pure, server and UI. Doses, hours and the Secondary Effect's check: `streetDrugs.ts`.
 */
import { readAddictions } from '../data/sheetNotes.js';
import { bonusesFor, bonusSkills } from '../data/skillBonus.js';
import { cleanModifierLabel, type RollModifier } from '../dice/modifiers.js';
import { dedupNameKey } from '../types/gamedata.js';
import { capCodePoints } from '../utils/displayText.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { parseHumanityLoss, type HlDice } from './humanity.js';
import { drugName, readActiveDrugs, readStreetDrug, type StreetDrug } from './streetDrugs.js';

/** The STATs `effectiveStat` can move. */
const DRUG_STATS = ['INT', 'REF', 'DEX', 'MOVE'] as const;
export type DrugStat = (typeof DRUG_STATS)[number];

interface StatRule { stat: DrugStat; value: number; /** Of an addiction: not while the drug is in them. */ unless_on?: true }
interface SkillRule { value: number; list: string }
/** One half of the text: the Primary Effect, or what an addiction does. */
export interface DrugSide {
  stats: StatRule[]; skills: SkillRule[];
  /** Taken with each dose, given back when the Secondary Effect is resisted. */
  humanity?: HlDice;
  painless?: true;
  flash?: true;
  /** Of an addiction: whoever has the drug in them does not flash out. */
  steady?: true;
  feels?: 'paranoid' | 'craving';
  /** It says something in numbers that the app does not know. */
  unread?: true;
}
export interface DrugRules extends StreetDrug { name: string; primary: DrugSide; addicted: DrugSide }

/** What the drugs and addictions of one person do to them now. */
export interface DrugEffects {
  stats: { stat: DrugStat; value: number; drug: string; addicted?: true }[];
  skills: { value: number; skills: string[]; drug: string; addicted?: true }[];
  /** The drug that lets them ignore Seriously Wounded. */
  painless?: string;
  /** The drug that makes them flash out when the GM says so. */
  flash?: string;
  feels: { drug: string; kind: 'paranoid' | 'craving' }[];
  /** Drugs with an effect the app cannot read. */
  unread: string[];
}
export const NO_DRUG_EFFECTS: DrugEffects = Object.freeze({ stats: [], skills: [], feels: [], unread: [] }) as DrugEffects;

/** Invented caps. */
const TEXT_MAX = 2000;
const SENTENCES_MAX = 40;
const VALUE_MAX = 10;
const TERMS_MAX = 3;
const LINES_MAX = 20;
const NAME_MAX = 50;
/** As high as the app takes a STAT (`COMBATANT_LIMITS.stat`). */
const STAT_MAX = 20;

export const FLASH_ERRORS = Object.freeze({
  INVALID: 'Invalid request to flash out',
  NO_CAUSE: 'Nothing makes this combatant flash out',
  LOST: 'This combatant has lost that Action already',
  NOT_IN_FIGHT: 'Flashing out costs an Action only in a fight',
});

const DURING = '(?:For the duration of the Primary Effect, )?';
const ON_IT = 'unless the user is currently experiencing the Primary Effect of [^.]{1,100}';
const LASTS_RE = /^Lasts \d{1,3} Hours?$/i;
const ABOVE_RE = /^This can raise your [A-Z]{2,4} above \d{1,2}$/i;
const RAISE_RE = new RegExp(`^${DURING}(?:the user's|their) ([A-Z]{2,4}) increases by (\\d{1,2}) points?$`, 'i');
const LOWER_RE = new RegExp(`^While addicted, (${ON_IT}, )?their ([A-Z]{2,4}) is lowered by (\\d{1,2}) points?(, ${ON_IT})?$`, 'i');
const GIVES_RE = new RegExp(`^${DURING}(?:In game terms,? )?this gives the user \\+(\\d{1,2}) to the following Skills: (.{1,400})$`, 'i');
const TAKES_RE = /^While addicted, the user (?:[^.+\d-]{1,150} and )?has -(\d{1,2}) to the following Skills: (.{1,400})$/i;
const HUMANITY_RE = /^(?:The )?User takes (\d{1,2}d\d{1,2}) Humanity Loss upon taking a dose, which is returned if the user isn't affected by [^.]{1,100} Secondary Effect$/i;
const PAINLESS_RE = new RegExp(`^${DURING}the user ignores the effects of the Seriously Wounded Wound State$`, 'i');
const FLASH_RE = /\bGM will occasionally tell you when you are "flashing out\b/i;
const NO_ACTION_RE = /\blose your ability to do an Action on a Turn while in this state\b/i;
const STEADY_RE = /\bimmune to "flashing out" while experiencing the Primary Effect\b/i;
const PARANOID_RE = /\bGM will occasionally tell you when you feel paranoid\b/i;
const CRAVING_RE = /\bGM will occasionally tell you when you crave\b/i;

const inRange = (n: number): boolean => n >= 1 && n <= VALUE_MAX;
const statOf = (raw: string): DrugStat | undefined => DRUG_STATS.find((s) => s === raw.toUpperCase());

function readSide(text: string, addiction: boolean): DrugSide {
  const side: DrugSide = { stats: [], skills: [] };
  const sentences = text.split(/\.(?=\s|$)/, SENTENCES_MAX + 1).map((s) => s.trim());
  if (sentences.length > SENTENCES_MAX) return { ...side, unread: true };
  /** One sentence; false: it has a number that is not understood. */
  const read = (s: string): boolean => {
    if (!/\d/.test(s) && !PAINLESS_RE.test(s)) return true;
    const moved = (stat: string, value: number, unless: boolean): boolean => {
      const known = statOf(stat);
      if (!known || !inRange(Math.abs(value))) return false;
      side.stats.push({ stat: known, value, ...(unless ? { unless_on: true as const } : {}) });
      return true;
    };
    const skills = (value: number, list: string): boolean => inRange(Math.abs(value)) && side.skills.push({ value, list }) > 0;
    if (addiction) {
      const lower = LOWER_RE.exec(s);
      if (lower) return moved(lower[2], -Number(lower[3]), lower[1] !== undefined || lower[4] !== undefined);
      const takes = TAKES_RE.exec(s);
      return takes ? skills(-Number(takes[1]), takes[2]) : false;
    }
    if (LASTS_RE.test(s) || ABOVE_RE.test(s)) return true;
    if (PAINLESS_RE.test(s)) { side.painless = true; return true; }
    const raise = RAISE_RE.exec(s);
    if (raise) return moved(raise[1], Number(raise[2]), false);
    const gives = GIVES_RE.exec(s);
    if (gives) return skills(Number(gives[1]), gives[2]);
    const dice = parseHumanityLoss(HUMANITY_RE.exec(s)?.[1])?.dice;
    if (!dice || side.humanity) return false;
    side.humanity = dice;
    return true;
  };
  if (sentences.filter((s) => !read(s)).length > 0) side.unread = true;
  if (FLASH_RE.test(text) && NO_ACTION_RE.test(text)) side.flash = true;
  if (addiction && STEADY_RE.test(text)) side.steady = true;
  if (addiction ? CRAVING_RE.test(text) : PARANOID_RE.test(text)) side.feels = addiction ? 'craving' : 'paranoid';
  return side;
}

/** The whole text of a street drug; null: it is none. */
export function readDrugRules(name: string, description: unknown): DrugRules | null {
  const [drug, shown] = [readStreetDrug(description), drugName(name)];
  if (!drug || shown === '') return null;
  const text = (description as string).slice(0, TEXT_MAX).replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\n[ \t]*[-•] /g, '. ').replace(/\s+/g, ' ').replace(/\.(?: ?\.)+/g, '.');
  const [start, end] = [/\bPrimary Effect:? */i.exec(text)!, /\bSecondary Effect \(DV ?\d{1,2}\):? */i.exec(text)!];
  if (end.index < start.index) return { ...drug, name: shown, primary: { stats: [], skills: [], unread: true }, addicted: { stats: [], skills: [], unread: true } };
  return {
    ...drug, name: shown,
    primary: readSide(text.slice(start.index + start[0].length, end.index), false),
    addicted: readSide(text.slice(end.index + end[0].length), true),
  };
}

export type DrugLookup = (name: string) => DrugRules | undefined;
const lookups = new WeakMap<object, Map<string, DrugRules>>();

/** The street drugs of the catalog's gear by name; read once for each loaded catalog. */
export function drugLookup(gear: readonly { name: string; description?: unknown }[]): DrugLookup {
  let known = lookups.get(gear);
  if (!known) {
    known = new Map();
    for (const item of gear) {
      const rules = readDrugRules(item.name, item.description);
      const key = dedupNameKey(drugName(item.name)); // as the character's list has it
      if (rules && !known.has(key)) known.set(key, rules);
    }
    lookups.set(gear, known);
  }
  const rows = known;
  return (name) => rows.get(dedupNameKey(drugName(name)));
}

/** What is in them and what they are addicted to (both untrusted). An addiction counts when its name is that of a street drug. */
export function streetDrugEffects(who: object | null | undefined, lookup: DrugLookup, skillNames: () => readonly string[]): DrugEffects {
  const record = (who ?? {}) as { street_drugs?: unknown };
  const on = new Set(readActiveDrugs(record.street_drugs).map((d) => dedupNameKey(d.name)));
  const addicted = new Set(readAddictions(record).map(dedupNameKey));
  const keys = [...new Set([...on, ...addicted])];
  if (keys.length === 0) return NO_DRUG_EFFECTS;
  const out: DrugEffects = { stats: [], skills: [], feels: [], unread: [] };
  for (const key of keys) {
    const rules = lookup(key);
    if (!rules) continue;
    const [now, hooked] = [on.has(key), addicted.has(key)];
    const drug = rules.name;
    for (const [side, counts, flag] of [[rules.primary, now, {}], [rules.addicted, hooked, { addicted: true as const }]] as const) {
      if (!counts) continue;
      for (const { stat, value, unless_on } of side.stats) if (!(unless_on && now)) out.stats.push({ stat, value, drug, ...flag });
      let unread = side.unread === true;
      for (const { value, list } of side.skills) {
        const skills = bonusSkills(list, skillNames());
        if (skills.length > 0) out.skills.push({ value, skills, drug, ...flag });
        else unread = true;
      }
      if (side.painless) out.painless ??= drug;
      if (side.feels) out.feels.push({ drug, kind: side.feels });
      if (unread && !out.unread.includes(drug)) out.unread.push(drug);
    }
    const steady = now && hooked && rules.addicted.steady === true;
    if (!steady && ((now && rules.primary.flash) || (hooked && rules.addicted.flash))) out.flash ??= drug;
  }
  return out;
}

/** A STAT with what drugs and addictions do to it: above 8 too, never lowered below 1. */
export function shiftStat(name: string, base: number, stats: DrugEffects['stats']): number {
  const sum = stats.reduce((n, s) => (s.stat === name ? n + s.value : n), 0);
  if (sum === 0) return base;
  return sum > 0 ? Math.max(base, Math.min(STAT_MAX, base + sum)) : Math.max(Math.min(base, 1), base + sum);
}

/** Who flashes out: a combatant by id, or anybody by name; null: no such request. */
export function readFlashRequest(body: unknown, isId: (v: string) => boolean): { id: string } | { name: string } | null {
  const o = asObject(body);
  const [id, name] = [ownValue(o, 'combatant_id'), ownValue(o, 'name')];
  if (!o || Object.keys(o).some((k) => !['campaign_id', 'combatant_id', 'name'].includes(k)) || (id === undefined) === (name === undefined)) return null;
  if (id !== undefined) return typeof id === 'string' && isId(id) ? { id } : null;
  return typeof name === 'string' && name.trim() !== '' && name.length <= 200 ? { name: name.trim() } : null;
}
export const flashText = ({ name, now }: { name: string; now: boolean }): string => `${name} flashes out and loses the Action of ${now ? 'this Turn' : 'their next Turn'}.`;

const short = (drug: string): string => capCodePoints(drug, NAME_MAX);
const cause = ({ drug, addicted }: { drug: string; addicted?: true }): string => (addicted ? `addicted to ${short(drug)}` : short(drug));
const signed = (n: number): string => (n > 0 ? `+${n}` : String(n));

/** The terms of a Skill Check; a specialty has those of its Skill. */
export function drugTerms({ skills }: DrugEffects, skill: string): RollModifier[] {
  return skills.filter((s) => bonusesFor([{ name: s.drug, value: s.value, skills: s.skills }], skill).length > 0)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).slice(0, TERMS_MAX)
    .map((s) => ({ source: 'drug' as const, label: cleanModifierLabel(s.addicted ? `Addicted: ${short(s.drug)}` : s.drug) ?? 'Street drug', value: s.value }));
}

/** Why a STAT is what it is: "[EXAMPLE] Fizz +1". */
export const drugStatNotes = ({ stats }: DrugEffects, stat: string): string[] => stats.filter((s) => s.stat === stat).map((s) => `${cause(s)} ${signed(s.value)}`);

/** What the app applies itself. */
function appliedLines(e: DrugEffects): string[] {
  return [
    ...e.stats.map((s) => `${s.stat} ${signed(s.value)} (${cause(s)})`),
    ...e.skills.map((s) => `${signed(s.value)} to ${s.skills.join(', ')} (${cause(s)})`),
    ...(e.painless ? [`Ignores Seriously Wounded (${short(e.painless)})`] : []),
  ];
}
/** What somebody at the table has to say. */
function toldLines(e: DrugEffects): string[] {
  return [
    ...(e.flash ? [`Flashes out when the GM says so, which costs the Action of that Turn (${short(e.flash)})`] : []),
    ...e.feels.map((f) => (f.kind === 'paranoid' ? `Feels paranoid when the GM says so (${short(f.drug)})` : `Craves ${short(f.drug)} when the GM says so`)),
    ...e.unread.map((d) => `${short(d)} does more than the app can read: settle it at the table`),
  ];
}

/** All of it in short lines, for the sheet and the fight. */
export const drugEffectLines = (e: DrugEffects): string[] => [...appliedLines(e), ...toldLines(e)].slice(0, LINES_MAX);

/** What the app does not do for an NPC: nobody asks it for their checks, and it does not know their addictions. */
export const NPC_DRUG_NOTE = 'Not in the app\'s rolls for them: change the STAT or use Modifiers by hand';

/** How the GM has somebody flash out; undefined: nothing makes them. */
export const flashForGM = ({ flash }: DrugEffects, name: string): string | undefined => (flash === undefined ? undefined
  : `Now and then, when it fits, say that they flash out. In a fight add the state mutation {"field":"drug.flash","value":${JSON.stringify(name)}}: it costs the Action of that Turn, or of the next one when it is used already`);

/** What the GM reads of the character. */
export function drugEffectsForGM(e: DrugEffects, name: string): { applied_by_the_app?: string[]; for_you_to_say?: string[]; flashing_out?: string } | undefined {
  const [applied, told, flashing_out] = [appliedLines(e).slice(0, LINES_MAX), toldLines({ ...e, flash: undefined }).slice(0, LINES_MAX), flashForGM(e, name)];
  if (applied.length + told.length === 0 && flashing_out === undefined) return undefined;
  return { ...(applied.length > 0 ? { applied_by_the_app: applied } : {}), ...(told.length > 0 ? { for_you_to_say: told } : {}), ...(flashing_out ? { flashing_out } : {}) };
}
