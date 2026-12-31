/**
 * What the GM plans for later (#849): a consequence that comes due on an in-game day or when the corpo heat reaches a level. Pure:
 * server and UI. The player sees nothing of a plan before the GM brings it into the story, so nothing here ever goes to a player route.
 */
import { ConflictError, NotFoundError } from '../errors.js';
import type { Consequence } from '../types/consequence.js';
import { dedupNameKey } from '../types/gamedata.js';
import type { WorldState } from '../types/session.js';
import { readFence, withoutFences, withoutOpenFence } from '../utils/chatFence.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { fitsPrompt } from '../utils/promptBytes.js';
import { ownValue } from '../utils/rawObject.js';
import { addHours, dateOf, dateText, isGameDate } from './calendar.js';

/** Invented limits; the corpo heat runs from 0 to 10 for the GM. */
export const CONSEQUENCE_LIMITS = Object.freeze({ open: 12, name: 80, text: 400, days: 365, heat: 10 });
/** What the open plans, and what has come due, may each take of the GM's prompt. */
export const CONSEQUENCE_BYTES = 8 * 1024;
export const CONSEQUENCE_ERRORS = Object.freeze({
  PLAN: 'Invalid consequence',
  FULL: 'Too many planned consequences',
  UNKNOWN: 'Planned consequence',
});
/** The schema's limit: the oldest make room, so that a full history never stops time. */
const HISTORY_MAX = 500;
const FENCE = 'CONSEQUENCE';
const HEAT = 'corpo_heat.level';

export type ConsequencePlan = { drop: string } | { name: string; text: string; in_days: number } | { name: string; text: string; heat: number };

const clean = (s: string): string => stripInvisible(s.replace(/\s+/g, ' ')).trim();

function text(v: unknown, max: number): string | null {
  if (typeof v !== 'string' || v.length > 4 * max) return null;
  const s = clean(v);
  return s !== '' && Array.from(s).length <= max ? s : null;
}

/** The GM's order, from a fence or a request; null for anything else. Nothing is cut or repaired. */
export function readPlan(o: object): ConsequencePlan | null {
  const keys = Object.keys(o).sort().join();
  if (keys === 'drop') {
    const drop = text(ownValue(o, 'drop'), CONSEQUENCE_LIMITS.name);
    return drop === null ? null : { drop };
  }
  const by = keys === 'in_days,name,text' ? 'in_days' : keys === 'heat,name,text' ? 'heat' : null;
  if (by === null) return null;
  const [name, story, n] = [text(ownValue(o, 'name'), CONSEQUENCE_LIMITS.name), text(ownValue(o, 'text'), CONSEQUENCE_LIMITS.text), ownValue(o, by)];
  if (name === null || story === null || !Number.isInteger(n) || (n as number) < 1 || (n as number) > (by === 'heat' ? CONSEQUENCE_LIMITS.heat : CONSEQUENCE_LIMITS.days)) return null;
  return by === 'heat' ? { name, text: story, heat: n as number } : { name, text: story, in_days: n as number };
}

/** When a stored consequence comes due; null for a shape nothing brings about (older rows). */
function dueWhen(c: Consequence): { date: string } | { heat: number } | null {
  if (c.trigger_type === 'time_based') {
    const t = c.time_trigger;
    return t?.type === 'in_game_time' && isGameDate(t.trigger_time) ? { date: t.trigger_time } : null;
  }
  const [only, ...more] = c.reactive_conditions ?? [];
  return only && more.length === 0 && only.field === HEAT && only.operator === 'gte' && typeof only.value === 'number' && Number.isFinite(only.value) ? { heat: only.value } : null;
}

