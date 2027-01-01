/**
 * #626: Facedowns (Core PDF p.195, with p.194). Both roll COOL + Reputation + 1d10; a Reputation for cowardice counts as a negative number. A tie changes
 * nothing. The loser backs down, or takes a penalty on every Action against that opponent until they have defeated them once. The book gives one or
 * the other, so whoever backed down and acts against them after all takes it too: the entry stays, only the story is told differently.
 * Pure, server and UI.
 */
import { ROLL_MODIFIER_SOURCES, type RollModifier } from '../dice/modifiers.js';
import { dedupNameKey } from '../types/gamedata.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { readFence, withoutFences } from '../utils/chatFence.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { isValidUUID } from '../utils/uuid.js';
import { FEAR_PENALTY } from './rules.js';

export const FACEDOWN_ERRORS = Object.freeze({
  INVALID: 'Invalid Facedown',
  SELF: 'A Facedown needs an opponent',
  DEFENSE: 'Neither a Defense nor a vehicle can be faced down',
  UNCONSCIOUS: 'Who is Unconscious faces nobody down',
  NO_COOL: 'The opponent has no COOL yet: enter it on their row, or the GM says it',
  DECIDED: 'This Facedown is decided: another one in this fight is the GM\'s to call',
  NOT_NEWEST: 'Only the GM\'s newest message can call a Facedown',
  NO_CALL: 'This message calls no Facedown',
  DONE: 'This Facedown was already rolled',
  NO_CHOICE: 'There is no Facedown to choose for',
  NOT_AFRAID: 'Nobody is held back by that Facedown',
  TOO_MANY: 'Too many Facedown changes in one message',
  FAILED: 'The Facedown was not changed',
});
/** Every refusal text a client may show as it is. */
export const FACEDOWN_REFUSALS: ReadonlySet<string> = new Set(Object.values(FACEDOWN_ERRORS));

/** Invented caps: entries kept, and characters of a name. */
export const FACEDOWN_LIMITS = Object.freeze({ fears: 50, name: 100, cool: [1, 20] as const, reputation: [-10, 10] as const });

export type FacedownSide = 'player' | 'npc';
export const FACEDOWN_CHOICES = ['back_down', 'stand'] as const;
export type FacedownChoice = (typeof FACEDOWN_CHOICES)[number];

/** Somebody lost a Facedown; the other side is always the campaign's character. `row`: the opponent's row in the fight there is, or was. */
export interface Fear { id: string; by: FacedownSide; name: string; npc_id?: string; row?: string; backed_down?: true; at: string }

export interface FacedownRoll {
  cool: number; reputation: number; modifier: number; total: number; applied_modifiers: RollModifier[];
  d10Roll: number; explodingD10?: number; penaltyD10?: number;
}

export interface Facedown {
  id: string;
  /** Of the opponent. */
  name: string;
  player: FacedownRoll;
  opponent: FacedownRoll;
  /** Who won. */
  outcome: 'tie' | FacedownSide;
  /** Of the loser; absent: they said nothing and stand firm. */
  choice?: FacedownChoice;
  fear_id?: string;
  message_id?: string;
  at: string;
  chosen_at?: string;
}

/** What `campaigns.facedown` holds. `decided`: the rows of this fight that had their Facedown. */
export interface FacedownState { fears: Fear[]; last?: Facedown; done?: { message_id: string; at: string }; decided?: string[] }

export const loserOf = ({ outcome }: Pick<Facedown, 'outcome'>): FacedownSide | null => (outcome === 'tie' ? null : outcome === 'player' ? 'npc' : 'player');

export const outcomeOf = (player: number, opponent: number): Facedown['outcome'] => (player === opponent ? 'tie' : player > opponent ? 'player' : 'npc');

/** The player's Reputation as it goes into the roll. */
export const signedReputation = ({ base, negative }: { base: number; negative?: boolean }): number => (negative && base > 0 ? -base : base);

export const fearTerm = (): RollModifier => ({ source: 'fear', label: 'Fear (Facedown)', value: FEAR_PENALTY });

// ── Who is afraid of whom ────────────────────────────────────────────────────

export interface Opponent { row?: string | null; npc_id?: string | null; name: string }

/** The same person outside a fight: by their record, by name when one side has none. */
const samePerson = (fear: Fear, who: Opponent): boolean =>
  (fear.npc_id !== undefined && who.npc_id ? fear.npc_id === who.npc_id : dedupNameKey(fear.name) === dedupNameKey(who.name));

/** A row of a fight is only itself, never somebody else of that name. */
export const isThem = (fear: Fear, who: Opponent): boolean => (who.row ? fear.row === who.row : samePerson(fear, who));

