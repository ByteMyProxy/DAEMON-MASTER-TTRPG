import { create } from 'zustand';
import { ApiError, apiClient } from '@/lib/api';
import { useGMContextStore } from '@/state/gmContextStore';
import { useCombatStore } from '@/state/combatStore';
import { useCampaignStore } from '@/state/campaignStore';
import { isOtherCampaign, onCampaignChange } from '@/state/activeCampaign';
import { NETRUN_ACTIONS, type NetrunActionType } from '@/lib/mechanicsDispatcher';
import { playerRollFromServer, type ServerRollResponse } from '@/lib/diceTrayRoll';
import type { ActiveProgram, DefenseView, ICENode, NetrunState, NetFloor, NetRating, ArchitectureMeta, ArchitectureListEntry } from '@shared/types/netrun';
import { ICE_ID_RE, isFoeId, isRunnerId } from '@shared/types/netrun';
import { activeRunners, isDemon, isRunner, slideFloors, type Foe, type ProgramTarget } from '@shared/netrunning/rules';
import { readPersonnelEffect } from '@shared/netrunning/programEffects';
import { getProgramByName } from '@shared/data/GameDataLoader';
import { isFloorAbility, type FloorAbility } from '@shared/netrunning/abilities';
import type { AreaAttackResult, CombatResult } from '@shared/types/combat';
import type { AreaTargetBody } from '@/lib/fireModes';
import type { RequestTerm } from '@shared/dice/modifiers';
import { isDefenseOrder, type DefenseOrder } from '@shared/netrunning/defenses';
import { useDiceStore } from '@/state/diceStore';
import type { PlayerRollBlock } from '@shared/types/chat';
import { SHOP_ERRORS, type ShopFloor } from '@shared/netrunning/architecturePrice';
import { missingDataText, type ArchitectureOutcome } from './netrunErrors';

/** The last Scanner check and what the GM has placed; which of it was found is the GM's call. */
export interface ScanReport { total: number; architectures: { name: string; display?: string }[] }

/** The GM gets the netrunning rules with this card even without a run: the chat looks for "scan" in the text. */
export const SCANNER_LABEL = 'Scanner — Interface (Meat Action)';

/** How the roll of an ability is named, and what a success and a failure are called (`RollFeedback`); none: it cannot fail. */
export const ABILITY_ROLLS: Record<FloorAbility | 'virus', { label: string; outcome?: readonly [string, string] }> = {
  backdoor: { label: 'Backdoor vs Password', outcome: ['OPEN', 'IT HOLDS'] },
  cloak: { label: 'Cloak' },
  control: { label: 'Control vs Control Node', outcome: ['TAKEN', 'IT RESISTS'] },
  'eye-dee': { label: 'Eye-Dee vs File', outcome: ['IDENTIFIED', 'UNKNOWN'] },
  pathfinder: { label: 'Pathfinder' },
  virus: { label: 'Virus', outcome: ['PLANTED', 'FAILED'] },
};

interface NetrunningState {
  lastScan: ScanReport | null;
  /** Shown beside the Scanner button only. */
  scanError: string | null;
  /** The Defenses in play (#581), as the player may see them. */
  defenses: DefenseView[];
  state: NetrunState | null;
  lastRoll: PlayerRollBlock | null;
  loading: boolean;
  error: string | null;
  /** The fixed text when the last refusal was for want of rulebook data. */
  dataMissing: string | null;
  architectureList: ArchitectureListEntry[];
  generatedFloors: NetFloor[] | null;
  pendingArchitectureName: string | null;

