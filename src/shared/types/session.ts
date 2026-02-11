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

// === WorldState Types ===

export interface EntitySource {
  origin: 'pdf' | 'gm' | 'player';
  entity_id?: string;
  chunk_id?: string;
  document_id?: string;
}

export interface CyberpunkCharacter {
  name: string;
  role: 'Solo' | 'Netrunner' | 'Tech' | 'Medtech' | 'Media' | 'Exec' | 'Lawman' | 'Fixer' | 'Nomad' | 'Rockerboy';
  handle?: string;
  stats?: {
    INT?: number;
    REF?: number;
    DEX?: number;
    COOL?: number;
    WILL?: number;
    LUCK?: number;
    MOVE?: number;
    BODY?: number;
    EMP?: number;
  };
  hp?: { current?: number; max?: number };
  humanity?: number;
  death_save?: number;
  skills?: Array<{ name: string; level: number; stat: string }>;
  cyberware?: string[];
  gear?: string[];
  weapons?: string[];
  armor?: { head?: number; body?: number };
  money?: number;
  lifepath?: string;
  ip?: number;
  wounds?: string[];
  conditions?: string[];
}

export interface WorldStateNPC {
  name: string;
  handle?: string;
  role?: string;
  faction?: string;
  description?: string;
  stats?: Record<string, number>;
  attitude?: 'friendly' | 'neutral' | 'hostile';
  location_id?: string;
  notes?: string;
  source?: EntitySource;
}

export interface WorldStateLocation {
  name: string;
  district?: string;
  type?: string;
  description?: string;
  dangerLevel?: string;
  notable_npcs?: string[];
  notes?: string;
  source?: EntitySource;
}

export interface WorldStateFact {
  content: string;
  category?: 'lore' | 'relationship' | 'event' | 'rumor' | 'quest';
  tags?: string[];
  source?: EntitySource;
  created_at?: string;
  session_id?: string;
}

export interface ReputationState {
  base: number;
  faction_modifiers?: Record<string, number>;
}

export interface CorpoHeatState {
  level: number;
  decay: number;
  sources?: string[];
}

export interface WorldState {
  character: CyberpunkCharacter | null;
  npcs: WorldStateNPC[];
  locations: WorldStateLocation[];
  facts: WorldStateFact[];
  reputation: ReputationState;
  corpo_heat: CorpoHeatState;
}
