/**
 * Exposure to extreme cold, heat or the like (#538, Core Rulebook PDF p.182): damage straight to HP at the end of each day, and no natural
 * healing until it is over, stabilized or not. Pure, server and UI. Kept on the world-state character, with the dice of the catalog at the time
 * it began. Whoever has the proper gear is never exposed; the catalog marks no gear for that, so the table says it. Only the character: nobody
 * counts an NPC's days.
 */
import type { HazardRow } from '../types/gamedata.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { cleanDice, diceText, readDice, type Dice } from './hazards.js';

export const EXPOSURE_ERRORS = {
  /** 400 */
  INVALID: 'Invalid exposure',
  /** 409s */
  NO_DATA: 'The rulebook data for exposure is missing: import the Core Rulebook first',
  ALREADY: 'The character is exposed already',
  NOT_ON: 'The character is not exposed',
  WHO: 'Only the character: nobody counts the days of an NPC',
} as const;

const DAY = 24;
/** `hours`: of the day of exposure that is under way. */
export interface Exposure extends Dice { hours: number }

export function readExposure(raw: unknown): Exposure | null {
  const [dice, hours] = [cleanDice(raw), ownValue(asObject(raw), 'hours')];
  return dice && { ...dice, hours: Number.isInteger(hours) && (hours as number) >= 0 && (hours as number) < DAY ? hours as number : 0 };
}

export const exposureDice = (rows: readonly HazardRow[]): Dice | null => readDice(rows.flatMap((r) => (r.kind === 'exposure' ? [r.dice] : []))[0]);

/** What `hours` outside bring: the damage of each day that ends in them, up to the one at which `hp` is gone, and the hours until then. */
export interface Weather { rolls: number[]; hours: number; left: number }
export function weatherOf(exposed: Exposure, hp: number, hours: number, roll: () => number): Weather {
  const rolls: number[] = [];
  for (let day = 1; hp > 0 && day * DAY - exposed.hours <= hours; day += 1) {
    rolls.push(roll());
    hp -= rolls[rolls.length - 1];
    if (hp <= 0) return { rolls, hours: day * DAY - exposed.hours, left: 0 };
  }
  return { rolls, hours, left: (exposed.hours + hours) % DAY };
}

/** What a rest or passing time answers. */
export interface ExposureDone { days: number; damage: number; hp_after: number; stabilization_lost?: true }
export function exposureText({ days, damage, hp_after, stabilization_lost }: ExposureDone): string {
  return `Exposure: ${damage} HP lost in ${days === 1 ? 'a day' : `${days} days`}, HP ${hp_after}${stabilization_lost ? ', no longer stabilized' : ''}.`;
}
export const EXPOSED_TEXT = 'Exposed to the elements: no natural healing';
export const exposedText = (e: Exposure): string => `${EXPOSED_TEXT}, and ${diceText(e)} HP at the end of each day.`;
