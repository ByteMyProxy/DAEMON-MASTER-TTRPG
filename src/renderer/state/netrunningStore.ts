import { create } from 'zustand';
import { ApiError, apiClient } from '@/lib/api';
import { useGMContextStore } from '@/state/gmContextStore';
import { useCombatStore } from '@/state/combatStore';
import { useCampaignStore } from '@/state/campaignStore';
import { isOtherCampaign } from '@/state/activeCampaign';
import { playerRollFromServer, type ServerRollResponse } from '@/lib/diceTrayRoll';
import type { ActiveProgram, ICENode, NetrunState, NetFloor, NetRating, ArchitectureMeta, ArchitectureListEntry } from '@shared/types/netrun';
import { ICE_ID_RE } from '@shared/types/netrun';
import { slideFloors, type ProgramTarget } from '@shared/netrunning/rules';
import { useDiceStore } from '@/state/diceStore';
import type { PlayerRollBlock } from '@shared/types/chat';
import { isIceDataMissingError, type ArchitectureOutcome } from './netrunErrors';

/** The last Scanner check and what the GM has placed; which of it was found is the GM's call. */
export interface ScanReport { total: number; architectures: { name: string; display?: string }[] }

/** The GM gets the netrunning rules with this card even without a run: the chat looks for "scan" in the text. */
export const SCANNER_LABEL = 'Scanner — Interface (Meat Action)';

/** Its result reads OPEN or IT HOLDS (`RollFeedback`). */
export const BACKDOOR_LABEL = 'Backdoor vs Password';

interface NetrunningState {
  lastScan: ScanReport | null;
  /** Shown beside the Scanner button only. */
  scanError: string | null;
  state: NetrunState | null;
  lastRoll: PlayerRollBlock | null;
  loading: boolean;
  error: string | null;
  /** True when the last failed request was the backend's Black ICE refusal (409). */
  iceDataMissing: boolean;
  architectureList: ArchitectureListEntry[];
  generatedFloors: NetFloor[] | null;
  pendingArchitectureName: string | null;

  fetchState: (campaignId: string) => Promise<void>;
  fetchArchitectures: (campaignId: string) => Promise<void>;
  generateArchitecture: (campaignId: string, name: string, difficulty: NetRating, context?: string, floor_count?: number) => Promise<ArchitectureOutcome>;
  deleteArchitecture: (campaignId: string, name: string) => Promise<void>;
  jackIn: (campaignId: string, architectureId: string, deck?: string) => Promise<void>;
  jackOut: (campaignId: string, safe: boolean) => Promise<void>;
  navigateToFloor: (campaignId: string, targetIndex: number) => Promise<void>;
  endTurn: (campaignId: string) => Promise<void>;
  /** False when the server refused the check or the dive could not be re-read. */
  resolveAbility: (campaignId: string, ability: string, playerRoll: number, targetRoll: number) => Promise<boolean>;
  /** One attack on Black ICE, rolled by the server (#565). */
  fightIce: (campaignId: string, using: ActiveProgram | 'zap', ice: ICENode) => Promise<void>;
  /** #572: a Slide past one Black ICE to a floor of `slideFloors`; the server rolls both sides and moves the runner. */
  slideIce: (campaignId: string, ice: ICENode, floor: number) => Promise<void>;
  /** #573: one try at the closed Password on this floor, rolled by the server. */
  backdoor: (campaignId: string) => Promise<void>;
  scan: (campaignId: string) => Promise<void>;
  takeMeatAction: (campaignId: string) => Promise<void>;
  switchProgram: (campaignId: string, target: ProgramTarget, on: boolean) => Promise<void>;
  extinguishFire: (campaignId: string) => Promise<void>;
  /** #571: what the Backup Drive holds goes back on the deck, a Meat Action. */
  restorePrograms: (campaignId: string) => Promise<void>;
  setLastRoll: (block: PlayerRollBlock | null) => void;
  clearError: () => void;
  setPendingArchitectureName: (name: string | null) => void;
  importArchitecture: (campaignId: string, name: string, floors: unknown[], archMeta?: ArchitectureMeta, difficulty?: NetRating) => Promise<ArchitectureOutcome>;
}

