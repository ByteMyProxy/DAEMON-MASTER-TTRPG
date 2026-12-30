/** Things the GM hears of once each, with their next message (#538, #539): the newest few texts, kept in the world-state. Pure. */
import { capCodePoints } from './displayText.js';
import { asObject, ownValue } from './rawObject.js';

export interface Told { text: string; /** ISO time of the request. */ at: string }
export const TOLD_MAX = 5;
export const TOLD_TEXT_MAX = 600;

export const tell = (list: readonly Told[] | undefined, text: string): Told[] =>
  [...(list ?? []), { text: capCodePoints(text, TOLD_TEXT_MAX), at: new Date().toISOString() }].slice(-TOLD_MAX);

/** What happened after `since`, the message the GM answered last; undefined: nothing. */
export function toldForGM(raw: unknown, since: string | undefined): string[] | undefined {
  const list = (Array.isArray(raw) ? raw : []).slice(-TOLD_MAX).flatMap((entry) => {
    const [text, at] = ['text', 'at'].map((k) => ownValue(asObject(entry), k));
    if (typeof text !== 'string' || typeof at !== 'string' || (since !== undefined && !(Date.parse(at) > Date.parse(since)))) return [];
    return [text];
  });
  return list.length > 0 ? list : undefined;
}
