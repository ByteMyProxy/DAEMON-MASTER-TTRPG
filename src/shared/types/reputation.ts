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
  corpo_heat: {
    level: number;
    decay: number;
    sources: string[];
    consequence_tier: HeatConsequenceTier;
  };
}