export const fears = (list: readonly Fear[], by: FacedownSide, who: Opponent): boolean => list.some((f) => f.by === by && isThem(f, who));

/** `by` is afraid of `of`, both rows of the running fight. */
export interface FearPair { by: string; of: string }

export function fearPairs(list: readonly Fear[], player: string | undefined, rows: ReadonlySet<string>): FearPair[] {
  if (player === undefined) return [];
  return list.flatMap((f) => (f.row === undefined || !rows.has(f.row) ? [] : [f.by === 'player' ? { by: player, of: f.row } : { by: f.row, of: player }]));
}

/** Whether an Action of `by` against these takes the penalty. The one question for server and window. */
export const isAfraid = (pairs: readonly FearPair[] | undefined, by: string | undefined, of: readonly string[]): boolean =>
  by !== undefined && (pairs ?? []).some((p) => p.by === by && of.includes(p.of));

/** A row comes into the fight: whoever it is keeps what a Facedown did before, unless that is another row of this fight. One entry for each direction:
 *  the one with their record, else the oldest of that name; another of the same name waits for the next one. */
export function bindRow(list: readonly Fear[], who: Opponent & { row: string }, rows: ReadonlySet<string>): Fear[] {
  const theirs = (['player', 'npc'] as const).flatMap((by) => {
    const side = list.filter((f) => f.by === by);
    if (side.some((f) => f.row === who.row)) return [];
    const free = side.filter((f) => (f.row === undefined || !rows.has(f.row)) && samePerson(f, who));
    return free.find((f) => who.npc_id && f.npc_id === who.npc_id) ?? free[0] ?? [];
  });
  return list.map((f) => (theirs.includes(f) ? { ...f, row: who.row, name: who.name } : f));
}

/** One entry for a pair and direction, never added up; a new one takes the place of the old. */
export function addFear(list: readonly Fear[], fear: Fear): Fear[] {
  const who: Opponent = { row: fear.row, npc_id: fear.npc_id, name: fear.name };
  return [...list.filter((f) => f.by !== fear.by || !isThem(f, who)), fear].slice(-FACEDOWN_LIMITS.fears);
}

// ── Reading ──────────────────────────────────────────────────────────────────

export const cleanName = (raw: unknown): string =>
  (typeof raw === 'string' ? capCodePoints(stripInvisible(raw.slice(0, 1000).replace(/[\t\r\n]/g, ' ')).trim(), FACEDOWN_LIMITS.name).trim() : '');
const inRange = (v: unknown, [lo, hi]: readonly [number, number]): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const isText = (v: unknown): v is string => typeof v === 'string' && v !== '' && v.length <= 200;
const onlyKeys = (o: object, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));
const isSide = (v: unknown): v is FacedownSide => v === 'player' || v === 'npc';
const isChoice = (v: unknown): v is FacedownChoice => (FACEDOWN_CHOICES as readonly unknown[]).includes(v);

function readFear(raw: unknown): Fear | null {
  const o = asObject(raw);
  const [id, by, name, npc_id, row, at] = ['id', 'by', 'name', 'npc_id', 'row', 'at'].map((k) => ownValue(o, k));
  if (!isText(id) || !isSide(by) || cleanName(name) === '' || !isText(at)) return null;
  return { id, by, name: cleanName(name), ...(isText(npc_id) ? { npc_id } : {}), ...(isText(row) ? { row } : {}), ...(ownValue(o, 'backed_down') === true ? { backed_down: true as const } : {}), at };
}

function readTerm(raw: unknown): RollModifier | null {
  const o = asObject(raw);
  const [source, value] = [ownValue(o, 'source'), ownValue(o, 'value')];
  const label = cleanName(ownValue(o, 'label'));
  return label !== '' && Number.isInteger(value) && (ROLL_MODIFIER_SOURCES as readonly unknown[]).includes(source) ? { source, label, value } as RollModifier : null;
}

function readRoll(raw: unknown): FacedownRoll | null {
  const o = asObject(raw);
  const numbers = (['cool', 'reputation', 'modifier', 'total', 'd10Roll'] as const).map((k) => [k, ownValue(o, k)] as const);
  const second = (['explodingD10', 'penaltyD10'] as const).map((k) => [k, ownValue(o, k)] as const).filter(([, v]) => v !== undefined);
  const list = ownValue(o, 'applied_modifiers');
  if (!Array.isArray(list) || [...numbers, ...second].some(([, v]) => !Number.isInteger(v))) return null;
  return { ...Object.fromEntries([...numbers, ...second]), applied_modifiers: list.flatMap((t) => readTerm(t) ?? []) } as unknown as FacedownRoll;
}

