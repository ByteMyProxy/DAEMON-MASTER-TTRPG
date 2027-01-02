import type { StreetEncounter } from '../combat/encounterRoll.js';
import type { HospitalVisit, ServiceDone } from '../rules/services.js';
import type { HarvestRecord } from '../rules/harvest.js';
import type { MarketDone, NightMarket } from '../rules/nightMarket.js';
import type { SculptDone } from '../rules/bodysculpt.js';
import type { CareDone } from '../combat/care.js';
import type { TherapyDone } from '../rules/therapy.js';
import type { TraumaDone } from '../rules/trauma.js';
import type { ThreatRating } from '../rules/places.js';
import type { ReputationEvent } from './reputation.js';
import type { CyberpunkCharacter } from './character.js';
import type { DefenseState, NetrunState } from './netrun.js';
import type { MissionState } from './mission.js';
import type { RenderingContext } from './rendering.js';
import type { ConsequenceState } from './consequence.js';
import type { Told } from '../utils/toldOnce.js';
import type { SpeedwareState } from '../data/speedware.js';

export interface Session {
  id: string;
  campaign_id: string;
  started_at: string;
  ended_at: string | null;
  summary: string | null;
  end_reason: 'new_chat' | 'manual' | null;
  name: string | null;
  name_locked: boolean;
  beat_chart?: string | null;
}

export interface Snapshot {
  id: string;
  campaign_id: string;
  name: string;
  created_at: string;
  data_path: string;
}

// Raw DB row shapes for snapshot serialization (avoids cross-layer imports)
export interface SnapshotMessage {
  id: string;
  role: 'player' | 'assistant';
  content: string;
  metadata_json: string | null;
  feedback_json: string | null;
  created_at: string;
}

export interface SnapshotInventory {
  character_id: string;
  balance: number;
  items: Record<string, unknown>[];       // character_inventory rows
  transactions: Record<string, unknown>[]; // character_transactions rows
  wishlist: Record<string, unknown>[];    // character_wishlist rows
}

export interface SnapshotNpcState {
  npcs: Record<string, unknown>[];            // npcs rows
  npc_relations: Record<string, unknown>[];   // npc_relations rows
  npc_interactions: Record<string, unknown>[]; // npc_interactions rows
  campaign_intel: Record<string, unknown>[];  // campaign_intel rows
}

/** A row of a table, all its columns. */
export type SnapshotRow = Record<string, string | number | null>;

/** #812: what makes a snapshot the whole campaign (`snapshotParts.ts`); all of it is there from version 7 on. */
export interface SnapshotWhole {
  character: SnapshotRow | null;
  character_name: string | null;
  session_count: number;
  chat: { sessions: SnapshotRow[]; messages: SnapshotRow[] };
  fights: { encounters: SnapshotRow[]; combatants: SnapshotRow[] };
  /** The files as they were, to the letter. */
  files: { architectures: { name: string; content: string }[]; journal: string | null };
}

export interface SnapshotEnvelope {
  snapshot_version: 2 | 3 | 4 | 5 | 6 | 7;
  captured_at: string;
  world_state: WorldState;
  session: Session | null;
  /** The chat of `session`; empty since version 7, where `whole.chat` has it. */
  messages: SnapshotMessage[];
  inventory: SnapshotInventory | null;
  netrun_state?: NetrunState | null;
  npc_state?: SnapshotNpcState | null;
  /** #618: the in-game moment; absent in older snapshots. */
  game_time?: string;
  /** #628: the rows of the I.P. window; absent in older snapshots. */
  ip_state?: Record<'ip_history' | 'ip_session_moments' | 'session_beats', SnapshotRow[]>;
  /** #626: `campaigns.facedown`. */
  facedown?: string | null;
  /** #812: from version 7 on. */
  whole?: SnapshotWhole;
}

// === WorldState Types ===

