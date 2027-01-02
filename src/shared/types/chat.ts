import type { ImpactBlock, ImpactRequest } from '../rules/charismaticImpact.js';
import type { OpposedRequest, OpposedRollBlock } from '../dice/opposed.js';
import type { Involves } from '../combat/injuryEffects.js';
import type { RollModifier } from '../dice/modifiers.js';
import type { AttackKind } from '../combat/rules.js';

export interface ChatMessage {
  id: string;
  campaign_id: string;
  session_id: string;
  role: 'player' | 'assistant';
  content: string;
  metadata?: MessageMetadata;   // assistant only
  feedback?: MessageFeedback;
  created_at: string;
}

export interface MessageMetadata {
  /** #787: the app had the GM tell an enemy's Turn. The first key, so the database finds it (`GM_REPLY_SQL`). */
  enemy_turn?: true;
  /** #638: a roll on an encounter table, written by the app. The first key (`TOLD_SQL`). */
  encounter?: true;
  /** #789: its Turn was taken back, so it did not happen. The first key, and the only one a player's message has. */
  undone?: true;
  /** #789: the notice of an undo. The first key. */
  undo?: true;
  retrieval: {
    query: string;
    chunks: Array<{ source_id: string; chunk_id: string; content: string; score: number }>;
  };
  tokens: { prompt: number; completion: number };
  latency_ms: number;
}

export interface MessageFeedback {
  regenerated: boolean;
  follow_up_length: number;
  explicit_rating: 1 | -1 | null;
}

// Advisory 1 (milestone): value constrained to primitives only to eliminate need for recursive
// prototype-pollution checks. Game state mutations should never be objects.
export interface StateMutation {
  field: string;
  value?: string | number | boolean | null;
  delta?: number;
  /** #498, `inventory.add` only: `value` is the item, `delta` how many. Checked entry by entry (`readGrant`). */
  category?: string | null;
  ammo_type?: string | null;
  /** #625, `reputation.award` only. Checked by the server (`readAward`). */
  level?: number;
  deed?: string;
  negative?: boolean;
  replace?: boolean;
  /** #636, `location.current` only: `value` is the place. Checked by the server (`readPlaceChange`). */
  threat_rating?: string | null;
}

export interface MechanicsBlock {
  roll?: { skill: string; base: number; dv: number; result: 'HIT' | 'MISS' | 'CRITICAL' };
  /**
   * #472: `amount` is the raw damage before armor; the server applies SP. `armor_remaining` is optional (display).
   * `attack_kind` (epic #478 review) is optional; planGmCombat derives it from `roll.skill` when absent or unknown.
   */
  damage?: { amount: number; location: string; armor_remaining?: number; attack_kind?: AttackKind };
  state_mutations?: StateMutation[];
}

export interface PlayerRollBlock {
  label: string;
  expression: string;
  d10: number;
  stat: number;
  skill: number;
  modifier: number;   // sum of `modifiers` when present
  /** #468: the named terms (display only; `total` already includes them). Absent on old history fences. */
  modifiers?: RollModifier[];
  total: number;
  dv?: number;
  hit?: boolean;
  crit: boolean;
  fumble: boolean;
  explodingD10?: number;
  penaltyD10?: number;
  /** #471: the two d10s of a percentile roll (client display only; the expression carries the dice). */
  percentile?: { tens: number; ones: number };
  /** #493: the opponent's own roll; there is no `dv` then, and `hit` says whether the player won. */
  opposed?: OpposedRollBlock;
  /** #504: what a Charismatic Impact check was for; `hit` says whether it worked. */
  impact?: ImpactBlock;
}

export interface RollRequestBlock {
  label: string;
  dice: string;    // e.g. "1d10"
  stat?: string;   // stat name (for display only)
  skill?: string;  // skill name (for display only)
  dv?: number;
  /** #468: GM terms, sanitized by sanitizeGmModifiers (source 'gm'). */
  modifiers?: RollModifier[];
  /** #493: against a person, in place of `dv` (readGmOpposed). */
  opposed?: OpposedRequest;
  /** #532: what the check involves, for the Critical Injuries that only count then. */
  involves?: Involves[];
  /** #504: what a Charismatic Impact check is for (readGmImpact). */
  impact?: ImpactRequest;
}

export interface IpMomentFencePayload {
  playstyle: 'warrior' | 'socializer' | 'explorer' | 'roleplayer';
  tier: 10 | 20 | 30 | 40 | 50 | 60 | 70 | 80;
  note: string;
}