/** Outcome of a generate/import whose campaign the player has left: nothing to select or show. */
const LEFT_CAMPAIGN: ArchitectureOutcome = { ok: false, iceDataMissing: false };


/** A GM fence `ice_id` (#369) is used only when it is a valid ICE id. */
function isIceId(value: unknown): value is string {
  return typeof value === 'string' && ICE_ID_RE.test(value);
}

function syncGMContext(state: NetrunState | null): void {
  if (state?.active) {
    // Register a minimal sentinel — full netrun state is already injected server-side
    // via netrunCompact in worldStateJson. Passing the full state here blows the 4096-byte
    // gm_context cap, dropping the entire slice and preventing getNetrunningPersona() from
    // being called (so DIVE_LOG / NETRUN_ACTION fence docs never reach the GM).
    useGMContextStore.getState().registerContext('netrunning', { active: true });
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

/** Ends a request: an answer or failure for a campaign the player has left only clears `loading` (#652). */
function settle(campaignId: string, patch: Partial<NetrunningState>): void {
  useNetrunningStore.setState(isOtherCampaign(campaignId) ? { loading: false } : { ...patch, loading: false });
}

/** Shows a dive the server returned, unless the player has left its campaign. */
function applyDive(campaignId: string, state: NetrunState | null, extra: Partial<NetrunningState> = {}): void {
  settle(campaignId, { state, scanError: null, ...extra }); // a refused Scanner check was about the dive before
  if (!isOtherCampaign(campaignId)) syncGMContext(state);
}

export const useNetrunningStore = create<NetrunningState>((set) => ({
  state: null,
  lastRoll: null,
  loading: false,
  error: null,
  iceDataMissing: false,
  architectureList: [],
  generatedFloors: null,
  pendingArchitectureName: null,
  lastScan: null,
  scanError: null,

  fetchArchitectures: async (campaignId) => {
    try {
      const data = await apiClient.get<{ architectures: ArchitectureListEntry[] }>(`/api/netrunning/${campaignId}/architectures-meta`);
      if (isOtherCampaign(campaignId)) return;
      set({ architectureList: data.architectures });
      // Pre-load narrator so GM knows GENERATE_ARCHITECTURE spec before any dive starts
      if (data.architectures.length > 0) {
        useGMContextStore.getState().registerContext('netrunning', { active: false });
      }
    } catch {
      // non-critical — silently ignore
    }
  },

  generateArchitecture: async (campaignId, name, difficulty, context, floor_count) => {
    console.log('[NET:GENERATE] store: starting generation', { campaignId, name, difficulty, floor_count });
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      const data = await apiClient.post<{ floors: NetFloor[] }>(
        `/api/netrunning/generate/${campaignId}`,
        {
          difficulty,
          name,
          ...(context ? { context } : {}),
          ...(floor_count !== undefined ? { floor_count } : {}),
        }
      );
      const listData = await apiClient.get<{ architectures: ArchitectureListEntry[] }>(`/api/netrunning/${campaignId}/architectures-meta`);
      console.log('[NET:GENERATE] store: success — floors:', data.floors.length, '| architectures:', listData.architectures.length);
      settle(campaignId, { generatedFloors: data.floors, architectureList: listData.architectures });
      if (isOtherCampaign(campaignId)) return LEFT_CAMPAIGN;
      // Ensure narrator is loaded so GM knows GENERATE_ARCHITECTURE spec in follow-up turns
      useGMContextStore.getState().registerContext('netrunning', { active: false });
      return { ok: true };
    } catch (err) {
      console.error('[NET:GENERATE] store: generation error:', err);
      const iceDataMissing = isIceDataMissingError(err);
      settle(campaignId, { error: String(err), iceDataMissing });
      if (isOtherCampaign(campaignId)) return LEFT_CAMPAIGN;
      return { ok: false, iceDataMissing };
    }
  },

  deleteArchitecture: async (campaignId, name) => {
    try {
      await apiClient.delete(`/api/netrunning/architectures/${campaignId}/${encodeURIComponent(name)}`);
      if (isOtherCampaign(campaignId)) return;
      set((s) => ({ architectureList: s.architectureList.filter((a) => a.name !== name) }));
    } catch (err) {
      if (!isOtherCampaign(campaignId)) set({ error: String(err) });
    }
  },

  fetchState: async (campaignId) => {
    set({ loading: true, error: null, iceDataMissing: false });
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
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      const data = await apiClient.post<{ netrun_state: NetrunState }>(
        `/api/netrunning/jack-in/${campaignId}`,
        { architectureId, ...(deck ? { deck } : {}) }
      );
      applyDive(campaignId, data.netrun_state, { generatedFloors: null });
      refreshPlayerHp(campaignId);
    } catch (err) {
      settle(campaignId, { error: String(err), iceDataMissing: isIceDataMissingError(err) });
    }
  },

  navigateToFloor: async (campaignId, targetIndex) => {
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      const data = await apiClient.post<{ state: NetrunState }>(
        `/api/netrunning/navigate/${campaignId}`,
        { targetIndex }
      );
      applyDive(campaignId, data.state);
      refreshPlayerHp(campaignId); // an ambush can hurt
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  jackOut: async (campaignId, safe) => {
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      const data = await apiClient.post<{ netrun_state: NetrunState }>(
        `/api/netrunning/jack-out/${campaignId}`,
        { safe }
      );
      applyDive(campaignId, data.netrun_state);
      refreshPlayerHp(campaignId);
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  endTurn: async (campaignId) => {
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      const data = await apiClient.post<{ netrun_state: NetrunState }>(
        `/api/netrunning/turn/end/${campaignId}`,
        {}
      );
      applyDive(campaignId, data.netrun_state);
      refreshPlayerHp(campaignId);
      // #562: in combat the Turn passed to the next combatant
      if (useCombatStore.getState().encounter && !isOtherCampaign(campaignId)) await useCombatStore.getState().fetchEncounter(campaignId);
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  resolveAbility: async (campaignId, ability, playerRoll, targetRoll) => {
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      await apiClient.post<{ success: boolean; log: string }>(
        `/api/netrunning/abilities/${ability}/${campaignId}`,
        { playerRoll, targetRoll }
      );
      // Refresh state after ability resolves
      const data = await apiClient.get<{ state: NetrunState | null }>(
        `/api/netrunning/status/${campaignId}`
      );
      applyDive(campaignId, data.state);
      return true;
    } catch (err) {
      settle(campaignId, { error: String(err) });
      return false;
    }
  },

  fightIce: async (campaignId, using, ice) => {
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      const { result, netrun_state } = await apiClient.post<{ result: { success: boolean; iceRoll: number; roll: ServerRollResponse }; netrun_state: NetrunState }>(
        `/api/netrunning/ice-action/${campaignId}`,
        { iceId: ice.id, ...(using === 'zap' ? { action: 'zap' } : { action: 'attack', programId: using.id, programName: using.name }) },
      );
      const label = `${using === 'zap' ? 'Zap' : using.name} vs ${ice.name} DEF`;
      const { block } = playerRollFromServer(result.roll, label, netrun_state.interface_rank);
      applyDive(campaignId, netrun_state, { lastRoll: { ...block, dv: result.iceRoll, hit: result.success } });
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  slideIce: async (campaignId, ice, floor) => {
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      const { result, netrun_state } = await apiClient.post<{ result: { success: boolean; iceRoll: number; roll: ServerRollResponse }; netrun_state: NetrunState }>(
        `/api/netrunning/ice-action/${campaignId}`, { action: 'slide', iceId: ice.id, floor },
      );
      const { block } = playerRollFromServer(result.roll, `Slide vs ${ice.name} PER`, netrun_state.interface_rank);
      applyDive(campaignId, netrun_state, { lastRoll: { ...block, dv: result.iceRoll, hit: result.success } });
      refreshPlayerHp(campaignId); // an ambush can wait on the next floor
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  backdoor: async (campaignId) => {
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      const { result, netrun_state } = await apiClient.post<{ result: { success: boolean; roll: ServerRollResponse }; netrun_state: NetrunState }>(
        `/api/netrunning/abilities/backdoor/${campaignId}`, {},
      );
      const { block } = playerRollFromServer(result.roll, BACKDOOR_LABEL, netrun_state.interface_rank);
      applyDive(campaignId, netrun_state, { lastRoll: { ...block, hit: result.success } }); // the DV stays the GM's
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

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
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      const data = await apiClient.post<{ state: NetrunState }>(`/api/netrunning/meat-action/${campaignId}`, {});
      applyDive(campaignId, data.state);
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  switchProgram: async (campaignId, target, on) => {
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      const data = await apiClient.post<{ netrun_state: NetrunState }>(
        `/api/netrunning/${on ? 'rezz' : 'deactivate'}-program/${campaignId}`,
        { programId: target.id, programName: target.name }
      );
      applyDive(campaignId, data.netrun_state);
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  restorePrograms: async (campaignId) => {
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      const data = await apiClient.post<{ state: NetrunState | null }>(`/api/netrunning/restore-programs/${campaignId}`, {});
      applyDive(campaignId, data.state);
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  extinguishFire: async (campaignId) => {
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      const data = await apiClient.post<{ state: NetrunState }>(
        `/api/netrunning/extinguish-fire/${campaignId}`,
        {}
      );
      applyDive(campaignId, data.state);
      refreshPlayerHp(campaignId); // no longer on fire
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  setLastRoll: (block) => set({ lastRoll: block }),
  clearError: () => set({ error: null, iceDataMissing: false }),
  setPendingArchitectureName: (name) => set({ pendingArchitectureName: name }),

  importArchitecture: async (campaignId, name, floors, archMeta, difficulty) => {
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      await apiClient.post(
        `/api/netrunning/import/${campaignId}`,
        { name, floors, ...(archMeta ? { arch_meta: archMeta } : {}), ...(difficulty ? { difficulty } : {}) }
      );
      const listData = await apiClient.get<{ architectures: ArchitectureListEntry[] }>(`/api/netrunning/${campaignId}/architectures-meta`);
      settle(campaignId, { architectureList: listData.architectures });
      if (isOtherCampaign(campaignId)) return LEFT_CAMPAIGN;
      useGMContextStore.getState().registerContext('netrunning', { active: false });
      return { ok: true };
    } catch (err) {
      const iceDataMissing = isIceDataMissingError(err);
      settle(campaignId, { error: String(err), iceDataMissing });
      if (isOtherCampaign(campaignId)) return LEFT_CAMPAIGN;
      return { ok: false, iceDataMissing };
    }
  },
}));

/** Post one ICE fence (#652). A refusal is logged as fixed text, so the GM's other fences still run. */
async function postIceFence(campaignId: string, body: unknown): Promise<void> {
  try {
    await apiClient.post(`/api/netrunning/ice-action/${campaignId}`, body);
  } catch {
    console.warn('[netrunning] ice_combat refused');
  }
}

// #562: the combat tracker can end the runner's Turn, start a Round (Black ICE acts) or take the Meat Action
useCombatStore.subscribe((now, before) => {
  const campaignId = useCampaignStore.getState().activeCampaign?.id;
  // A burning cyberdeck goes on hurting after the run (#569)
  if (!campaignId || !(useNetrunningStore.getState().state?.active || now.status?.on_fire)) return;
  const turnMoved = now.encounter?.turn_version !== before.encounter?.turn_version;
  if (!turnMoved && now.lastResult === before.lastResult) return;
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
  const VALID_ACTIONS = ['move_floor', 'encounter_ice', 'end_turn', 'jack_out', 'program_update', 'ice_combat', 'interface_ability', 'password_known'] as const;
  type ValidAction = typeof VALID_ACTIONS[number];

  if (!VALID_ACTIONS.includes(parsed.action as ValidAction)) {
    console.warn(`[netrunning] Unknown netrun action: ${parsed.action}`);
    return;
  }

  // Per-action payload shape validation
  switch (parsed.action as ValidAction) {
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
      if (parsed.payload?.ice_id !== undefined && !isIceId(parsed.payload.ice_id)) {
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
      break;
    case 'ice_combat': {
      const action = parsed.payload?.action as string;
      if (!['attack', 'zap', 'slide'].includes(action)) {
        console.warn('[netrunning] ice_combat: payload.action must be attack|zap|slide');
        return;
      }
      // A wrong id must not hit another node
      if (parsed.payload?.ice_id !== undefined && !isIceId(parsed.payload.ice_id)) {
        console.warn('[netrunning] ice_combat: payload.ice_id must be a valid ICE id');
        return;
      }
      break;
    }
    case 'interface_ability': {
      if (parsed.payload?.ability === 'scanner' || parsed.payload?.ability === 'backdoor') break; // the server rolls them (#572, #573)
      const VALID_ABILITIES = ['cloak', 'control', 'eye-dee', 'pathfinder', 'virus', 'interface_check'];
      if (!VALID_ABILITIES.includes(parsed.payload?.ability as string)) {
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
    case 'password_known':
      if (typeof parsed.payload?.level !== 'string') {
        console.warn('[netrunning] password_known: payload.level must be a string');
        return;
      }
      break;
  }

  // Dispatch to backend — returns Promise so ChatPanel can await sequential batches
  const store = useNetrunningStore.getState();
  const netState = store.state;
  const scanning = parsed.action === 'interface_ability' && parsed.payload.ability === 'scanner';
  // A Scanner check and a Password learned in play need no run
  if (!netState?.active && !scanning && parsed.action !== 'password_known') return;

  // Every request goes to the GM message's own campaign; once another campaign is active the fence does nothing.
  if (!campaignId || useCampaignStore.getState().activeCampaign?.id !== campaignId) return;

  if (scanning) {
    await store.scan(campaignId);
    return;
  }

  switch (parsed.action as ValidAction) {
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
        await store.switchProgram(campaignId, target, progStatus === 'rezzed');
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
      await postIceFence(campaignId, action === 'slide' ? { action, ...(floor !== undefined ? { floor } : {}), ...(isIceId(ice_id) ? { iceId: ice_id } : {}) } : {
        action,
        ...(typeof program_name === 'string' ? { programName: program_name } : {}),
        ...(typeof program_id === 'string' ? { programId: program_id } : {}),
        ...(isIceId(ice_id) ? { iceId: ice_id } : {}),
      });
      await store.fetchState(campaignId);
      if (action === 'slide') refreshPlayerHp(campaignId);
      break;
    }
    case 'password_known': {
      const { level, architecture } = parsed.payload;
      try {
        await apiClient.post(`/api/netrunning/password-known/${campaignId}`, { level, ...(typeof architecture === 'string' ? { architecture } : {}) });
      } catch {
        console.warn('[netrunning] password_known refused');
        break;
      }
      if (netState?.active) await store.fetchState(campaignId);
      await store.fetchArchitectures(campaignId);
      break;
    }
    case 'interface_ability': {
      const ability = parsed.payload?.ability as string;
      if (ability === 'backdoor') {
        await store.backdoor(campaignId);
        break;
      }
      const playerRoll = parsed.payload?.player_roll as number;
      const targetRoll = parsed.payload?.target_roll as number;
      await store.resolveAbility(campaignId, ability, playerRoll, targetRoll);
      break;
    }
  }
}

// A Scanner check belongs to the campaign it was made in
useCampaignStore.subscribe((s, prev) => {
  if (s.activeCampaign?.id !== prev.activeCampaign?.id) useNetrunningStore.setState({ lastScan: null, scanError: null });
});