function readLast(raw: unknown): Facedown | null {
  const o = asObject(raw);
  const [id, outcome, at, choice] = ['id', 'outcome', 'at', 'choice'].map((k) => ownValue(o, k));
  const [player, opponent, name] = [readRoll(ownValue(o, 'player')), readRoll(ownValue(o, 'opponent')), cleanName(ownValue(o, 'name'))];
  if (!isText(id) || !(outcome === 'tie' || isSide(outcome)) || !isText(at) || name === '' || !player || !opponent || !(choice === undefined || isChoice(choice))) return null;
  const more = Object.fromEntries(['fear_id', 'message_id', 'chosen_at'].map((k) => [k, ownValue(o, k)]).filter(([, v]) => isText(v)));
  return { id, name, player, opponent, outcome, ...(choice ? { choice } : {}), ...more, at };
}

/** What is stored, or nothing of it. Never throws. */
export function readFacedowns(json: unknown): FacedownState {
  let raw: object | null = null;
  try { raw = typeof json === 'string' ? asObject(JSON.parse(json)) : null; } catch { /* nothing readable */ }
  const list = ownValue(raw, 'fears');
  const done = asObject(ownValue(raw, 'done'));
  const [message_id, at] = [ownValue(done, 'message_id'), ownValue(done, 'at')];
  const last = readLast(ownValue(raw, 'last'));
  const decided = ownValue(raw, 'decided');
  return {
    fears: Array.isArray(list) ? list.slice(0, FACEDOWN_LIMITS.fears).flatMap((f) => readFear(f) ?? []) : [],
    ...(last ? { last } : {}), ...(isText(message_id) && isText(at) ? { done: { message_id, at } } : {}),
    ...(Array.isArray(decided) ? { decided: decided.filter(isText).slice(-FACEDOWN_LIMITS.fears) } : {}),
  };
}

/** The GM's call. `cool` and `reputation` are the GM's word for an opponent nobody wrote them down for. */
export interface FacedownCall { opponent: string; cool?: number; reputation?: number }

const FENCE = 'FACEDOWN';
export const readFacedownCall = (text: string): FacedownCall | null => readFence(text, FENCE, (block) => {
  const opponent = cleanName(ownValue(block, 'opponent'));
  const [cool, reputation] = [ownValue(block, 'cool'), ownValue(block, 'reputation')];
  if (opponent === '') return null;
  return { opponent, ...(inRange(cool, FACEDOWN_LIMITS.cool) ? { cool } : {}), ...(inRange(reputation, FACEDOWN_LIMITS.reputation) ? { reputation } : {}) };
});
export const withoutFacedownCalls = (text: string): string => withoutFences(text, FENCE);

export type FacedownRequest = { opponent_id: string } | { message_id: string };

/** `modifiers` are the route's to read. Null: a fixed 400. */
export function readFacedownRequest(body: unknown): FacedownRequest | null {
  const o = asObject(body);
  if (!o || !onlyKeys(o, ['campaign_id', 'opponent_id', 'message_id', 'modifiers'])) return null;
  const [opponent_id, message_id] = [ownValue(o, 'opponent_id'), ownValue(o, 'message_id')];
  if ((opponent_id === undefined) === (message_id === undefined)) return null;
  if (opponent_id !== undefined) return isValidUUID(opponent_id as string) ? { opponent_id: opponent_id as string } : null;
  return isValidUUID(message_id as string) ? { message_id: message_id as string } : null;
}

/** The player names the Facedown they lost; the GM names the opponent they choose for, since another Facedown may have been rolled meanwhile. */
export type ChoiceRequest = { choice: FacedownChoice } & ({ by: 'player'; id: string } | { by: 'npc'; name: string });

export function readChoice(body: unknown): ChoiceRequest | null {
  const o = asObject(body);
  if (!o || !onlyKeys(o, ['campaign_id', 'id', 'name', 'choice', 'by'])) return null;
  const [id, name, choice, by] = [ownValue(o, 'id'), ownValue(o, 'name'), ownValue(o, 'choice'), ownValue(o, 'by')];
  if (!isChoice(choice)) return null;
  if (by === 'gm') return id === undefined && cleanName(name) !== '' ? { by: 'npc', name: cleanName(name), choice } : null;
  return by === undefined && name === undefined && isValidUUID(id as string) ? { by: 'player', id: id as string, choice } : null;
}

export type OverRequest = { fear_id: string } | { name: string; winner: FacedownSide };