export interface EntitySource {
  origin: 'pdf' | 'gm' | 'player';
  entity_id?: string;
  chunk_id?: string;
  document_id?: string;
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
  /** #636: one of the five of the book. */
  threat_rating?: ThreatRating;
  /** Free text from before the ratings; shown, never used. */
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
  /** The Reputation Level, 0-10 (#625); read through `readReputation`. */
  base: number;
  /** What it is for; absent above 0: nobody wrote it down. */
  deed?: string;
  /** Won by a shameful deed: it counts against the character. */
  negative?: true;
  faction_modifiers?: Record<string, number>;
  /** What changed the character's Reputation (#487), oldest first, the newest `REPUTATION_EVENTS_MAX` kept. */
  events?: ReputationEvent[];
}

export interface CorpoHeatState {
  level: number;
  decay: number;
  sources?: string[];
}

export interface CyberdeckLoadout {
  deck: string;       // catalog name of the cyberdeck (e.g. "Cyberdeck (Standard Quality)")
  programs: string[]; // program names slotted into this deck
}

export interface WorldState {
  character: CyberpunkCharacter | null;
  npcs: WorldStateNPC[];
  locations: WorldStateLocation[];
  /** #636: the name of the place the character is at; read through `currentPlace`. */
  current_location?: string;
  facts: WorldStateFact[];
  reputation: ReputationState;
  corpo_heat: CorpoHeatState;
  netrun_state?: NetrunState;
  /** #562: the combat Turn (`<encounter id>:<round>`) that went to a Meat Action outside a run. */
  meat_turn_key?: string;
  /** #548: the Speedware the character switched on; read it through `readSpeedwareState`. */
  speedware?: SpeedwareState;
  /** The last therapy, for the GM to tell of once (#556). */
  therapy_done?: TherapyDone;
  /** #534: the newest Quick Fixes and Treatments, for the GM to tell of once each. */
  care_done?: CareDone[];
  /** #538: the newest falls, for the GM to hear of once each. */
  falls_done?: Told[];
  /** #591: the newest crashes of vehicles, told to the GM once. */
  rams_done?: Told[];
  /** #593: who tried to open or to find a vehicle, and who was ejected from one; likewise. */
  vehicles_done?: Told[];
  /** #539: the newest poisons and drugs, likewise. */
  doses_done?: Told[];
  /** The last Humanity Loss from an event (#557): told once, and one message costs Humanity once. */
  trauma_done?: TraumaDone;
  /** The last Bodysculpting, for the GM to tell of once (#557). */
  bodysculpt_done?: SculptDone;
  /** #558: the last body the character took cyberware from. */
  harvest?: HarvestRecord;
  /** The open Night Market (#620). */
  night_market?: NightMarket;
  /** #121: the message whose Night Market was entered last. */
  night_market_done?: MarketDone;
  /** #638: the street encounter the character is in; read it through `readStreetEncounter`. */
  street_encounter?: StreetEncounter;
  /** #623: the hospital visit that is not paid yet, and the message whose service was paid last. */
  hospital?: HospitalVisit;
  service_done?: ServiceDone;
  /** #581: the Defenses in play. They stand in the building, so they outlive a run. */
  defenses?: DefenseState[];
  cyberdeck_loadout?: CyberdeckLoadout[];
  mission_state?: MissionState;
  consequence_state?: ConsequenceState;
  rendering_context?: RenderingContext;
}

// === Beat Chart Types ===

export type BeatType = 'hook' | 'development' | 'cliffhanger' | 'climax' | 'resolution';

export interface BeatEntry {
  type: BeatType;
  /** Which Hook (#633), Climax or Resolution (#631) of the book it is (`BEAT_KINDS`); absent on other beats and on charts from before. */
  kind?: string;
  subtype: string;
  summary: string;
  completed: boolean;
}

export interface BeatChart {
  beats: BeatEntry[];
  current_index: number;
  session_start_iso: string;
}

export type { CyberpunkCharacter } from './character.js';
export type { NetrunState } from './netrun.js';
export type { MissionState } from './mission.js';
export type { RenderingContext } from './rendering.js';
export type { ConsequenceState } from './consequence.js';
