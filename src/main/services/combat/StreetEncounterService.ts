import path from 'path';
import { randomBytes } from 'crypto';
import {
  ENCOUNTER_ROLL_ERRORS, bountyLimit, bountyOf, encounterForGM, encounterText, hasBounty, peopleOf, placedLines, plain, readStreetEncounter, rollEncounter, tableAt,
  type FightGroups, type GMEncounter, type StreetEncounter, type StreetEncounterView,
} from '../../../shared/combat/encounterRoll.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import type { RngFn } from '../../../shared/dice/index.js';
import { deathOf } from '../../../shared/combat/dying.js';
import { currentPlace } from '../../../shared/rules/places.js';
import { ENCOUNTER_ERRORS } from '../../../shared/combat/combatants.js';
import type { ChatMessage } from '../../../shared/types/chat.js';
import type { EncounterTable } from '../../../shared/types/gamedata.js';
import type { WorldState } from '../../../shared/types/session.js';
import { isValidUUID } from '../../../shared/utils/uuid.js';
import { getDataDir } from '../../utils/dataDir.js';
import { readJson } from '../../utils/json.js';
import { blockCatalog } from '../blockCatalog.js';
import type { CampaignManager } from '../campaign/CampaignManager.js';
import type { ChatService } from '../chat/ChatService.js';
import type { GameDataService } from '../GameDataService.js';
import type { InventoryService } from '../inventory/InventoryService.js';
import type { NetrunningService } from '../netrunning/NetrunningService.js';
import type { EncounterService } from './EncounterService.js';

const EMPTY: WorldState = { character: null, npcs: [], locations: [], facts: [], reputation: { base: 0 }, corpo_heat: { level: 0, decay: 0.1 } };

export interface RollOrder { time?: EncounterTable; whole_table?: boolean; sessionId?: string }

/** #638: the street encounter of a campaign: rolled, turned into a fight, over. The rules are `encounterRoll.ts`; this is the one place that writes it. */
export class StreetEncounterService {
  constructor(
    private readonly campaigns: CampaignManager,
    private readonly netrunning: Pick<NetrunningService, 'changeStreetEncounter'>,
    private readonly encounters: Pick<EncounterService, 'getActive'>,
    private readonly gameData: GameDataService,
    private readonly chat: Pick<ChatService, 'persistMessage'>,
    private readonly money: Pick<InventoryService, 'adjustBalance'>,
    private readonly dataDir: string = getDataDir(),
  ) {}