  fetchState: (campaignId: string) => Promise<void>;
  fetchArchitectures: (campaignId: string) => Promise<void>;
  generateArchitecture: (campaignId: string, name: string, difficulty: NetRating, context?: string, floor_count?: number, archMeta?: ArchitectureMeta) => Promise<ArchitectureOutcome>;
  deleteArchitecture: (campaignId: string, name: string) => Promise<void>;
  /** #585: buys the design for `total`. Answers null, or the text of the refusal. */
  buyArchitecture: (campaignId: string, name: string, floors: ShopFloor[], total: number) => Promise<string | null>;
  jackIn: (campaignId: string, architectureId: string, deck?: string) => Promise<void>;
  jackOut: (campaignId: string, safe: boolean) => Promise<void>;
  navigateToFloor: (campaignId: string, targetIndex: number) => Promise<void>;
  endTurn: (campaignId: string) => Promise<void>;
  /** The GM's own Interface Check: their DV against the player's roll. */
  resolveCheck: (campaignId: string, playerRoll: number, targetRoll: number) => Promise<void>;
  /** One attack on Black ICE, rolled by the server (#565). */
  fightIce: (campaignId: string, using: ActiveProgram | 'zap', ice: Foe) => Promise<void>;
  /** #572: a Slide past one Black ICE to a floor of `slideFloors`; the server rolls both sides and moves the runner. */
  slideIce: (campaignId: string, ice: ICENode, floor: number) => Promise<void>;
  /** #573, #574: one Interface Ability on the runner's floor, rolled by the server. */
  tryAbility: (campaignId: string, ability: FloorAbility) => Promise<void>;
  /** One thing attached to a Control Node the runner holds; without a `device` the node itself. A Defense takes an order (#581). */
  operateNode: (campaignId: string, level: string, device?: string, order?: DefenseOrder) => Promise<void>;
  fetchDefenses: (campaignId: string) => Promise<void>;
  /** #581: counters a Defense in Meatspace (answers the roll and its result), or gives a countered one an order by Agent. Rejects on a refusal. */
  defenseAction: (campaignId: string, defense: DefenseView, action: 'counter' | DefenseOrder) => Promise<{ roll?: ServerRollResponse; countered?: boolean }>;
  /** #582: makes the attack of a drone that is due. Rejects on a refusal. */
  defenseAttack: (campaignId: string, attack: DefenseAttackBody) => Promise<CombatResult | AreaAttackResult>;
  /** NET Actions into the Virus the GM priced: all that are left, or `netActions`. */
  workOnVirus: (campaignId: string, netActions?: number) => Promise<void>;
  dropVirus: (campaignId: string) => Promise<void>;
  scan: (campaignId: string) => Promise<void>;
  takeMeatAction: (campaignId: string) => Promise<void>;
  /** `iceId`: whom own Black ICE is sent at (#578). */
  switchProgram: (campaignId: string, target: ProgramTarget, on: boolean, iceId?: string) => Promise<void>;
  extinguishFire: (campaignId: string) => Promise<void>;
  /** #571: what the Backup Drive holds goes back on the deck, a Meat Action. */
  restorePrograms: (campaignId: string) => Promise<void>;
  setLastRoll: (block: PlayerRollBlock | null) => void;
  clearError: () => void;
  setPendingArchitectureName: (name: string | null) => void;
  importArchitecture: (campaignId: string, name: string, floors: unknown[], archMeta?: ArchitectureMeta, difficulty?: NetRating) => Promise<ArchitectureOutcome>;
}

export interface DefenseAttackBody {
  combatant_id: string; /** One target, or `targets` for what hits an area (#773). */ target_id?: string; targets?: AreaTargetBody[]; weapon: string; dv?: number; dodge?: boolean; interpose?: boolean; /** #593 */ no_glass?: true; location: 'head' | 'body'; modifiers?: RequestTerm[];
}

/** Outcome of a generate/import whose campaign the player has left: nothing to select or show. */
const LEFT_CAMPAIGN: ArchitectureOutcome = { ok: false, dataMissing: false };


/** A GM fence `ice_id` (#369) is used only when it is a valid ICE id. */
function isIceId(value: unknown): value is string {
  return typeof value === 'string' && ICE_ID_RE.test(value);
}

/** Left out it is the Architecture of the run; one that is no name must not be taken for that. */
function namesArchitecture({ architecture }: { architecture?: unknown }): boolean {
  if (architecture == null || typeof architecture === 'string') return true;
  console.warn('[netrunning] payload.architecture must be a string');
  return false;
}

function syncGMContext(state: NetrunState | null): void {
  if (state?.active) {
    // Register a minimal sentinel — full netrun state is already injected server-side
    // via netrunCompact in worldStateJson. Passing the full state here blows the 4096-byte
    // gm_context cap, dropping the entire slice and preventing getNetrunningPersona() from
    // being called (so DIVE_LOG / NETRUN_ACTION fence docs never reach the GM).
    useGMContextStore.getState().registerContext('netrunning', { active: true });
  } else if (useNetrunningStore.getState().architectureList.length > 0) {
    // Without a run the GM still needs the rules once there are Architectures: they can be built, scanned or entered
    useGMContextStore.getState().registerContext('netrunning', { active: false });
  } else {
    useGMContextStore.getState().unregisterContext('netrunning');
  }
}

/**
 * #472: Black ICE brain damage and Cyberdeck fire are written to the saved HP by the server, in the same write as the
 * dive. The HP display re-reads the combat status after each action that can hurt the player; no client delta.
 */
function refreshPlayerHp(campaignId: string): void {
  if (!isOtherCampaign(campaignId)) void useCombatStore.getState().fetchStatus(campaignId);
}

/** An enemy Netrunner's HP is the combatant's (#579): the tracker re-reads the fight after an attack on them. */
async function refreshEncounter(campaignId: string): Promise<void> {
  if (useCombatStore.getState().encounter && !isOtherCampaign(campaignId)) await useCombatStore.getState().fetchEncounter(campaignId);
}

/** #582: a Defense that acts can start a fight and can hurt the player. */
async function refreshFight(campaignId: string): Promise<void> {
  if (isOtherCampaign(campaignId)) return;
  await useCombatStore.getState().fetchEncounter(campaignId);
  refreshPlayerHp(campaignId);
}

/** #585: server texts a refused purchase may show. */
const PURCHASE_REFUSALS: ReadonlySet<string> = new Set([...Object.values(SHOP_ERRORS), 'Insufficient funds']);

