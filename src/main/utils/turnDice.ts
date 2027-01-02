/**
 * #789: whose dice a roll takes. After an undo the dice of the Turn come again in the same order, whatever is done instead, so an undo never
 * improves a roll by itself. Every request has a stream: what one combatant rolls for their Actions is one, and each other route has its own, so
 * neither a free roll nor somebody else's attack uses up a die this one would have met. The other side's dice are apart too, per person; whoever
 * does not dodge uses up the die of that dodge all the same.
 */
import { AsyncLocalStorage } from 'async_hooks';
import type { NextFunction, Request, Response } from 'express';
import { isValidUUID } from '../../shared/utils/uuid.js';

export interface DiceStream { /** A campaign, or one of its characters. */ owner: string; stream: string }

/** What is still being written, by campaign or character: an undo has to wait for it. */
const open = new Map<string, number>();

export const isUnderWay = (owner: string): boolean => open.has(owner);

/** Something of `owner` is being written until the answer is called. */
export function underWay(owner: string): () => void {
  open.set(owner, (open.get(owner) ?? 0) + 1);
  let mine = true;
  return () => {
    if (!mine) return;
    mine = false;
    const left = open.get(owner)! - 1;
    if (left > 0) open.set(owner, left);
    else open.delete(owner);
  };
}

/** `done` when the handler answers. Not when the connection closes: a client that is gone does not stop the handler. */
export function untilAnswered(res: Response, done: () => void): void {
  const end = res.end.bind(res) as (...args: unknown[]) => Response;
  res.end = ((...args: unknown[]) => { done(); return end(...args); }) as Response['end'];
}

const context = new AsyncLocalStorage<DiceStream>();

export const diceStream = (): DiceStream | undefined => context.getStore();

/** `fn` with dice of its own next to those of the request. */
export function aside<T>(name: string, fn: () => T): T {
  const now = context.getStore();
  return now ? context.run({ ...now, stream: `${now.stream}/${name}` }, fn) : fn();
}

/** The dice of `who`, a combatant or foe that defends, resists or opposes. */
export const asOpponent = <T>(who: string, fn: () => T): T => aside(`other/${who}`, fn);

/** The Actions of `game`, and the field of the body that says who acts. A blast that is placed is no Action: it has its own dice. */
const ACTORS: Record<string, 'attacker_id' | 'combatant_id'> = {
  'game/attack': 'attacker_id', 'game/area-attack': 'attacker_id', 'game/grab': 'attacker_id', 'game/special-move': 'attacker_id',
  'game/grapple': 'combatant_id', 'game/defense-attack': 'combatant_id', 'game/stabilize': 'combatant_id', 'game/stasis': 'combatant_id', 'game/trauma-team': 'combatant_id', 'game/vehicle-lock': 'combatant_id', 'game/spike-strip': 'combatant_id',
};
/** Of the netrunning routes the GM's own words, which are no Action. */
const GM_NET = /^netrunning\/(?:generate|import|defense|netrunner|pursuit)$/;

/** Decoded, as the router reads them. */
const segments = (path: string): string[] => path.split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });

/** Who acts: an id, or `active` (whose Turn it is) and `player`, which `TurnUndoService.roll` looks up. Null: no Action. */
function actorOf(area: string, route: string, fields: Record<string, unknown>): string | null {
  if (/^game\/encounter\/enemy-turn(?:\/[a-z]+)?$/.test(route)) return 'active';
  if (area === 'netrunning') return GM_NET.test(route) ? null : 'player';
  if (['game/stabilize', 'game/stasis', 'game/trauma-team', 'game/vehicle-lock'].includes(route) && fields.combatant_id === undefined) return fields.treater_id === undefined ? 'player' : null; // #534: an NPC who is not in the fight
  const field = Object.hasOwn(ACTORS, route) ? ACTORS[route] : undefined;
  const id = field && fields[field];
  return typeof id === 'string' && isValidUUID(id) ? id.toLowerCase() : null;
}

/** The stream of a request: `area` is `game`, `netrunning` or `inventory`. Undefined when it names no campaign. */
export function streamOf(area: string, path: string, body: unknown): DiceStream | undefined {
  const parts = segments(path);
  const fields = (body !== null && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const owner = parts.find((p) => isValidUUID(p)) ?? fields.campaign_id;
  if (typeof owner !== 'string' || !isValidUUID(owner)) return undefined;
  const route = [area, ...parts.filter((p) => !isValidUUID(p))].join('/').toLowerCase().slice(0, 200);
  const actor = actorOf(area, route, fields);
  return { owner: owner.toLowerCase(), stream: actor === null ? route : `action/${actor}` };
}

export const turnDice = (area: string) => (req: Request, _res: Response, next: NextFunction): void => {
  const stream = streamOf(area, req.path, req.body);
  if (stream) context.run(stream, next);
  else next();
};

/**
 * These wait for the model: an enemy's Turn checks its Turn again in every write, the generators and the host of a Night Market (#122) write when they have the answer (`underWay`
 * there), an NPC record is not undone, and a Beat Chart (#632) is stored in one statement that checks what it replaces.
 */
const WAITS = /^(?:game encounter ID enemy-turn(?: [a-z]+)?|campaigns ID npcs (?:generate|preview)|(?:netrunning|missions) generate ID|game night-market ID trade|sessions ID beat-chart generate)$/;

/** These ask themselves whether anything is under way: an undo, and saving and restoring a snapshot (#812). */
const ALONE = /^(?:game encounter ID undo|sessions snapshots(?: ID ID restore)?)$/;

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Every writing request under `/api`: an operation can be made of several writes, and no undo may come between them. Whose they are is any id
 * in the path (`campaign_id` in the body next to it), so a new route is covered by itself.
 */
export const oneOperation = (req: Request, res: Response, next: NextFunction): void => {
  const parts = segments(req.path).map((p) => p.toLowerCase());
  const route = parts.map((p) => (isValidUUID(p) ? 'ID' : p)).join(' ');
  if (!READS.has(req.method) && !ALONE.test(route) && !WAITS.test(route)) {
    const named = req.body !== null && typeof req.body === 'object' ? (req.body as Record<string, unknown>).campaign_id : undefined;
    const done = [...parts, typeof named === 'string' ? named.toLowerCase() : ''].filter((p) => isValidUUID(p)).map(underWay);
    if (done.length > 0) untilAnswered(res, () => { for (const d of done) d(); });
  }
  next();
};
