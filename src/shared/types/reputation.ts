/** Reputation events kept per campaign (invented cap). */
export const REPUTATION_EVENTS_MAX = 50;
export const REPUTATION_REASON_MAX = 200;

/**
 * One award of Reputation (#625: `level`, and `reason` is the deed), or a change of one faction's view of the character when `faction` is set (#487).
 * An event with an `amount` and no faction is from before #625, when Reputation was added up.
 */
export interface ReputationEvent {
  at: string;
  amount?: number;
  reason: string;
  faction?: string;
  level?: number;
  negative?: true;
  /** Whether the award took the place of the Reputation there was. */
  replaced?: boolean;
  /** Set by hand on the Reputation page. */
  correction?: true;
}

export interface ReputationModifyResult {
  previous_base: number;
  new_base: number;
  reason: string;
}

export interface HeatModifyResult {
  previous_level: number;
  new_level: number;
  source: string;
  consequence_tier: HeatConsequenceTier;
}

export type HeatConsequenceTier = 'none' | 'surveillance' | 'active_pursuit' | 'kill_squad';

export interface ReputationStatus {
  /** The Reputation Level, 0-10. */
  base: number;
  deed?: string;
  negative?: true;
  faction_modifiers: Record<string, number>;
  /** Oldest first. */
  events: ReputationEvent[];
  corpo_heat: {
    level: number;
    decay: number;
    sources: string[];
    consequence_tier: HeatConsequenceTier;
  };
}
