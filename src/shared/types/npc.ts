import type { NpcBlock } from '../combat/statBlocks.js';
import type { NpcRole } from '../data/npcRole.js';

export interface NpcRow extends NpcRole {
  id: string;
  campaign_id: string;
  name: string;
  relationship: 'friendly' | 'neutral' | 'hostile' | 'allied' | 'enemy';
  attitude_score: number;
  organization: string | null;
  position: string | null;
  first_met: string;
  last_interaction: string | null;
  backstory: string | null;
  personality_traits: string[] | null;
  plot_hooks: string[] | null;
  favors_owed: number;
  notes: string | null;
  stats: Record<string, number> | null;
  skills: Record<string, number> | null;
  created_by: 'ai' | 'player' | 'manual';
  ai_generated_at: string | null;
  tags: string[] | null;
  pinned: boolean;
  /** #634: what is kept of the stat block they were made from. */
  stat_block: NpcBlock | null;
  /** #504: a fan of the campaign's character. */
  fan: boolean;
  created_at: string;
  updated_at: string;
}

export interface NpcRelationRow {
  id: string;
  campaign_id: string;
  source_npc_id: string;
  target_npc_id: string | null;
  target_label: string | null;
  relation_type: string;
  attitude_score: number;
  description: string | null;
  visibility: 'public' | 'private';
  pinned: boolean;
  created_at: string;
}

export interface NpcInteractionRow {
  id: string;
  npc_id: string;
  campaign_id: string;
  session_id: string | null;
  summary: string;
  created_at: string;
}

export interface IntelRow {
  id: string;
  campaign_id: string;
  source: 'netrun' | 'mission' | 'manual';
  source_ref: string | null;
  description: string;
  estimated_value: string | null;
  loot_type: string | null;
  hot: boolean;
  acquired_at: string;
  attributed_npc_id: string | null;
  attributed_at: string | null;
  resolved_at: string | null;
  created_at: string;
}

export type NpcCreatePayload = Omit<NpcRow,
  'id' | 'campaign_id' | 'created_at' | 'updated_at' | 'ai_generated_at' | 'stat_block' | 'fan' | keyof NpcRole> & Partial<NpcRole> & { fan?: boolean };

/** #634: an NPC with the numbers of a stat block, which the server looks up. */
export type NpcFromBlock = Pick<NpcRow, 'name' | 'relationship' | 'first_met'> & Partial<Omit<NpcCreatePayload, 'stats' | 'skills' | keyof NpcRole>> & { from_block: string };

export type IntelCreatePayload = Pick<IntelRow, 'description' | 'acquired_at'> &
  Partial<Pick<IntelRow, 'source' | 'source_ref' | 'estimated_value' | 'loot_type' | 'hot'>>;