/** Ends a request: an answer or failure for a campaign the player has left only clears `loading` (#652). */
function settle(campaignId: string, patch: Partial<NetrunningState>): void {
  useNetrunningStore.setState(isOtherCampaign(campaignId) ? { loading: false } : { ...patch, loading: false });
}

/** Shows a dive the server returned, unless the player has left its campaign. */
function applyDive(campaignId: string, state: NetrunState | null, extra: Partial<NetrunningState> = {}): void {
  const wasActive = useNetrunningStore.getState().state?.active === true;
  settle(campaignId, { state, scanError: null, ...extra }); // a refused Scanner check was about the dive before
  if (isOtherCampaign(campaignId)) return;
  syncGMContext(state);
  if (wasActive && !state?.active) void useNetrunningStore.getState().fetchArchitectures(campaignId); // its log and Cloak are on the list
}

/** One request that answers with the run. `rolled`: the ability whose roll comes with it; its DV stays the GM's. */
async function act(campaignId: string, path: string, body: Record<string, unknown>, rolled?: keyof typeof ABILITY_ROLLS): Promise<void> {
  useNetrunningStore.setState({ loading: true, error: null, dataMissing: null });
  try {
    const { result, netrun_state } = await apiClient.post<{ result?: { success?: boolean; roll?: ServerRollResponse }; netrun_state: NetrunState }>(
      `/api/netrunning/${path}/${campaignId}`, body,
    );
    if (!rolled || !result?.roll) return applyDive(campaignId, netrun_state); // a Virus that takes longer has no roll yet
    const { label, outcome } = ABILITY_ROLLS[rolled];
    const { block } = playerRollFromServer(result.roll, label, netrun_state.interface_rank);
    applyDive(campaignId, netrun_state, { lastRoll: { ...block, ...(outcome ? { hit: result.success } : {}) } });
  } catch (err) {
    settle(campaignId, { error: String(err) });
  }
}

/** Posts one GM fence; a refusal is a fixed line in the console, so the GM's other fences still run. */
async function postFence(path: string, body: unknown, name: string, method: 'post' | 'delete' = 'post'): Promise<boolean> {
  try {
    await apiClient[method](`/api/netrunning/${path}`, body);
    return true;
  } catch {
    console.warn(`[netrunning] ${name} refused`);
    return false;
  }
}

/** Only the last request for the Defenses counts. */
let defenseRequest = 0;

/** What the store holds before anything of a campaign is read. */
const NO_CAMPAIGN = {
  state: null, defenses: [], lastRoll: null, loading: false, error: null, dataMissing: null,
  architectureList: [], generatedFloors: null, pendingArchitectureName: null, lastScan: null, scanError: null,
} satisfies Partial<NetrunningState>;