/** Somebody defeated the opponent they were afraid of. */
export function readOver(body: unknown): OverRequest | null {
  const o = asObject(body);
  if (!o || !onlyKeys(o, ['campaign_id', 'fear_id', 'name', 'winner'])) return null;
  const [fear_id, name, winner] = [ownValue(o, 'fear_id'), cleanName(ownValue(o, 'name')), ownValue(o, 'winner')];
  if (fear_id !== undefined) return isValidUUID(fear_id as string) && Object.keys(o).length <= 2 ? { fear_id: fear_id as string } : null;
  return name !== '' && isSide(winner) ? { name, winner } : null;
}

// ── Telling ──────────────────────────────────────────────────────────────────

const signed = (n: number): string => (n < 0 ? `- ${-n}` : `+ ${n}`);
const sideText = (r: FacedownRoll): string => {
  const die = r.explodingD10 !== undefined ? `10 + ${r.explodingD10}` : r.penaltyD10 !== undefined ? `1 - ${r.penaltyD10}` : String(r.d10Roll);
  return `${r.total} (COOL ${r.cool} ${signed(r.reputation)} Reputation, die ${die}${r.applied_modifiers.map((t) => `, ${t.label} ${t.value > 0 ? '+' : ''}${t.value}`).join('')})`;
};

export const facedownText = (f: Facedown): string =>
  `Facedown: You ${sideText(f.player)} vs ${f.name} ${sideText(f.opponent)}. ${f.outcome === 'tie' ? 'A tie: nothing happens' : f.outcome === 'player' ? 'You win' : `${f.name} wins`}`;

export const fearText = (f: Fear): string => {
  const [who, whom, their] = f.by === 'player' ? ['You', f.name, 'your'] : [f.name, 'you', 'their'];
  const until = `until ${f.by === 'player' ? 'you have' : 'they have'} defeated ${f.by === 'player' ? 'them' : 'you'} once`;
  return f.backed_down
    ? `${who} backed down from ${whom}. Acting against ${whom === 'you' ? 'you' : 'them'} after all takes ${FEAR_PENALTY}, ${until}.`
    : `${who} lost a Facedown to ${whom}: ${FEAR_PENALTY} on ${their} Actions against ${whom === 'you' ? 'you' : 'them'} ${until}.`;
};

/** `done`: the message whose call was rolled. `decided`: rows of the fight that cannot be faced down again from the board. */
export interface FacedownView { last: Facedown | null; fears: Fear[]; done: string | null; decided: string[] }
export const facedownView = ({ last, fears: list, done, decided }: FacedownState): FacedownView =>
  ({ last: last ?? null, fears: list, done: done?.message_id ?? null, decided: decided ?? [] });

/** Who can still say what they do: the loser of the last one, once, and only while it holds them back. */
export const choosesNow = ({ last, fears: list }: { last?: Facedown | null; fears: readonly Fear[] }): FacedownSide | null =>
  (last && !last.choice && list.some((f) => f.id === last.fear_id) ? loserOf(last) : null);

/** The player lost the last one and has not said what they do. */
export const openChoice = (v: FacedownView | undefined): Facedown | null => (v && choosesNow(v) === 'player' ? v.last : null);

/** `last` only while the GM has not heard of it: rolled after they last spoke, or chosen by the player since (the opponent's choice is the GM's own). */
export function facedownForGM({ last, fears: list }: FacedownState, since: string | undefined): object | undefined {
  const heard = last && loserOf(last) === 'player' ? last.chosen_at ?? last.at : last?.at;
  const fresh = last && (since === undefined || Date.parse(heard!) > Date.parse(since)) ? last : undefined;
  if (!fresh && list.length === 0) return undefined;
  const loser = fresh && loserOf(fresh);
  return {
    ...(fresh ? {
      last: {
        opponent: fresh.name, player_total: fresh.player.total, opponent_total: fresh.opponent.total, winner: fresh.outcome === 'npc' ? 'opponent' : fresh.outcome,
        ...(loser ? { loser: loser === 'player' ? 'character' : fresh.name, choice: fresh.choice ?? (choosesNow({ last: fresh, fears: list }) === 'npc' ? 'yours to say' : 'not said: stands firm') } : {}),
      },
    } : {}),
    ...(list.length > 0 ? {
      afraid: list.map((f) => ({ who: f.by === 'player' ? 'character' : f.name, of: f.by === 'player' ? f.name : 'character', penalty: FEAR_PENALTY, ...(f.backed_down ? { backed_down: true } : {}) })),
    } : {}),
  };
}
