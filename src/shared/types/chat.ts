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
export interface StateMutation { field: string; value?: string | number | boolean | null; delta?: number }

export interface MechanicsBlock {
  roll?: { skill: string; base: number; dv: number; result: 'HIT' | 'MISS' | 'CRITICAL' };
  damage?: { amount: number; location: string; armor_remaining: number };
  state_mutations?: StateMutation[];
}
