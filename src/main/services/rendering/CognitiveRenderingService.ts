import path from 'path';
import Ajv from 'ajv';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { readJson } from '../../utils/json.js';
import { NotFoundError } from '../../../shared/errors.js';
import { WorldStateSchema } from '../../../shared/schemas/world-state.js';
import type { WorldState, WorldStateNPC, WorldStateLocation, WorldStateFact } from '../../../shared/types/session.js';
import type { Mission } from '../../../shared/types/mission.js';
import type { DetailLevel, RenderedInfo } from '../../../shared/types/rendering.js';
import { getDataDir } from '../../utils/dataDir.js';

const ajv = new Ajv();
const validateWorldState = ajv.compile(WorldStateSchema);

const DEFAULT_WORLD_STATE: WorldState = {
  character: null,
  npcs: [],
  locations: [],
  facts: [],
  reputation: { base: 0, faction_modifiers: {} },
  corpo_heat: { level: 0, decay: 0.1, sources: [] },
};

export class CognitiveRenderingService {
  private db: DatabaseService;
  private campaignManager: CampaignManager;
  private dataDir: string;

  constructor(
    db: DatabaseService,
    campaignManager: CampaignManager,
    dataDir: string = getDataDir(),
  ) {
    this.db = db;
    this.campaignManager = campaignManager;
    this.dataDir = dataDir;
  }

  private getWorldStatePath(campaignId: string): string {
    return path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: path-join-resolve-traversal -- campaignId is a UUID validated at the route layer (isValidUUID in routes/rendering.ts) and must exist in the DB (validateCampaign); UUIDs cannot contain path traversal sequences
  }

  private async validateCampaign(campaignId: string): Promise<void> {
    const campaign = await this.campaignManager.get(campaignId);
    if (!campaign) throw new NotFoundError('Campaign');
  }

  /**
   * Determine the detail level based on player location and target location.
   * Precedence: detail_overrides > calculated proximity.
   */
  getDetailLevel(
    playerLocation: string,
    targetLocation: string,
    worldState: WorldState,
  ): DetailLevel {
    // Check for override first
    const override = worldState.rendering_context?.detail_overrides?.[targetLocation];
    if (override) return override;

    // Same location = immediate
    if (playerLocation === targetLocation) return 'immediate';

    // Find district information
    const playerLoc = worldState.locations.find((l) => l.name === playerLocation);
    const targetLoc = worldState.locations.find((l) => l.name === targetLocation);

    // No district or unknown location = rumored
    if (!playerLoc?.district || !targetLoc?.district) return 'rumored';

    // Same district = adjacent
    if (playerLoc.district === targetLoc.district) return 'adjacent';

    // Different district = distant
    return 'distant';
  }

  /**
   * Filter location information based on detail level.
   * - immediate: 100% (all fields)
   * - adjacent: 60% (remove notes, dangerLevel)
   * - distant: 20% (name, district only)
   * - rumored: 5% (name only, marked as rumor)
   */
  filterLocationInfo(location: WorldStateLocation, detailLevel: DetailLevel): RenderedInfo {
    const filtered_fields: string[] = [];

    switch (detailLevel) {
      case 'immediate':
        return {
          content: JSON.stringify(location, null, 2),
          detail_level: detailLevel,
          filtered_fields,
        };

      case 'adjacent': {
        const partial: Partial<WorldStateLocation> = {
          name: location.name,
          district: location.district,
          type: location.type,
          description: location.description,
          notable_npcs: location.notable_npcs,
          source: location.source,
        };
        filtered_fields.push('notes', 'dangerLevel', 'threat_rating');
        return {
          content: JSON.stringify(partial, null, 2),
          detail_level: detailLevel,
          filtered_fields,
        };
      }

      case 'distant': {
        const minimal = {
          name: location.name,
          district: location.district,
        };
        filtered_fields.push('type', 'description', 'dangerLevel', 'threat_rating', 'notable_npcs', 'notes', 'source');
        return {
          content: JSON.stringify(minimal, null, 2),
          detail_level: detailLevel,
          filtered_fields,
        };
      }

      case 'rumored': {
        const rumor = {
          name: location.name,
          rumor: 'You\'ve heard whispers about this place...',
        };
        filtered_fields.push('district', 'type', 'description', 'dangerLevel', 'threat_rating', 'notable_npcs', 'notes', 'source');
        return {
          content: JSON.stringify(rumor, null, 2),
          detail_level: detailLevel,
          filtered_fields,
        };
      }
    }
  }