/** Stores, replaces (by name) or drops a plan; `state` is mutated. `date` is the in-game day it is now. */
export function applyPlan(state: WorldState, plan: ConsequencePlan, date: string): void {
  const all = (state.consequence_state ??= { active: [], triggered_history: [] });
  const key = dedupNameKey('drop' in plan ? plan.drop : plan.name);
  const rest = all.active.filter((c) => dueWhen(c) === null || dedupNameKey(c.name) !== key);
  if ('drop' in plan) {
    if (rest.length === all.active.length) throw new NotFoundError(CONSEQUENCE_ERRORS.UNKNOWN);
    all.active = rest;
    return;
  }
  if (rest.filter((c) => dueWhen(c) !== null).length >= CONSEQUENCE_LIMITS.open) throw new ConflictError(CONSEQUENCE_ERRORS.FULL);
  all.active = [...rest, {
    id: crypto.randomUUID(),
    name: plan.name,
    description: plan.text,
    ...('heat' in plan
      ? { trigger_type: 'reactive' as const, reactive_conditions: [{ field: HEAT, operator: 'gte' as const, value: plan.heat }] }
      : { trigger_type: 'time_based' as const, time_trigger: { type: 'in_game_time' as const, trigger_time: dateOf(addHours(`${date}T00`, plan.in_days * 24)) } }),
    effects: [],
    status: 'pending',
    created_at: new Date().toISOString(),
  }];
}

/**
 * Moves what has come due to the triggered ones; `state` is mutated. Whoever lets days pass gives the `date`, whoever raises the
 * heat calls it without. It never throws: time passes and jobs end whatever is stored here.
 */
export function comeDue(state: WorldState, date?: string): void {
  const all = state.consequence_state;
  const level = state.corpo_heat?.level;
  const due = new Set(all?.active.filter((c) => {
    const when = dueWhen(c);
    if (when === null) return false;
    return 'date' in when ? date !== undefined && when.date <= date : typeof level === 'number' && level >= when.heat;
  }));
  if (!all || due.size === 0) return;
  const at = new Date().toISOString();
  all.active = all.active.filter((c) => !due.has(c));
  all.triggered_history = [...all.triggered_history, ...[...due].map((c) => ({ ...c, status: 'triggered' as const, triggered_at: at }))].slice(-HISTORY_MAX);
}

/** All names, then the texts in order while there is room. */
function withTexts<T extends { name: string }, X extends object>(rows: { head: T; more: X }[]): (T & Partial<X>)[] | undefined {
  const list: (T & Partial<X>)[] = rows.map((r) => ({ ...r.head }) as T & Partial<X>);
  rows.forEach((r, i) => {
    const whole = { ...r.head, ...r.more };
    if (fitsPrompt(list.map((p, j) => (j === i ? whole : p)), CONSEQUENCE_BYTES)) list[i] = whole;
  });
  return list.length > 0 ? list : undefined;
}

/** The open plans, for the GM alone; undefined without one. */
export function plannedForGM(state: WorldState): { name: string; when: string; text?: string }[] | undefined {
  return withTexts((state.consequence_state?.active ?? []).flatMap((c) => {
    const when = dueWhen(c);
    return when === null ? [] : [{ head: { name: capCodePoints(clean(c.name), CONSEQUENCE_LIMITS.name), when: 'date' in when ? dateText(when.date) : `corpo heat ${when.heat}` }, more: { text: clean(c.description) } }];
  }).slice(0, CONSEQUENCE_LIMITS.open));
}

/** What came due after `since`, the message the GM answered last; undefined: nothing. */
export function dueForGM(state: WorldState, since: string | undefined): { name: string; text?: string; effects?: string[] }[] | undefined {
  return withTexts((state.consequence_state?.triggered_history ?? [])
    .filter((c) => c.status === 'triggered' && dueWhen(c) !== null && c.triggered_at !== undefined && (since === undefined || Date.parse(c.triggered_at) > Date.parse(since)))
    .slice(-CONSEQUENCE_LIMITS.open)
    .map((c) => ({ head: { name: capCodePoints(clean(c.name), CONSEQUENCE_LIMITS.name) }, more: { text: clean(c.description), ...(c.effects.length > 0 ? { effects: c.effects.map(clean) } : {}) } })));
}

/** The model may put spaces or small letters into the marks; the block is the same. */
const marked = (message: string): string => message.replace(/<!--\s*CONSEQUENCE/gi, `<!--${FENCE}`).replace(/CONSEQUENCE\s*-->/gi, `${FENCE}-->`);

/** The first `<!--CONSEQUENCE {...} CONSEQUENCE-->` of a message anybody can read. */
export const readConsequenceFence = (message: string): ConsequencePlan | null => readFence(marked(message), FENCE, readPlan);

/** The message without these blocks, and without everything after one that is never closed: no part of a plan is ever shown. */
export const withoutConsequenceFences = (message: string): string => withoutOpenFence(withoutFences(marked(message), FENCE), FENCE);
