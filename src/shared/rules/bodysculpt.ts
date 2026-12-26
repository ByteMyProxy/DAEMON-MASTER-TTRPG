/**
 * Bodysculpting (#557, Core Rulebook PDF p.227-228): a new look, bought or made by another Medtech. Prices, DVs, materials and dice
 * come from the player's catalog (`medical-services`), never from code (#252). Pure: server and renderer share it.
 */
import { SCULPT_TYPES, type MedicalServiceRow, type SculptServiceRow, type SculptType } from '../types/gamedata.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { asObject, ownValue } from '../utils/rawObject.js';

/** Who does it: the hospital or clinic the row names, or another Medtech of the group, who rolls. */
export const SCULPT_BY = ['bought', 'medtech'] as const;
export type SculptBy = (typeof SCULPT_BY)[number];
export const SCULPT_LABELS: Readonly<Record<SculptType, string>> = Object.freeze({ standard: 'Standard Bodysculpting', exotic: 'Exotic Bodysculpting' });

/** Hours of surgery (the book names them for the Medtech; a bought one takes as long), and those a failed one wastes. */
export const SCULPT_HOURS = 4;
export const SCULPT_FAILED_HOURS = 2;
export const SCULPT_CHANGE_MAX = 200;

export const SCULPT_ERRORS = Object.freeze({
  NO_TABLE: 'No Bodysculpting data in the catalog. Import the Core Rulebook.',
  SELF: 'Nobody can perform Bodysculpting on themselves',
  MEDTECH: 'A Medtech needs TECH 1-20 and Surgery 1-10',
  CHANGE: 'Say what is changed (1-200 characters)',
  THERAPEUTIC: 'Only Exotic Bodysculpting costs Humanity, so only that can be therapeutic',
  FUNDS: 'Insufficient funds',
});

/** Body of `POST /api/inventory/:characterId/bodysculpt`. */
export interface SculptOrder {
  type: SculptType;
  by: SculptBy;
  /** The Medtech's own numbers (`medtech` only). */
  tech?: number;
  skill_level?: number;
  /** A therapeutic change costs no Humanity (`exotic` only). */
  therapeutic?: boolean;
  /** The new look, in the player's words. */
  change: string;
}

export const cleanChange = (text: string): string => capCodePoints(stripInvisible(text.slice(0, 4 * SCULPT_CHANGE_MAX).replace(/\s/g, ' ')).replace(/\s+/g, ' ').trim(), SCULPT_CHANGE_MAX).trim();

/** What is wrong with an order whose shape is right; null when nothing is. */
export function sculptOrderProblem(order: { type: SculptType; by: string; tech?: number; skill_level?: number; therapeutic?: boolean; change: string }): string | null {
  if (order.by === 'self') return SCULPT_ERRORS.SELF;
  const inRange = (v: number | undefined, max: number): boolean => v !== undefined && Number.isInteger(v) && v >= 1 && v <= max;
  if (order.by === 'medtech' && !(inRange(order.tech, 20) && inRange(order.skill_level, 10))) return SCULPT_ERRORS.MEDTECH;
  if (order.therapeutic && order.type !== 'exotic') return SCULPT_ERRORS.THERAPEUTIC;
  return cleanChange(order.change) === '' ? SCULPT_ERRORS.CHANGE : null;
}

/** The row; an exotic one without its Humanity Loss is no usable row (#252). */
export function sculptRow(rows: readonly MedicalServiceRow[], type: SculptType): SculptServiceRow | undefined {
  return rows.find((r): r is SculptServiceRow => r.kind === 'bodysculpt' && r.sculpt === type && (type === 'standard' || r.humanity_loss !== undefined));
}

/** What the character pays: the service, or the materials of the Medtech who does it. */
export const sculptPrice = (row: SculptServiceRow, by: SculptBy): number => (by === 'bought' ? row.cost : row.materials);

// ── The surgery as the GM hears of it ─────────────────────────────────────────

/** World-state `bodysculpt_done`: the last surgery, told to the GM once. */
export interface SculptDone {
  type: SculptType;
  by: SculptBy;
  success: boolean;
  change: string;
  lost: number;
  /** ISO time of the request. */
  at: string;
}

/** What the GM reads when the surgery was after `since` (their last message). `change` is the player's text: data. */
export function sculptForGM(raw: unknown, since: string | undefined): { bodysculpting: string; by: string; success: boolean; change: string; humanity_lost: number; hours: number } | undefined {
  const o = asObject(raw);
  const [type, by, success, change, lost, at] = ['type', 'by', 'success', 'change', 'lost', 'at'].map((k) => ownValue(o, k));
  const known = SCULPT_TYPES.find((t) => t === type);
  const who = SCULPT_BY.find((b) => b === by);
  if (!known || !who || typeof success !== 'boolean' || typeof change !== 'string' || typeof lost !== 'number' || typeof at !== 'string') return undefined;
  if (since !== undefined && !(Date.parse(at) > Date.parse(since))) return undefined;
  return {
    bodysculpting: SCULPT_LABELS[known], by: who === 'bought' ? 'a clinic or hospital' : 'another Medtech', success,
    change: cleanChange(change), humanity_lost: lost, hours: success ? SCULPT_HOURS : SCULPT_FAILED_HOURS,
  };
}
