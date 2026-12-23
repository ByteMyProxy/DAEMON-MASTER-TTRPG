/** Reputation events kept per campaign (invented cap). */
export const REPUTATION_EVENTS_MAX = 50;
export const REPUTATION_REASON_MAX = 200;

/** One change of Reputation, or of one faction's view of the character when `faction` is set (#487). */
export interface ReputationEvent {
  at: string;
  amount: number;
  reason: string;
  faction?: string;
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
  base: number;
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
