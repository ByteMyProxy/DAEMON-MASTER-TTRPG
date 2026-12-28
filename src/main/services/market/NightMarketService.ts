import path from 'path';
import Ajv from 'ajv';
import { v4 as uuidv4 } from 'uuid';
import type { CampaignManager } from '../campaign/CampaignManager.js';
import type { GameDataService } from '../GameDataService.js';
import type { InventoryService } from '../inventory/InventoryService.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import { WorldStateSchema } from '../../../shared/schemas/world-state.js';
import type { WorldState } from '../../../shared/types/session.js';
import { defaultRng, type RngFn } from '../../../shared/dice/index.js';
import { NIGHT_MARKET_ERRORS, rollShelves, type NightMarket } from '../../../shared/rules/nightMarket.js';
import { isUuidShaped } from '../../../shared/utils/uuid.js';
import { getDataDir } from '../../utils/dataDir.js';
import { readJson, updateJson } from '../../utils/json.js';

const validateWorldState = new Ajv().compile(WorldStateSchema);

const DEFAULT_WORLD_STATE: WorldState = {
  character: null, npcs: [], locations: [], facts: [],
  reputation: { base: 0, faction_modifiers: {} },
  corpo_heat: { level: 0, decay: 0.1, sources: [] },
};

/** The campaign's Night Market (#620), kept in the world state: at most one is open. */
export class NightMarketService {
  constructor(
    private readonly campaignManager: CampaignManager,
    private readonly gameData: GameDataService,
    private readonly inventoryService: InventoryService,
    private readonly dataDir: string = getDataDir(),
  ) {}

  private async worldState(campaignId: string): Promise<string> {
    if (!isUuidShaped(campaignId)) throw new ValidationError('Invalid campaign ID format');
    if (!await this.campaignManager.get(campaignId)) throw new NotFoundError('Campaign');
    // nosemgrep: path-join-resolve-traversal -- campaignId is a UUID (checked above)
    return path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json');
  }

  private async change(campaignId: string, act: (state: WorldState) => void): Promise<void> {
    await updateJson<WorldState>(await this.worldState(campaignId), (state) => {
      act(state);
      if (!validateWorldState(state)) {
        console.error('[night-market] world state invalid');
        throw new ValidationError('Invalid world state');
      }
      return state;
    }, DEFAULT_WORLD_STATE, this.dataDir);
  }

  async get(campaignId: string): Promise<NightMarket | null> {
    const state = await readJson<WorldState>(await this.worldState(campaignId), DEFAULT_WORLD_STATE, this.dataDir);
    return state.night_market ?? null;
  }

  /** Rolls a market and opens it. Nothing is rolled while one is open or without the tables (#252). */
  async open(campaignId: string, rng: RngFn = defaultRng): Promise<NightMarket> {
    let market: NightMarket | undefined;
    await this.change(campaignId, (state) => {
      if (state.night_market) throw new ConflictError(NIGHT_MARKET_ERRORS.OPEN);
      const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
      const wished = new Set(characterId ? this.inventoryService.getWishlist(characterId).map((w) => w.item_key) : []);
      const shelves = rollShelves(this.gameData.getEconomy(), this.gameData.getAll(), rng, wished);
      if (!shelves) throw new ConflictError(NIGHT_MARKET_ERRORS.NO_TABLES);
      market = { id: uuidv4(), opened_at: new Date().toISOString(), shelves };
      state.night_market = market;
    });
    console.log(`[night-market] opened: ${market!.shelves.map((s) => `d6 ${s.roll}, d10 ${s.count}, d100 ${s.entries.map((e) => e.roll).join(' ')}`).join('; ')}`);
    return market!;
  }

  async close(campaignId: string): Promise<void> {
    await this.change(campaignId, (state) => {
      if (!state.night_market) throw new ConflictError(NIGHT_MARKET_ERRORS.NONE);
      delete state.night_market;
    });
  }
}
