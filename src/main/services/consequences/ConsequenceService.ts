import path from 'path';
import Ajv from 'ajv';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { updateJson, readJson } from '../../utils/json.js';
import { ValidationError, NotFoundError } from '../../../shared/errors.js';
import { WorldStateSchema } from '../../../shared/schemas/world-state.js';
import type { WorldState } from '../../../shared/types/session.js';
import { dateOf } from '../../../shared/rules/calendar.js';
import { applyPlan, comeDue, dueForGM, plannedForGM, type ConsequencePlan } from '../../../shared/rules/consequences.js';
import { isUuidShaped } from '../../../shared/utils/uuid.js';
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

/** What the GM plans for later (#849). The rules are in `src/shared/rules/consequences.ts`; only the GM ever reads a plan. */
export class ConsequenceService {
  constructor(private campaignManager: CampaignManager, private dataDir: string = getDataDir()) {}

  private getWorldStatePath(campaignId: string): string {
    // SEC: Validate UUID format before using in path to prevent path traversal
    if (!isUuidShaped(campaignId)) throw new ValidationError('Invalid campaign ID format');
    // nosemgrep: path-join-resolve-traversal — campaignId validated as UUID above; throws ValidationError on non-UUID input before reaching this line
    return path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json');
  }

  /** Stores, replaces or drops a plan. One whose heat is there already comes due at once. */
  async plan(campaignId: string, plan: ConsequencePlan): Promise<void> {
    if (!(await this.campaignManager.get(campaignId))) throw new NotFoundError('Campaign');
    await updateJson<WorldState>(this.getWorldStatePath(campaignId), (state) => {
      const date = dateOf(this.campaignManager.gameTime(campaignId));
      applyPlan(state, plan, date);
      comeDue(state, date);
      if (!validateWorldState(state)) {
        // Ajv detail stays in the server log; the client gets fixed text
        console.error('[consequences] world state invalid', ajv.errorsText(validateWorldState.errors));
        throw new ValidationError('Invalid world state');
      }
      return state;
    }, DEFAULT_WORLD_STATE, this.dataDir);
  }

  /** What came due since the GM last spoke, and what is still to come; each absent without any. */
  async forGM(campaignId: string, since: string | undefined): Promise<{ consequences_now?: ReturnType<typeof dueForGM>; consequences_planned?: ReturnType<typeof plannedForGM> }> {
    const state = await readJson<WorldState>(this.getWorldStatePath(campaignId), DEFAULT_WORLD_STATE, this.dataDir);
    return { consequences_now: dueForGM(state, since), consequences_planned: plannedForGM(state) };
  }
}
