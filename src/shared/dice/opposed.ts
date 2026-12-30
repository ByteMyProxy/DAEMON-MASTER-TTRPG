/**
 * Opposed Skill Checks (#493, Core Rulebook PDF p.130), pure, shared by server and renderer. Against a person the
 * Attacker's STAT + Skill + 1d10 has to beat the Defender's own STAT + Skill + 1d10; the Defender wins a tie, whichever
 * side the player is on. The one sneaking is the Attacker and the one rolling Perception the Defender (p.83, p.133,
 * owner ruling F-S04-006). NET contests have their own resolver (`NetrunningService`).
 */
import { checkAgainstDV } from './index.js';
import { MODIFIER_LIMITS } from './modifiers.js';
import { COMBATANT_LIMITS, CPR_STATS, SKILL_NAME_RE } from '../combat/combatants.js';
import type { CprStat } from '../combat/combatants.js';
import { normSkillName } from '../rules/improvement.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { isValidUUID } from '../utils/uuid.js';

export const OPPOSED_SIDES = ['attacker', 'defender'] as const;
export type OpposedSide = typeof OPPOSED_SIDES[number];

/** Fixed texts; what was sent is never repeated in them. */
export const OPPOSED_ERRORS = {
  INVALID: 'Invalid opposed roll',
  WITH_DV: 'An opposed roll takes no dv',
  CAMPAIGN: 'An opposed roll needs campaign_id',
  NET: 'An opposed roll takes no interface_ability',
  NO_STAT: 'The app does not know the opponent\'s STAT for that skill, and the GM named none',
  UNCONSCIOUS: 'The opponent is Unconscious, so there is nothing to roll against',
} as const;

/** Who the player rolls against. Stored numbers win over the ones in the request. */
export interface OpposedRequest {
  /** The player's side as asked for; Stealth against Perception decides it by itself (`opposedSide`). */
  side?: OpposedSide;
  /** The skill the player rolls. */
  player_skill?: string;
  /** An NPC in the active encounter, or an NPC record of the campaign. */
  opponent_id?: string;
  /** The opponent's name, as the GM knows them. */
  opponent?: string;
  /** The skill the opponent rolls. */
  skill: string;
  /** The STAT of a skill that the catalog does not list. */
  stat?: CprStat;
  /** The GM's numbers, for an opponent whose own the app does not have. */
  stat_value?: number;
  skill_value?: number;
}

/** The opponent's roll as the chat shows it. */
export interface OpposedRollBlock {
  side: OpposedSide;
  name: string;
  skill_name: string;
  d10: number;
  stat: number;
  skill: number;
  modifier: number;
  total: number;
  explodingD10?: number;
  penaltyD10?: number;
}

/** The player as the Defender: they hold on a tie. `checkAgainstDV` stays the Attacker's rule. */
export function holdsAgainst(defenderTotal: number, attackerTotal: number): boolean {
  return !checkAgainstDV(attackerTotal, defenderTotal);
}

export function playerWinsOpposed(side: OpposedSide, player: number, opponent: number): boolean {
  return side === 'attacker' ? checkAgainstDV(player, opponent) : holdsAgainst(player, opponent);
}

/** The player's side: Stealth attacks and Perception defends whatever was asked; else as asked, else the Attacker. */
export function opposedSide(playerSkill: string | undefined, opponentSkill: string, asked?: OpposedSide): OpposedSide {
  const mine = normSkillName(playerSkill ?? '');
  const theirs = normSkillName(opponentSkill);
  if (mine === 'stealth' && theirs === 'perception') return 'attacker';
  if (mine === 'perception' && theirs === 'stealth') return 'defender';
  return asked ?? 'attacker';
}

const KEYS = ['side', 'player_skill', 'opponent_id', 'opponent', 'skill', 'stat', 'stat_value', 'skill_value'] as const;
const DEFAULT_NAME = 'Opponent';

const intIn = (v: unknown, [lo, hi]: readonly [number, number]): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

function skillName(v: unknown): string | undefined {
  const s = typeof v === 'string' && v.length <= 200 ? v.trim() : '';
  return SKILL_NAME_RE.test(s) ? s : undefined;
}

