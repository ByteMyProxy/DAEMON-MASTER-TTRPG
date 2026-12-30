import path from 'path';
import Ajv from 'ajv';
import { v4 as uuidv4 } from 'uuid';
import type { CampaignManager } from '../campaign/CampaignManager.js';
import type { DatabaseService } from '../database/sqlite.js';
import type { GameDataService } from '../GameDataService.js';
import type { InventoryService } from '../inventory/InventoryService.js';
import type { NpcService } from '../npc/NpcService.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import { WorldStateSchema } from '../../../shared/schemas/world-state.js';
import type { WorldState } from '../../../shared/types/session.js';
import { DYING_ERRORS, deathOf } from '../../../shared/combat/dying.js';
import { defaultRng, type RngFn } from '../../../shared/dice/index.js';
import { isMarketContact, marketPast, NIGHT_MARKET_ERRORS, readMarketOffer, rollShelves, type MarketWay, type NightMarket, type WayIn } from '../../../shared/rules/nightMarket.js';
import { isUuidShaped } from '../../../shared/utils/uuid.js';
import { getDataDir } from '../../utils/dataDir.js';
import { readJson, updateJson } from '../../utils/json.js';
import { newestGmMessage } from '../chat/gmReply.js';

const validateWorldState = new Ajv().compile(WorldStateSchema);

const DEFAULT_WORLD_STATE: WorldState = {
  character: null, npcs: [], locations: [], facts: [],
  reputation: { base: 0, faction_modifiers: {} },
  corpo_heat: { level: 0, decay: 0.1, sources: [] },
};

/** The campaign's Night Market (#620, #121), kept in the world state: at most one, until its hours or the game session are over. */
export class NightMarketService {
  constructor(
    private readonly db: DatabaseService,
    private readonly campaignManager: CampaignManager,
    private readonly gameData: GameDataService,
    private readonly inventoryService: InventoryService,
    private readonly npcService: NpcService,
    private readonly dataDir: string = getDataDir(),
  ) {}

  private async worldState(campaignId: string): Promise<string> {
    if (!isUuidShaped(campaignId)) throw new ValidationError('Invalid campaign ID format');
    if (!await this.campaignManager.get(campaignId)) throw new NotFoundError('Campaign');
    // nosemgrep: path-join-resolve-traversal -- campaignId is a UUID (checked above)
    return path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json');
  }

  private async change(campaignId: string, act: (state: WorldState) => void): Promise<void> {
    await updateJson<WorldState>(await this.worldState(campaignId), (state) => this.db.getDatabase().transaction(() => {
      act(state);
      if (!validateWorldState(state)) {
        console.error('[night-market] world state invalid');
        throw new ValidationError('Invalid world state');
      }
      return state;
    })(), DEFAULT_WORLD_STATE, this.dataDir);
  }

  async get(campaignId: string): Promise<NightMarket | null> {
    return (await this.read(campaignId)).market;
  }

  /** The open market, who or what gets the character into another one, and the message whose market they have already been to. */
  async read(campaignId: string): Promise<{ market: NightMarket | null; ways: MarketWay[]; been: string | null }> {
    const state = await readJson<WorldState>(await this.worldState(campaignId), DEFAULT_WORLD_STATE, this.dataDir);
    return { market: state.night_market ?? null, ways: this.ways(campaignId), been: state.night_market_done?.message_id ?? null };
  }

  private ways(campaignId: string): MarketWay[] {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    return [
      ...this.npcService.list(campaignId).filter(isMarketContact).map(({ id, name }) => ({ by: 'contact' as const, id, name })),
      ...(characterId === null ? [] : this.inventoryService.marketInvitations(characterId).map(({ id, name }) => ({ by: 'invitation' as const, id, name }))),
    ];
  }

  /**
   * The character goes into the Night Market the GM's newest message leads to: rolls what it has. The offer is read from the stored
   * message, so a client can invent nothing; one message opens one market. Nothing is used up or rolled when it is refused.
   */
  async enter(campaignId: string, messageId: string, way: { by: WayIn; id?: string }, rng: RngFn = defaultRng): Promise<NightMarket> {
    let market: NightMarket | undefined;
    await this.change(campaignId, (state) => {
      const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
      if (characterId === null) throw new ConflictError(NIGHT_MARKET_ERRORS.NO_CHARACTER);
      if (deathOf(state.character) !== null) throw new ConflictError(DYING_ERRORS.DEAD);
      const message = newestGmMessage(this.db.getDatabase(), campaignId);
      if (message?.id !== messageId) throw new ConflictError(NIGHT_MARKET_ERRORS.NOT_NEWEST);
      const offer = readMarketOffer(message.content);
      if (offer === null) throw new ConflictError(NIGHT_MARKET_ERRORS.NO_OFFER);
      if (marketPast(state.night_market_done, message)) throw new ConflictError(NIGHT_MARKET_ERRORS.BEEN);
      const open = way.by === 'password' ? offer.password === true : this.ways(campaignId).some((w) => w.by === way.by && w.id === way.id);
      if (!open) throw new ConflictError(NIGHT_MARKET_ERRORS.NO_WAY_IN);
      const wished = new Set(this.inventoryService.getWishlist(characterId).map((w) => w.item_key));
      const shelves = rollShelves(this.gameData.getEconomy(), this.gameData.getAll(), rng, wished);
      if (!shelves) throw new ConflictError(NIGHT_MARKET_ERRORS.NO_TABLES);
      if (way.by === 'invitation') this.inventoryService.useMarketInvitation(characterId, way.id!);
      const at = new Date().toISOString();
      market = { id: uuidv4(), opened_at: at, host: offer.host, place: offer.place, hours_left: offer.hours, shelves };
      state.night_market = market;
      state.night_market_done = { message_id: messageId, at };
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

  /** The game session is over, and the market with it. Never rejects: a session ends and begins all the same. */
  async sessionOver(campaignId: string): Promise<void> {
    try {
      if (await this.get(campaignId)) await this.close(campaignId);
    } catch {
      console.error('[night-market] could not close with the session');
    }
  }
}
