/**
 * Explosives (#524, Core Rulebook PDF p.175, FAQ p.2, p.5): a grenade or rocket hurts everybody around the square it is aimed at. Pure, server
 * and UI. A blast that misses its DV still goes off, where the GM says: it waits in `encounters.blast` until somebody says who is there.
 */
import type { BlastView } from '../types/combat.js';
import { DISABLES_MAX, FIRE_MAX, RESIST_INJURIES_MAX, SLEEP_MAX, type AmmoEffect } from './ammoEffects.js';
import { EXOTIC_LIMITS } from './exoticRules.js';
import { asObject, ownValue, parseJsonObject } from '../utils/rawObject.js';

/** Length of a side of the area, in m/yds; the aimed-at square is its centre. */
export const BLAST_AREA = 10;
/** Invented cap; the HP of cover come from the GM. */
export const COVER_HP_MAX = 1000;

/** What a blast does to whoever is in it: the attack roll they dodge, and one roll of the dice for everybody. */
export interface Blast { total: number; dv: number; attackKind: 'ranged' | 'thrown'; dice: { count: number; sides: number }; effect: AmmoEffect }

/** One that missed and has not landed yet. */
export interface WaitingBlast extends Blast { id: string; attacker_id: string; attacker: string; weapon: string; ammo?: string; /** #528: who did not sense it coming; no dodge and no shield for them. */ unseen?: string[] }

const intIn = (o: object | null, key: string, lo: number, hi: number): number | undefined => {
  const v = ownValue(o, key);
  return typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : undefined;
};
const text = (o: object | null, key: string): string | undefined => {
  const v = ownValue(o, key);
  return typeof v === 'string' && v !== '' && v.length <= 500 ? v : undefined;
};
const readDice = (o: object | null): { count: number; sides: number } | null => {
  const [count, sides] = [intIn(o, 'count', 1, 20), intIn(o, 'sides', 2, 12)];
  return count === undefined || sides === undefined ? null : { count, sides };
};

/** `readAmmoEffect` as it was stored; null when a part of it cannot be read. */
function readEffect(o: object | null): AmmoEffect | null {
  if (!o) return null;
  const ablate = intIn(o, 'ablate', 0, 9);
  const raw = asObject(ownValue(o, 'resist'));
  const [dv, skill, dice, named] = [intIn(raw, 'dv', 1, 99), text(raw, 'skill'), readDice(asObject(ownValue(raw, 'dice'))), ownValue(raw, 'injuries')];
  const injuries = Array.isArray(named) && named.length > 0 && named.length <= RESIST_INJURIES_MAX && named.every((n): n is string => typeof n === 'string' && n !== '' && n.length <= 200) ? named : undefined;
  const minutes = intIn(asObject(ownValue(raw, 'sleep')), 'minutes', 1, SLEEP_MAX);
  const [disables, injury] = [intIn(raw, 'disables', 1, DISABLES_MAX), text(raw, 'injury')]; // #601
  if (raw && (dv === undefined || skill === undefined || (!dice && !injuries && minutes === undefined && disables === undefined && injury === undefined))) return null;
  const [burns, ignoresBelow] = [intIn(o, 'burns', 1, FIRE_MAX), intIn(o, 'ignoresBelow', ...EXOTIC_LIMITS.ignores_sp_below)];
  const lowersSp = intIn(o, 'lowersSp', ...EXOTIC_LIMITS.by); // #603
  const again = text(o, 'again'); // #599; `second` is over once the roll is made
  return {
    ...(ablate === undefined ? {} : { ablate }),
    ...(raw ? { resist: {
      dv: dv!, skill: skill!, ...(dice ? { dice: { count: dice.count, sides: dice.sides as 6 | 10 } } : {}), ...(injuries ? { injuries } : {}),
      ...(disables === undefined ? {} : { disables }), ...(injury === undefined ? {} : { injury }),
      ...(minutes === undefined ? {} : { sleep: { minutes } }), ...(ownValue(raw, 'meat') === true ? { meat: true as const } : {}),
      ...(ownValue(raw, 'eyes') === true ? { eyes: true as const } : {}), ...(ownValue(raw, 'flash') === true ? { flash: true as const } : {}),
    } } : {}),
    ...(burns === undefined ? {} : { burns }), ...(ignoresBelow === undefined ? {} : { ignoresBelow }),
    ...(lowersSp === undefined ? {} : { lowersSp }), ...(ownValue(o, 'stuns') === true ? { stuns: true as const } : {}),
    ...(again === undefined ? {} : { again }),
    ...(ownValue(o, 'noInjury') === true ? { noInjury: true as const } : {}),
    ...(ownValue(o, 'spares') === true ? { spares: true as const } : {}),
    ...(ownValue(o, 'noDamage') === true ? { noDamage: true as const } : {}),
    ...(ownValue(o, 'other') === true ? { other: true as const } : {}),
  };
}

const readUnseen = (v: unknown): string[] => (Array.isArray(v) ? v.slice(0, 30).filter((id): id is string => typeof id === 'string' && id.length <= 100) : []);

/** The stored blast; null when there is none or it cannot be read. */
export function readBlast(json: unknown): WaitingBlast | null {
  const o = parseJsonObject(json);
  const [id, attacker_id, attacker, weapon, ammo] = ['id', 'attacker_id', 'attacker', 'weapon', 'ammo'].map((k) => text(o, k));
  const [total, dv] = [intIn(o, 'total', -1000, 1000), intIn(o, 'dv', 0, 1000)];
  const [dice, effect, kind] = [readDice(asObject(ownValue(o, 'dice'))), readEffect(asObject(ownValue(o, 'effect'))), ownValue(o, 'attackKind')];
  if (!id || !attacker_id || !attacker || !weapon || total === undefined || dv === undefined || !dice || !effect || (kind !== 'ranged' && kind !== 'thrown')) return null;
  const unseen = readUnseen(ownValue(o, 'unseen'));
  return { id, attacker_id, attacker, weapon, total, dv, dice, effect, attackKind: kind, ...(ammo ? { ammo } : {}), ...(unseen.length > 0 ? { unseen } : {}) };
}

export const blastView = (b: WaitingBlast): BlastView =>
  ({ id: b.id, attacker_id: b.attacker_id, attacker: b.attacker, weapon: b.weapon, total: b.total, ...(b.unseen ? { unseen: b.unseen } : {}), ...(b.effect.other && b.ammo ? { gm_rule: b.ammo } : {}) });

/** What the damage does to the cover somebody is behind: it holds as long as the damage would not destroy it. */
export const coverLeft = (hp: number, damage: number): number => Math.max(0, hp - damage);