function cleanName(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 2000) return undefined;
  return capCodePoints(stripInvisible(v).replace(/\s+/g, ' ').trim(), COMBATANT_LIMITS.name).trim() || undefined;
}

/** One field of a request as its checked value, or undefined when it is unusable. */
function readField(key: typeof KEYS[number], v: unknown): string | number | undefined {
  switch (key) {
    case 'side': return OPPOSED_SIDES.find((s) => s === v);
    case 'player_skill':
    case 'skill': return skillName(v);
    case 'opponent_id': return typeof v === 'string' && isValidUUID(v) ? v : undefined;
    case 'opponent': return cleanName(v);
    case 'stat': return CPR_STATS.find((s) => s === v);
    case 'stat_value': return intIn(v, COMBATANT_LIMITS.stat) ? v : undefined;
    case 'skill_value': return intIn(v, COMBATANT_LIMITS.skill) ? v : undefined;
  }
}

/** A model writes `Defender` or `emp` now and then. */
function anyCase(key: typeof KEYS[number], v: unknown): unknown {
  if (typeof v !== 'string') return v;
  return key === 'side' ? v.trim().toLowerCase() : key === 'stat' ? v.trim().toUpperCase() : v;
}

function read(raw: unknown, strict: boolean): OpposedRequest | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  if (strict && Object.keys(raw).some((k) => !(KEYS as readonly string[]).includes(k))) return null;
  const out: Record<string, string | number> = {};
  for (const key of KEYS) {
    if (!Object.hasOwn(raw, key)) continue;
    const sent = (raw as Record<string, unknown>)[key];
    const value = readField(key, strict ? sent : anyCase(key, sent));
    if (value !== undefined) out[key] = value;
    else if (strict) return null;
  }
  return out.skill === undefined ? null : out as unknown as OpposedRequest;
}

/** A request body's `opposed`: known fields in range only, else null (the route's fixed 400). */
export function readOpposed(raw: unknown): OpposedRequest | null {
  return read(raw, true);
}

/** The `opposed` of a GM's ROLL_REQUEST: an unusable field is left out, so one bad number does not lose the request. The GM knows no ids. */
export function readGmOpposed(raw: unknown): OpposedRequest | null {
  const out = read(raw, false);
  if (out === null) return null;
  delete out.opponent_id;
  delete out.player_skill;
  return out;
}

const SHOWN_NAME_RE = /^[\p{L}\p{N} .,'’"“”()[\]&/#!-]{1,60}$/u;
const D10 = [1, 10] as const;

/** A shown opponent roll rebuilt from its own numbers (the total is added up again), or null. Used on untrusted fences and chat context. */
export function readOpposedBlock(raw: unknown): OpposedRollBlock | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const own = (k: string): unknown => (Object.hasOwn(raw, k) ? (raw as Record<string, unknown>)[k] : undefined);
  const side = OPPOSED_SIDES.find((s) => s === own('side'));
  const skill_name = skillName(own('skill_name'));
  const [d10, stat, skill, modifier] = [own('d10'), own('stat'), own('skill'), own('modifier')];
  const [up, down] = [own('explodingD10'), own('penaltyD10')];
  if (side === undefined || skill_name === undefined || !intIn(d10, D10) || !intIn(stat, [0, COMBATANT_LIMITS.stat[1]])
    || !intIn(skill, COMBATANT_LIMITS.skill) || !intIn(modifier, MODIFIER_LIMITS.appliedSum)) return null;
  const name = own('name');
  const out: OpposedRollBlock = {
    side, name: shownName(name), skill_name, d10, stat, skill, modifier, total: d10 + stat + skill + modifier,
  };
  if (d10 === 10) {
    if (!intIn(up, D10)) return null;
    out.explodingD10 = up;
    out.total += up;
  } else if (d10 === 1) {
    if (!intIn(down, D10)) return null;
    out.penaltyD10 = down;
    out.total -= down;
  }
  return out;
}

/** A name fit for the chat context: short, letters, digits and plain punctuation; else 'Opponent'. */
export function shownName(name: unknown): string {
  const s = typeof name === 'string' ? capCodePoints(name, 60).trim() : '';
  return SHOWN_NAME_RE.test(s) ? s : DEFAULT_NAME;
}
