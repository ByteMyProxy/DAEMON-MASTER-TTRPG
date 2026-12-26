/**
 * Humanity Loss from traumatic events (#557, Core Rulebook PDF p.232). The GM says that one happened (a `HUMANITY_LOSS` fence that
 * names a row of the catalog), the player takes it, the server rolls the row's dice (#252: no row, no loss). Pure: server and
 * renderer share it. Fence text and stored records are untrusted.
 */
import { meaningNameKey, type MedicalServiceRow, type TraumaServiceRow } from '../types/gamedata.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';

export const TRAUMA_ERRORS = Object.freeze({
  NO_TABLE: 'No Humanity Loss data for this event in the catalog. Import the Core Rulebook.',
  NOT_NEWEST: 'Only the newest message of the GM can cost Humanity',
  NO_EVENT: 'This message costs no Humanity',
  TAKEN: 'This Humanity Loss was already applied',
  NO_CHARACTER: 'This campaign has no character with an inventory. Assign the character again.',
});

const OPEN = '<!--HUMANITY_LOSS';
const CLOSE = 'HUMANITY_LOSS-->';
const EVENT_MAX = 200;

/** The event of the first valid `HUMANITY_LOSS` fence, null without one. Linear in the text. */
export function readHumanityLossFence(text: string): string | null {
  let pos = 0;
  for (;;) {
    const start = text.indexOf(OPEN, pos);
    const end = start === -1 ? -1 : text.indexOf(CLOSE, start + OPEN.length);
    if (end === -1) return null;
    pos = end + CLOSE.length;
    try {
      const event = ownValue(asObject(JSON.parse(text.slice(start + OPEN.length, end))), 'event');
      if (typeof event !== 'string' || event.length > EVENT_MAX) continue;
      const shown = capCodePoints(stripInvisible(event.replace(/\s/g, ' ')).replace(/\s+/g, ' ').trim(), EVENT_MAX);
      if (shown !== '') return shown;
    } catch { /* the next fence */ }
  }
}

/** The text without its fences, an unreadable one too. Linear in the text. */
export function withoutHumanityLossFences(text: string): string {
  let out = '';
  let pos = 0;
  for (;;) {
    const start = text.indexOf(OPEN, pos);
    const end = start === -1 ? -1 : text.indexOf(CLOSE, start + OPEN.length);
    if (end === -1) return (out + text.slice(pos)).trim();
    out += text.slice(pos, start);
    pos = end + CLOSE.length;
  }
}

export function traumaRow(rows: readonly MedicalServiceRow[], event: string): TraumaServiceRow | undefined {
  const key = meaningNameKey(event);
  return key === '' ? undefined : rows.find((r): r is TraumaServiceRow => r.kind === 'trauma' && meaningNameKey(r.name) === key);
}

/** The events the GM may name; undefined without catalog rows. */
export function humanityEventsForGM(rows: readonly MedicalServiceRow[]): { event: string; example: string }[] | undefined {
  const events = rows.flatMap((r) => (r.kind === 'trauma' ? [{ event: r.name, example: r.description }] : []));
  return events.length > 0 ? events : undefined;
}

/** World-state `trauma_done`: the last loss, told to the GM once; a message costs Humanity once. */
export interface TraumaDone {
  message_id: string;
  /** Absent once the character it happened to has left the campaign. */
  event?: string;
  /** What the dice showed, and the Humanity after it. */
  lost?: number;
  humanity?: number;
  /** ISO time of the request. */
  at: string;
}

/** Whether the loss of this message was taken, or a later message's was (a deleted session makes an old message the newest again). */
export function traumaTaken(done: unknown, message: { id: string; created_at: string }): boolean {
  const o = asObject(done);
  const at = ownValue(o, 'at');
  return ownValue(o, 'message_id') === message.id || (typeof at === 'string' && Date.parse(message.created_at) <= Date.parse(at));
}

/** What the GM reads when it was after `since` (their last message). */
export function traumaForGM(raw: unknown, since: string | undefined): { event: string; humanity_lost: number; humanity: number } | undefined {
  const o = asObject(raw);
  const [event, lost, humanity, at] = ['event', 'lost', 'humanity', 'at'].map((k) => ownValue(o, k));
  if (typeof event !== 'string' || typeof lost !== 'number' || typeof humanity !== 'number' || typeof at !== 'string') return undefined;
  if (since !== undefined && !(Date.parse(at) > Date.parse(since))) return undefined;
  return { event, humanity_lost: lost, humanity };
}
