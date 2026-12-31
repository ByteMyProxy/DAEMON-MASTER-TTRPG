import path from 'path';
import Ajv from 'ajv';
import { NotFoundError, ValidationError } from '../../../shared/errors.js';
import { PLACE_ERRORS, applyPlaceChange, currentPlace, placesView, removePlace, type PlaceChange, type PlacesView, type PlaceView } from '../../../shared/rules/places.js';
import { WorldStateSchema } from '../../../shared/schemas/world-state.js';
import type { WorldState } from '../../../shared/types/session.js';
import { isValidUUID } from '../../../shared/utils/uuid.js';
import { getDataDir } from '../../utils/dataDir.js';
import { readJson, updateJson } from '../../utils/json.js';
import type { CampaignManager } from '../campaign/CampaignManager.js';

const ajv = new Ajv();
const isWorldState = ajv.compile(WorldStateSchema);
const EMPTY: WorldState = { character: null, npcs: [], locations: [], facts: [], reputation: { base: 0 }, corpo_heat: { level: 0, decay: 0.1 } };

/** #636: the places in the world state. What a change does is `places.ts`. */
export class PlaceService {
  constructor(private campaignManager: CampaignManager, private dataDir: string = getDataDir()) {}

  private async file(campaignId: string): Promise<string> {
    if (!isValidUUID(campaignId)) throw new ValidationError('Invalid campaign ID format');
    if (!(await this.campaignManager.get(campaignId))) throw new NotFoundError('Campaign');
    return path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: path-join-resolve-traversal -- campaignId is a UUID (above)
  }

  private async write(campaignId: string, act: (state: WorldState) => string | null): Promise<PlacesView> {
    let view: PlacesView | undefined;
    await updateJson<WorldState>(await this.file(campaignId), (state) => {
      const refusal = act(state);
      if (refusal === PLACE_ERRORS.UNKNOWN) throw new NotFoundError('Place');
      if (refusal !== null) throw new ValidationError(refusal);
      if (!isWorldState(state)) {
        // Ajv detail stays in the server log; the client gets fixed text
        console.error('[places] world state invalid', ajv.errorsText(isWorldState.errors));
        throw new ValidationError('Invalid world state');
      }
      view = placesView(state);
      return state;
    }, EMPTY, this.dataDir);
    return view!;
  }

  change(campaignId: string, change: PlaceChange): Promise<PlacesView> { return this.write(campaignId, (state) => applyPlaceChange(state, change)); }
  remove(campaignId: string, name: unknown): Promise<PlacesView> { return this.write(campaignId, (state) => removePlace(state, name)); }

  private async read(campaignId: string): Promise<WorldState> { return readJson<WorldState>(await this.file(campaignId), EMPTY, this.dataDir); }
  async view(campaignId: string): Promise<PlacesView> { return placesView(await this.read(campaignId)); }
  /** For the GM. */
  async current(campaignId: string): Promise<PlaceView | null> { return currentPlace(await this.read(campaignId)); }
}