export const useNetrunningStore = create<NetrunningState>((set) => ({
  ...NO_CAMPAIGN,

  fetchArchitectures: async (campaignId) => {
    try {
      const data = await apiClient.get<{ architectures: ArchitectureListEntry[] }>(`/api/netrunning/${campaignId}/architectures-meta`);
      if (isOtherCampaign(campaignId)) return;
      set({ architectureList: data.architectures });
      syncGMContext(useNetrunningStore.getState().state);
    } catch {
      // non-critical — silently ignore
    }
  },

  generateArchitecture: async (campaignId, name, difficulty, context, floor_count, archMeta) => {
    console.log('[NET:GENERATE] store: starting generation', { campaignId, name, difficulty, floor_count });
    set({ loading: true, error: null, dataMissing: null });
    try {
      const data = await apiClient.post<{ floors: NetFloor[] }>(
        `/api/netrunning/generate/${campaignId}`,
        {
          difficulty,
          name,
          ...(context ? { context } : {}),
          ...(floor_count !== undefined ? { floor_count } : {}),
          ...(archMeta ? { arch_meta: archMeta } : {}),
        }
      );
      const listData = await apiClient.get<{ architectures: ArchitectureListEntry[] }>(`/api/netrunning/${campaignId}/architectures-meta`);
      console.log('[NET:GENERATE] store: success — floors:', data.floors.length, '| architectures:', listData.architectures.length);
      settle(campaignId, { generatedFloors: data.floors, architectureList: listData.architectures });
      if (isOtherCampaign(campaignId)) return LEFT_CAMPAIGN;
      // Ensure narrator is loaded so GM knows GENERATE_ARCHITECTURE spec in follow-up turns
      useGMContextStore.getState().registerContext('netrunning', { active: false });
      await refreshEncounter(campaignId); // the Defenses of one it replaced left the queue
      return { ok: true };
    } catch (err) {
      console.error('[NET:GENERATE] store: generation error:', err);
      const dataMissing = missingDataText(err);
      settle(campaignId, { error: String(err), dataMissing });
      if (isOtherCampaign(campaignId)) return LEFT_CAMPAIGN;
      return { ok: false, dataMissing: dataMissing !== null };
    }
  },

  buyArchitecture: async (campaignId, name, floors, total) => {
    set({ loading: true });
    try {
      await apiClient.post(`/api/netrunning/buy-architecture/${campaignId}`, { name, floors, total });
    } catch (err) {
      settle(campaignId, {});
      return err instanceof ApiError && PURCHASE_REFUSALS.has(err.message) ? err.message : 'The purchase failed';
    }
    await useNetrunningStore.getState().fetchArchitectures(campaignId);
    settle(campaignId, {});
    return isOtherCampaign(campaignId) ? 'You have left that campaign' : null;
  },

  deleteArchitecture: async (campaignId, name) => {
    try {
      await apiClient.delete(`/api/netrunning/architectures/${campaignId}/${encodeURIComponent(name)}`);
      if (isOtherCampaign(campaignId)) return;
      set((s) => ({ architectureList: s.architectureList.filter((a) => a.name !== name) }));
      await refreshEncounter(campaignId); // its Defenses left the queue
    } catch (err) {
      if (!isOtherCampaign(campaignId)) set({ error: String(err) });
    }
  },

  fetchState: async (campaignId) => {
    set({ loading: true, error: null, dataMissing: null });
    try {
      const data = await apiClient.get<{ state: NetrunState | null }>(
        `/api/netrunning/status/${campaignId}`
      );
      applyDive(campaignId, data.state);
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  jackIn: async (campaignId, architectureId, deck) => {
    set({ loading: true, error: null, dataMissing: null });
    try {
      const data = await apiClient.post<{ netrun_state: NetrunState }>(
        `/api/netrunning/jack-in/${campaignId}`,
        { architectureId, ...(deck ? { deck } : {}) }
      );
      applyDive(campaignId, data.netrun_state, { generatedFloors: null });
      refreshPlayerHp(campaignId);
      await refreshEncounter(campaignId); // a Demon takes its Defenses, which moves them in the queue (#581)
    } catch (err) {
      settle(campaignId, { error: String(err), dataMissing: missingDataText(err) });
    }
  },

  navigateToFloor: async (campaignId, targetIndex) => {
    set({ loading: true, error: null, dataMissing: null });
    try {
      const data = await apiClient.post<{ state: NetrunState }>(
        `/api/netrunning/navigate/${campaignId}`,
        { targetIndex }
      );
      applyDive(campaignId, data.state);
      refreshPlayerHp(campaignId); // an ambush can hurt
      await refreshEncounter(campaignId); // so can own Black ICE in wait there, an enemy Netrunner (#580)
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  jackOut: async (campaignId, safe) => {
    set({ loading: true, error: null, dataMissing: null });
    try {
      const data = await apiClient.post<{ netrun_state: NetrunState }>(
        `/api/netrunning/jack-out/${campaignId}`,
        { safe }
      );
      applyDive(campaignId, data.netrun_state);
      refreshPlayerHp(campaignId);
      await refreshEncounter(campaignId); // the runner's Defenses have another controller now (#581)
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  endTurn: async (campaignId) => {
    set({ loading: true, error: null, dataMissing: null });
    try {
      const data = await apiClient.post<{ netrun_state: NetrunState }>(
        `/api/netrunning/turn/end/${campaignId}`,
        {}
      );
      applyDive(campaignId, data.netrun_state);
      refreshPlayerHp(campaignId);
      await refreshEncounter(campaignId); // #562: in combat the Turn passed to the next combatant
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  resolveCheck: async (campaignId, playerRoll, targetRoll) => {
    set({ loading: true, error: null, dataMissing: null });
    try {
      await apiClient.post(`/api/netrunning/abilities/interface_check/${campaignId}`, { playerRoll, targetRoll });
      const data = await apiClient.get<{ state: NetrunState | null }>(`/api/netrunning/status/${campaignId}`);
      applyDive(campaignId, data.state);
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  fightIce: async (campaignId, using, ice) => {
    set({ loading: true, error: null, dataMissing: null });
    try {
      const { result, netrun_state } = await apiClient.post<{ result: { success: boolean; iceRoll: number; roll: ServerRollResponse }; netrun_state: NetrunState }>(
        `/api/netrunning/ice-action/${campaignId}`,
        { iceId: ice.id, ...(using === 'zap' ? { action: 'zap' } : { action: 'attack', programId: using.id, programName: using.name }) },
      );
      const label = `${using === 'zap' ? 'Zap' : using.name} vs ${ice.name} ${isDemon(ice) || (isRunner(ice) && (using === 'zap' || readPersonnelEffect(getProgramByName(using.name)) !== null)) ? 'Interface' : 'DEF'}`;
      const { block } = playerRollFromServer(result.roll, label, netrun_state.interface_rank);
      applyDive(campaignId, netrun_state, { lastRoll: { ...block, dv: result.iceRoll, hit: result.success } });
      await refreshEncounter(campaignId); // the HP of an enemy Netrunner, the Defenses of a Demon that went down
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  slideIce: async (campaignId, ice, floor) => {
    set({ loading: true, error: null, dataMissing: null });
    try {
      const { result, netrun_state } = await apiClient.post<{ result: { success: boolean; iceRoll: number; roll: ServerRollResponse }; netrun_state: NetrunState }>(
        `/api/netrunning/ice-action/${campaignId}`, { action: 'slide', iceId: ice.id, floor },
      );
      const { block } = playerRollFromServer(result.roll, `Slide vs ${ice.name} PER`, netrun_state.interface_rank);
      applyDive(campaignId, netrun_state, { lastRoll: { ...block, dv: result.iceRoll, hit: result.success } });
      refreshPlayerHp(campaignId); // an ambush can wait on the next floor
      await refreshEncounter(campaignId);
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  tryAbility: async (campaignId, ability) => {
    await act(campaignId, `abilities/${ability}`, {}, ability);
    if (ability === 'control') await refreshEncounter(campaignId); // the node's Defenses act on the runner's Turn now (#581)
  },
  operateNode: async (campaignId, level, device, order) => {
    await act(campaignId, 'operate-node', { level, ...(device === undefined ? {} : { device }), ...(order === undefined ? {} : { order }) });
    if (order !== undefined) await refreshFight(campaignId);
  },

  fetchDefenses: async (campaignId) => {
    const mine = ++defenseRequest;
    try {
      const { defenses } = await apiClient.get<{ defenses: DefenseView[] }>(`/api/netrunning/defenses/${campaignId}`);
      if (mine === defenseRequest && !isOtherCampaign(campaignId)) set({ defenses: defenses ?? [] });
    } catch {
      // what is shown stays; the next change of the run or the fight asks again
    }
  },

  defenseAction: async (campaignId, defense, action) => {
    set({ loading: true });
    try {
      const { state, defenses, ...result } = await apiClient.post<{ roll?: ServerRollResponse; countered?: boolean; state: NetrunState | null; defenses: DefenseView[] }>(
        `/api/netrunning/defense-action/${campaignId}`, { architecture: defense.architecture, defense: defense.id, action },
      );
      defenseRequest++; // an older answer must not undo this one
      applyDive(campaignId, state, { defenses });
      await refreshFight(campaignId);
      return result;
    } catch (err) {
      settle(campaignId, {});
      throw err;
    }
  },

  defenseAttack: async (campaignId, attack) => {
    const { result, state, defenses } = await apiClient.post<{ result: CombatResult | AreaAttackResult; state: NetrunState | null; defenses: DefenseView[] }>(
      '/api/game/defense-attack', { campaign_id: campaignId, ...attack },
    );
    defenseRequest++;
    applyDive(campaignId, state, { defenses });
    return result;
  },

  workOnVirus: async (campaignId, netActions) => {
    await act(campaignId, 'virus/work', netActions === undefined ? {} : { net_actions: netActions }, 'virus');
    await refreshEncounter(campaignId); // one that switches a Demon off frees its Defenses
  },
  dropVirus: (campaignId) => act(campaignId, 'virus/drop', {}),

  scan: async (campaignId) => {
    set({ loading: true, scanError: null, lastScan: null });
    try {
      const { roll, rank, architectures, netrun_state } = await apiClient.post<{
        roll: ServerRollResponse; rank: number; architectures: ScanReport['architectures']; netrun_state?: NetrunState;
      }>(`/api/netrunning/abilities/scanner/${campaignId}`, {});
      const report = { lastScan: { total: roll.total, architectures } };
      // Without a run there is no dive to show: the log of the last one stays
      if (netrun_state) applyDive(campaignId, netrun_state, report);
      else settle(campaignId, report);
      // The GM says what this check finds (Core PDF p.200)
      if (!isOtherCampaign(campaignId)) useDiceStore.getState().setPendingRoll(playerRollFromServer(roll, SCANNER_LABEL, rank).block);
    } catch (err) {
      settle(campaignId, { scanError: err instanceof ApiError ? err.message : 'Scan failed' });
    }
  },

  takeMeatAction: async (campaignId) => {
    set({ loading: true, error: null, dataMissing: null });
    try {
      const data = await apiClient.post<{ state: NetrunState }>(`/api/netrunning/meat-action/${campaignId}`, {});
      applyDive(campaignId, data.state);
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  switchProgram: async (campaignId, target, on, iceId) => {
    set({ loading: true, error: null, dataMissing: null });
    try {
      const data = await apiClient.post<{ netrun_state: NetrunState }>(
        `/api/netrunning/${on ? 'rezz' : 'deactivate'}-program/${campaignId}`,
        { programId: target.id, programName: target.name, ...(on && iceId !== undefined ? { iceId } : {}) }
      );
      applyDive(campaignId, data.netrun_state);
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  restorePrograms: async (campaignId) => {
    set({ loading: true, error: null, dataMissing: null });
    try {
      const data = await apiClient.post<{ state: NetrunState | null }>(`/api/netrunning/restore-programs/${campaignId}`, {});
      applyDive(campaignId, data.state);
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  extinguishFire: async (campaignId) => {
    set({ loading: true, error: null, dataMissing: null });
    try {
      const data = await apiClient.post<{ state: NetrunState | null }>(
        `/api/netrunning/extinguish-fire/${campaignId}`,
        {}
      );
      applyDive(campaignId, data.state);
      await refreshEncounter(campaignId); // #773: the fire may be on their row
      refreshPlayerHp(campaignId); // no longer on fire
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  setLastRoll: (block) => set({ lastRoll: block }),
  clearError: () => set({ error: null, dataMissing: null }),
  setPendingArchitectureName: (name) => set({ pendingArchitectureName: name }),

  importArchitecture: async (campaignId, name, floors, archMeta, difficulty) => {
    set({ loading: true, error: null, dataMissing: null });
    try {
      await apiClient.post(
        `/api/netrunning/import/${campaignId}`,
        { name, floors, ...(archMeta ? { arch_meta: archMeta } : {}), ...(difficulty ? { difficulty } : {}) }
      );
      const listData = await apiClient.get<{ architectures: ArchitectureListEntry[] }>(`/api/netrunning/${campaignId}/architectures-meta`);
      settle(campaignId, { architectureList: listData.architectures });
      if (isOtherCampaign(campaignId)) return LEFT_CAMPAIGN;
      useGMContextStore.getState().registerContext('netrunning', { active: false });
      await refreshEncounter(campaignId); // the Defenses of one it replaced left the queue
      return { ok: true };
    } catch (err) {
      const dataMissing = missingDataText(err);
      settle(campaignId, { error: String(err), dataMissing });
      if (isOtherCampaign(campaignId)) return LEFT_CAMPAIGN;
      return { ok: false, dataMissing: dataMissing !== null };
    }
  },
}));

// #562: the combat tracker can end the runner's Turn, start a Round (Black ICE acts) or take the Meat Action
useCombatStore.subscribe((now, before) => {
  const campaignId = useCampaignStore.getState().activeCampaign?.id;
  // A burning cyberdeck goes on hurting after the run (#569), and a triggered Defense needs none (#582)
  const { state, defenses } = useNetrunningStore.getState();
  if (!campaignId || !(state?.active || now.status?.on_fire || defenses.some((d) => d.triggered))) return;
  const turnMoved = now.encounter?.turn_version !== before.encounter?.turn_version;
  // #579: the HP of an enemy Netrunner, and whether they are defeated, are their combatant's
  const linked = new Set(useNetrunningStore.getState().state?.netrunners?.flatMap((r) => r.combatant?.id ?? []));
  const enemies = (s: typeof now) => (linked.size === 0 ? '' : JSON.stringify([s.encounter?.id, s.encounter?.combatants.filter((c) => linked.has(c.id)).map((c) => [c.id, c.hp?.current, c.defeated])]));
  if (!turnMoved && now.last?.result === before.last?.result && (now.encounter === before.encounter || enemies(now) === enemies(before))) return;
  void useNetrunningStore.getState().fetchState(campaignId);
  if (turnMoved) refreshPlayerHp(campaignId);
});

/**
 * Dispatches a NETRUN_ACTION fence action to the store.
 * Called from ChatPanel when the GM emits a NETRUN_ACTION fence, with the GM message's own campaign id.
 * Validates action enum and per-action payload shape before dispatching.
 */
export async function dispatchNetrunAction(
  campaignId: string,
  parsed: { action: string; payload: Record<string, unknown> },
): Promise<void> {
  if (!NETRUN_ACTIONS.includes(parsed.action as NetrunActionType)) {
    console.warn(`[netrunning] Unknown netrun action: ${parsed.action}`);
    return;
  }

  // Per-action payload shape validation
  switch (parsed.action as NetrunActionType) {
    case 'move_floor':
      if (typeof parsed.payload?.level !== 'string') {
        console.warn('[netrunning] move_floor: payload.level must be a string');
        return;
      }
      break;
    case 'encounter_ice':
      if (typeof parsed.payload?.ice_name !== 'string') {
        console.warn('[netrunning] encounter_ice: payload.ice_name must be a string');
        return;
      }
      // ice_id is optional (#369); when present it must be a valid ICE id
      if (parsed.payload?.ice_id != null && !isIceId(parsed.payload.ice_id)) {
        console.warn('[netrunning] encounter_ice: payload.ice_id must be a valid ICE id');
        return;
      }
      // pursuing is optional — defaults to true if omitted (GM adds ICE to pursuit)
      break;
    case 'end_turn':
      break; // no payload required
    case 'jack_out':
      break; // payload.safe is optional
    case 'program_update':
      if (typeof parsed.payload?.program_name !== 'string') {
        console.warn('[netrunning] program_update: payload.program_name must be a string');
        return;
      }
      if (typeof parsed.payload?.status !== 'string') {
        console.warn('[netrunning] program_update: payload.status must be a string');
        return;
      }
      // A wrong id must not send the program at another one
      if (parsed.payload.status === 'rezzed' && parsed.payload.ice_id != null && !isFoeId(parsed.payload.ice_id)) {
        console.warn('[netrunning] program_update: payload.ice_id must be the id of an enemy in the Architecture');
        return;
      }
      break;
    case 'ice_combat': {
      const action = parsed.payload?.action as string;
      if (!['attack', 'zap', 'slide'].includes(action)) {
        console.warn('[netrunning] ice_combat: payload.action must be attack|zap|slide');
        return;
      }
      // A wrong id must not hit another node
      if (parsed.payload?.ice_id != null && !isFoeId(parsed.payload.ice_id)) {
        console.warn('[netrunning] ice_combat: payload.ice_id must be the id of an enemy in the Architecture');
        return;
      }
      break;
    }
    case 'interface_ability': {
      const ability = parsed.payload?.ability;
      if (ability === 'scanner' || ability === 'virus' || isFloorAbility(ability)) break; // the server rolls them (#572-#574)
      if (ability !== 'interface_check') {
        console.warn('[netrunning] interface_ability: payload.ability must be a valid ability key');
        return;
      }
      if (typeof parsed.payload?.player_roll !== 'number') {
        console.warn('[netrunning] interface_ability: payload.player_roll must be a number');
        return;
      }
      if (typeof parsed.payload?.target_roll !== 'number') {
        console.warn('[netrunning] interface_ability: payload.target_roll must be a number');
        return;
      }
      break;
    }
    case 'virus_offer':
      if (typeof parsed.payload !== 'object' || parsed.payload === null) {
        console.warn('[netrunning] virus_offer: payload must be an object');
        return;
      }
      break; // the server reads the rest
    case 'virus_removed':
      if (typeof parsed.payload?.id !== 'string') {
        console.warn('[netrunning] virus_removed: payload.id must be a string');
        return;
      }
      if (!namesArchitecture(parsed.payload)) return;
      break;
    case 'operate_node':
      if (typeof parsed.payload?.level !== 'string') {
        console.warn('[netrunning] operate_node: payload.level must be a string');
        return;
      }
      break;
    case 'netrunner_enters':
      if (typeof parsed.payload?.name !== 'string') {
        console.warn('[netrunning] netrunner_enters: payload.name must be a string');
        return;
      }
      break;
    case 'netrunner_leaves':
      if (!isRunnerId(parsed.payload?.id) && typeof parsed.payload?.name !== 'string') {
        console.warn('[netrunning] netrunner_leaves: payload needs the id or the name');
        return;
      }
      break;
    case 'defense_state':
      if (typeof parsed.payload?.defense !== 'string') {
        console.warn('[netrunning] defense_state: payload.defense must be a string');
        return;
      }
      break;
    case 'password_known':
      if (typeof parsed.payload?.level !== 'string') {
        console.warn('[netrunning] password_known: payload.level must be a string');
        return;
      }
      if (!namesArchitecture(parsed.payload)) return;
      break;
  }

  // Dispatch to backend — returns Promise so ChatPanel can await sequential batches
  const store = useNetrunningStore.getState();
  const netState = store.state;
  const scanning = parsed.action === 'interface_ability' && parsed.payload.ability === 'scanner';
  // A Scanner check, a Password learned in play, a Virus somebody destroys and a Defense in Meatspace need no run
  if (!netState?.active && !scanning && !['password_known', 'virus_removed', 'defense_state'].includes(parsed.action)) return;

  // Every request goes to the GM message's own campaign; once another campaign is active the fence does nothing.
  if (!campaignId || useCampaignStore.getState().activeCampaign?.id !== campaignId) return;

  if (scanning) {
    await store.scan(campaignId);
    return;
  }

  switch (parsed.action as NetrunActionType) {
    case 'end_turn':
      await store.endTurn(campaignId);
      break;
    case 'jack_out': {
      const safe = parsed.payload?.safe !== false;
      await store.jackOut(campaignId, safe);
      break;
    }
    case 'move_floor': {
      const targetLevelStr = String(parsed.payload?.level ?? '');
      const floors = store.state?.floors ?? ([] as NetFloor[]);
      const targetIndex = floors.findIndex((f) => String(f.level) === targetLevelStr);
      if (targetIndex !== -1) {
        await store.navigateToFloor(campaignId, targetIndex);
      } else {
        await store.fetchState(campaignId);
      }
      break;
    }
    case 'encounter_ice': {
      const iceName = parsed.payload?.ice_name as string;
      const pursuing = parsed.payload?.pursuing !== false; // default true if omitted
      const iceId = parsed.payload?.ice_id;
      await apiClient.post(
        `/api/netrunning/pursuit/${campaignId}`,
        { ice_name: iceName, pursuing, ...(isIceId(iceId) ? { ice_id: iceId } : {}) }
      );
      await store.fetchState(campaignId);
      break;
    }
    case 'program_update': {
      const progId = parsed.payload?.program_id;
      const target = { name: parsed.payload?.program_name as string, ...(typeof progId === 'string' ? { id: progId } : {}) };
      const progStatus = parsed.payload?.status as string;
      if (progStatus === 'rezzed' || progStatus === 'deactivated') {
        await store.switchProgram(campaignId, target, progStatus === 'rezzed', isFoeId(parsed.payload?.ice_id) ? parsed.payload.ice_id : undefined);
      } else {
        await store.fetchState(campaignId);
      }
      break;
    }
    case 'ice_combat': {
      const { action, program_name, program_id, ice_id, level } = parsed.payload;
      const floor = action === 'slide' && level !== undefined ? slideFloors(netState!).find((i) => netState!.floors[i].level === String(level)) : undefined;
      // A wrong floor must not become another one
      if (action === 'slide' && level !== undefined && floor === undefined) {
        console.warn('[netrunning] ice_combat: payload.level must be a floor next to the runner');
        return;
      }
      await postFence(`ice-action/${campaignId}`, action === 'slide' ? { action, ...(floor !== undefined ? { floor } : {}), ...(isFoeId(ice_id) ? { iceId: ice_id } : {}) } : {
        action,
        ...(typeof program_name === 'string' ? { programName: program_name } : {}),
        ...(typeof program_id === 'string' ? { programId: program_id } : {}),
        ...(isFoeId(ice_id) ? { iceId: ice_id } : {}),
      }, 'ice_combat');
      await store.fetchState(campaignId);
      if (action === 'slide') refreshPlayerHp(campaignId);
      await refreshEncounter(campaignId);
      break;
    }
    case 'netrunner_enters': {
      const { name, interface: rank, hp, programs, hardware, combatant_id } = parsed.payload;
      await postFence(`netrunner/${campaignId}`, {
        name, ...(rank == null ? {} : { interface: rank }), ...(hp == null ? {} : { hp }), ...(programs == null ? {} : { programs }), ...(hardware == null ? {} : { hardware }), ...(combatant_id == null ? {} : { combatantId: combatant_id }),
      }, 'netrunner_enters');
      await store.fetchState(campaignId);
      await refreshEncounter(campaignId); // own Black ICE in wait can hit them at once
      break;
    }
    case 'netrunner_leaves': {
      const { id, name, safe } = parsed.payload;
      const gone = activeRunners(netState?.netrunners).find((r) => (isRunnerId(id) ? r.id === id : r.name.toLowerCase() === String(name).trim().toLowerCase()));
      if (!gone) console.warn('[netrunning] netrunner_leaves: no such Netrunner in this run');
      else await postFence(`netrunner/${campaignId}/${gone.id}${safe === false ? '?safe=false' : ''}`, undefined, 'netrunner_leaves', 'delete');
      await store.fetchState(campaignId);
      await refreshEncounter(campaignId);
      break;
    }
    case 'password_known': {
      const { level, architecture } = parsed.payload;
      if (!await postFence(`password-known/${campaignId}`, { level, ...(typeof architecture === 'string' ? { architecture } : {}) }, 'password_known')) break;
      if (netState?.active) await store.fetchState(campaignId);
      await store.fetchArchitectures(campaignId);
      break;
    }
    case 'defense_state': {
      const { architecture, defense, triggered, off, combatant, target, targets, dv, weapon, dodge, interpose, perceived, spikes, off_it } = parsed.payload;
      // An empty field of the GM is no field; the server checks the rest
      const given = Object.entries({ architecture, defense, triggered, off, combatant, target, targets, dv, weapon, dodge, interpose, perceived, spikes, off_it }).filter(([, v]) => v != null);
      if (!await postFence(`defense/${campaignId}`, Object.fromEntries(given), 'defense_state')) break;
      if (netState?.active) await store.fetchState(campaignId);
      await store.fetchDefenses(campaignId);
      await refreshFight(campaignId);
      break;
    }
    case 'virus_removed': {
      const { id, architecture } = parsed.payload;
      if (!await postFence(`virus/remove/${campaignId}`, { id, ...(typeof architecture === 'string' ? { architecture } : {}) }, 'virus_removed')) break;
      if (netState?.active) await store.fetchState(campaignId);
      await store.fetchArchitectures(campaignId);
      await refreshEncounter(campaignId);
      break;
    }
    case 'virus_offer': {
      const { changes, dv, net_actions } = parsed.payload;
      await postFence(`virus/offer/${campaignId}`, { changes, dv, net_actions }, 'virus_offer');
      await store.fetchState(campaignId);
      break;
    }
    case 'operate_node': {
      const { level, device, order } = parsed.payload;
      await store.operateNode(campaignId, level as string, typeof device === 'string' ? device : undefined, isDefenseOrder(order) ? order : undefined);
      await store.fetchDefenses(campaignId);
      break;
    }
    case 'interface_ability': {
      const { ability, player_roll, target_roll } = parsed.payload;
      if (isFloorAbility(ability)) await store.tryAbility(campaignId, ability);
      else if (ability === 'virus') await store.workOnVirus(campaignId);
      else await store.resolveCheck(campaignId, player_roll as number, target_roll as number);
      break;
    }
  }
}

// Everything here belongs to one campaign. The new one's run is read at once: GM fences look up ids and floors in it.
onCampaignChange((id) => {
  const clear = () => { useNetrunningStore.setState({ ...NO_CAMPAIGN }); syncGMContext(null); };
  clear();
  // Closed again while its run was being read: `isOtherCampaign` cannot tell without an open campaign
  if (id) void useNetrunningStore.getState().fetchState(id).then(() => { if (!useCampaignStore.getState().activeCampaign) clear(); });
});