  private async read(campaignId: string): Promise<{ e: StreetEncounter | null; dead: boolean }> {
    if (!isValidUUID(campaignId)) throw new ValidationError('Invalid campaign ID format');
    if (!(await this.campaigns.get(campaignId))) throw new NotFoundError('Campaign');
    // nosemgrep: path-join-resolve-traversal -- campaignId is a UUID (above)
    const state = await readJson<WorldState>(path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json'), EMPTY, this.dataDir);
    return { e: readStreetEncounter(state.street_encounter), dead: deathOf(state.character) !== null };
  }

  /** Who is in it by the rows of now; null: the catalog has another row in the place of one. */
  private people(e: StreetEncounter): FightGroups | null {
    return peopleOf(this.gameData.getEncounters(), e, { ...blockCatalog(this.gameData), defenses: this.gameData.getNetArchitecture() });
  }

  private bountyMax(): number | undefined { return bountyLimit(this.gameData.getEconomy()); }

  private viewOf(campaignId: string, e: StreetEncounter | null, dead: boolean): StreetEncounterView {
    const now = tableAt(this.campaigns.gameTime(campaignId));
    const people = e && this.people(e);
    const bounty = e && bountyOf(e, this.bountyMax(), dead);
    return { encounter: e, now, people: people && { app_can_place: placedLines(people.specs), yours: people.left }, ...(bounty ? { bounty } : {}) };
  }

  async view(campaignId: string): Promise<StreetEncounterView> {
    const { e, dead } = await this.read(campaignId);
    return this.viewOf(campaignId, e, dead);
  }

  /** For the GM. */
  async forGM(campaignId: string): Promise<GMEncounter | null> {
    const { e, dead } = await this.read(campaignId);
    return e && encounterForGM(e, this.people(e), this.bountyMax(), dead);
  }

  /** One roll. In the Executive Zone nothing is rolled or changed, and `text` says so. */
  async roll(campaignId: string, order: RollOrder, rng?: RngFn): Promise<StreetEncounterView & { message?: ChatMessage; text?: string }> {
    let made: StreetEncounter | null = null;
    let quiet: string | undefined;
    let dead = false;
    await this.netrunning.changeStreetEncounter(campaignId, (state) => {
      if (this.encounters.getActive(campaignId)) throw new ConflictError(ENCOUNTER_ROLL_ERRORS.IN_FIGHT);
      dead = deathOf(state.character) !== null;
      const here = currentPlace(state);
      const rolled = rollEncounter({
        rows: this.gameData.getEncounters(), table: order.time ?? tableAt(this.campaigns.gameTime(campaignId)), wholeTable: order.whole_table === true,
        ...(here ? { place: here.name } : {}), ...(here?.threat_rating ? { rating: here.threat_rating } : {}),
      }, rng);
      if (rolled === ENCOUNTER_ROLL_ERRORS.NOTHING_HERE) {
        quiet = rolled;
        made = readStreetEncounter(state.street_encounter);
        return;
      }
      if (typeof rolled === 'string') throw new ConflictError(rolled);
      made = { id: randomBytes(4).toString('hex'), at: new Date().toISOString(), ...rolled };
      state.street_encounter = made;
    }, rng);
    const message = made && quiet === undefined && order.sessionId !== undefined ? this.say(campaignId, order.sessionId, made) : undefined;
    return { ...this.viewOf(campaignId, made, dead), ...(message ? { message } : {}), ...(quiet ? { text: quiet } : {}) };
  }

  /** The session can have been deleted meanwhile: what was rolled stands without the line. */
  private say(campaignId: string, sessionId: string, e: StreetEncounter): ChatMessage | undefined {
    try {
      return this.chat.persistMessage(campaignId, sessionId, 'assistant', encounterText(e), {
        encounter: true, retrieval: { query: '', chunks: [] }, tokens: { prompt: 0, completion: 0 }, latency_ms: 0,
      });
    } catch {
      console.warn('[encounter] the roll could not be written to the chat');
      return undefined;
    }
  }

  /** The encounter with this id as it is stored now, or the refusal. */
  private standing(state: WorldState, id: string): StreetEncounter {
    const e = readStreetEncounter(state.street_encounter);
    if (e?.id !== id) throw new ConflictError(ENCOUNTER_ROLL_ERRORS.GONE);
    return e;
  }

  /** It comes to blows: everybody the app can build is put on the board, once. */
  async fight(campaignId: string, id: string, rng?: RngFn): Promise<StreetEncounterView> {
    let now!: StreetEncounter;
    let dead = false;
    await this.netrunning.changeStreetEncounter(campaignId, (state) => {
      const e = this.standing(state, id);
      if (!state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
      if (e.on_board) throw new ConflictError(ENCOUNTER_ROLL_ERRORS.ON_BOARD);
      dead = deathOf(state.character) !== null;
      const people = this.people(e);
      if (!people) throw new ConflictError(ENCOUNTER_ROLL_ERRORS.CHANGED);
      if (people.specs.length === 0) throw new ConflictError(ENCOUNTER_ROLL_ERRORS.NOBODY);
      now = { ...e, on_board: true };
      state.street_encounter = now;
      return people.specs;
    }, rng);
    return this.viewOf(campaignId, now, dead);
  }

  /** #639: the GM says that the character has earned a share: paid once for each encounter, never more than a dangerous job pays. */
  async bounty(campaignId: string, id: string, eb: number): Promise<StreetEncounterView> {
    let now!: StreetEncounter;
    await this.netrunning.changeStreetEncounter(campaignId, (state) => {
      const e = this.standing(state, id);
      if (!hasBounty(e)) throw new ConflictError(ENCOUNTER_ROLL_ERRORS.NO_BOUNTY);
      if (e.bounty !== undefined) throw new ConflictError(ENCOUNTER_ROLL_ERRORS.BOUNTY_PAID);
      const most = this.bountyMax();
      if (most === undefined) throw new ConflictError(ENCOUNTER_ROLL_ERRORS.NO_PAY);
      if (eb > most) throw new ConflictError(ENCOUNTER_ROLL_ERRORS.BOUNTY_MAX);
      const character = this.campaigns.getCampaignCharacterId(campaignId);
      if (!character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
      if (deathOf(state.character) !== null) throw new ConflictError(ENCOUNTER_ROLL_ERRORS.DEAD);
      this.money.adjustBalance(character, eb, `Bounty: ${plain(e.title)}`, 'income');
      now = { ...e, bounty: eb };
      state.street_encounter = now;
    });
    return this.viewOf(campaignId, now, false);
  }

  /** They part. A fight that is on goes on. */
  async over(campaignId: string, id: string): Promise<StreetEncounterView> {
    await this.netrunning.changeStreetEncounter(campaignId, (state) => {
      this.standing(state, id);
      delete state.street_encounter;
    });
    return this.viewOf(campaignId, null, false);
  }
}
