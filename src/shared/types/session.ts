export interface Session {
  id: string;
  campaign_id: string;
  started_at: string;
  ended_at: string | null;
  summary: string | null;
}

export interface Snapshot {
  id: string;
  campaign_id: string;
  name: string;
  created_at: string;
  data_path: string;
}

export interface WorldState {
  character: unknown;
  npcs: unknown[];
  locations: unknown[];
  facts: unknown[];
  reputation: unknown;
  corpo_heat: unknown;
}
