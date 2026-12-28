export interface Campaign {
  id: string;
  name: string;
  created_at: string;
  last_played: string | null;
  session_count: number;
  character_name: string | null;
  tone: CampaignTone;
  corpo_heat_decay: number;
  reputation_base: number;
  /** #643: subjects that never appear in the story. */
  lines: string[];
  /** #643: subjects that may happen but are not described. */
  veils: string[];
}

export type CampaignTone = 'gritty' | 'heroic' | 'neon-noir' | 'survival';

export interface CampaignMetadata {
  id: string;
  name: string;
  session_count: number;
  last_played: string | null;
  tone: CampaignTone;
  character_name: string | null;
}

export interface CreateCampaignInput {
  name: string;
  tone: CampaignTone;
  character_name?: string;
  lines?: string[];
  veils?: string[];
}

export interface UpdateCampaignInput {
  lines?: string[];
  veils?: string[];
}