  /**
   * Filter NPC information based on detail level.
   * - immediate: 100% (full info)
   * - adjacent: 60% (remove stats)
   * - distant: 20% (name, role only)
   * - rumored: 5% (name only)
   */
  filterNPCInfo(npc: WorldStateNPC, detailLevel: DetailLevel): RenderedInfo {
    const filtered_fields: string[] = [];

    switch (detailLevel) {
      case 'immediate':
        return {
          content: JSON.stringify(npc, null, 2),
          detail_level: detailLevel,
          filtered_fields,
        };

      case 'adjacent': {
        const partial: Partial<WorldStateNPC> = {
          name: npc.name,
          handle: npc.handle,
          role: npc.role,
          faction: npc.faction,
          description: npc.description,
          attitude: npc.attitude,
          location_id: npc.location_id,
          notes: npc.notes,
          source: npc.source,
        };
        filtered_fields.push('stats');
        return {
          content: JSON.stringify(partial, null, 2),
          detail_level: detailLevel,
          filtered_fields,
        };
      }

      case 'distant': {
        const minimal = {
          name: npc.name,
          role: npc.role,
        };
        filtered_fields.push('handle', 'faction', 'description', 'stats', 'attitude', 'location_id', 'notes', 'source');
        return {
          content: JSON.stringify(minimal, null, 2),
          detail_level: detailLevel,
          filtered_fields,
        };
      }

      case 'rumored': {
        const rumor = {
          name: npc.name,
        };
        filtered_fields.push('handle', 'role', 'faction', 'description', 'stats', 'attitude', 'location_id', 'notes', 'source');
        return {
          content: JSON.stringify(rumor, null, 2),
          detail_level: detailLevel,
          filtered_fields,
        };
      }
    }
  }

  /**
   * Filter fact information based on detail level.
   * - immediate: 100% (full fact)
   * - adjacent: 60% (full fact)
   * - distant: 20% (category only)
   * - rumored: 5% (vague hint)
   */
  filterFactInfo(fact: WorldStateFact, detailLevel: DetailLevel): RenderedInfo {
    const filtered_fields: string[] = [];

    switch (detailLevel) {
      case 'immediate':
      case 'adjacent':
        return {
          content: JSON.stringify(fact, null, 2),
          detail_level: detailLevel,
          filtered_fields,
        };

      case 'distant': {
        const minimal = {
          category: fact.category || 'unknown',
        };
        filtered_fields.push('content', 'tags', 'source', 'created_at', 'session_id');
        return {
          content: JSON.stringify(minimal, null, 2),
          detail_level: detailLevel,
          filtered_fields,
        };
      }

      case 'rumored': {
        const rumor = {
          hint: 'Something about this seems important...',
        };
        filtered_fields.push('content', 'category', 'tags', 'source', 'created_at', 'session_id');
        return {
          content: JSON.stringify(rumor, null, 2),
          detail_level: detailLevel,
          filtered_fields,
        };
      }
    }
  }

  /**
   * Filter mission information, gating unrevealed objectives and complications.
   */
  filterMissionInfo(mission: Mission, detailLevel: DetailLevel): RenderedInfo {
    const filtered_fields: string[] = [];
    const filtered: Partial<Mission> = {
      id: mission.id,
      name: mission.name,
      type: mission.type,
      status: mission.status,
      fixer: mission.fixer,
      created_at: mission.created_at,
      ...(mission.danger ? { danger: mission.danger, pay: mission.pay } : {}),
    };

    // Filter objectives based on revealed status
    filtered.objectives = mission.objectives.filter((obj) => obj.revealed);
    if (filtered.objectives.length < mission.objectives.length) {
      filtered_fields.push('objectives (unrevealed)');
    }

    // Filter complications based on triggered status
    filtered.complications = mission.complications.filter((comp) => comp.triggered);
    if (filtered.complications.length < mission.complications.length) {
      filtered_fields.push('complications (untriggered)');
    }

    // NPCs: filter hidden_info
    filtered.npcs = mission.npcs.map((npc) => ({
      name: npc.name,
      role: npc.role,
      known_info: npc.known_info,
      hidden_info: [], // Always hidden until revealed
    }));
    if (mission.npcs.some((npc) => npc.hidden_info.length > 0)) {
      filtered_fields.push('npcs.hidden_info');
    }

    filtered.rewards = mission.rewards;
    filtered.revealed_info = mission.revealed_info;

    return {
      content: JSON.stringify(filtered, null, 2),
      detail_level: detailLevel,
      filtered_fields,
    };
  }

  /**
   * Render a complete scene at a location with all elements filtered by proximity.
   */
  async renderScene(
    campaignId: string,
    locationId: string,
  ): Promise<{
    location: RenderedInfo;
    npcs: RenderedInfo[];
    facts: RenderedInfo[];
  }> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);
    const worldState = await readJson<WorldState>(wsPath, DEFAULT_WORLD_STATE, this.dataDir);

    // Find the target location
    const location = worldState.locations.find((l) => l.name === locationId);
    if (!location) throw new NotFoundError('Location');

    // Determine player location (default to locationId if not set)
    const playerLocation = worldState.rendering_context?.player_location || locationId;

    // Calculate detail level for this location
    const detailLevel = this.getDetailLevel(playerLocation, locationId, worldState);

    // Filter location info
    const locationInfo = this.filterLocationInfo(location, detailLevel);

    // Filter NPCs at this location
    const npcsAtLocation = worldState.npcs.filter((npc) => npc.location_id === locationId);
    const filteredNpcs = npcsAtLocation.map((npc) => this.filterNPCInfo(npc, detailLevel));

    // Filter facts related to this location (by tags or session context)
    const factsAtLocation = worldState.facts.filter(
      (fact) => fact.tags?.includes(locationId) || fact.tags?.includes(location.district || ''),
    );
    const filteredFacts = factsAtLocation.map((fact) => this.filterFactInfo(fact, detailLevel));

    return {
      location: locationInfo,
      npcs: filteredNpcs,
      facts: filteredFacts,
    };
  }
}
