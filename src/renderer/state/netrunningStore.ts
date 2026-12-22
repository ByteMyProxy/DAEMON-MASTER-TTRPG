import { create } from 'zustand';
import { apiClient } from '@/lib/api';
import { useGMContextStore } from '@/state/gmContextStore';
import { useDiceStore } from '@/state/diceStore';
import { useCombatStore } from '@/state/combatStore';
import { useCampaignStore } from '@/state/campaignStore';
import { isOtherCampaign } from '@/state/activeCampaign';
import { requestInterfaceRoll } from '@/state/interfaceRollStore';
import { rollRawDice } from '@/lib/diceClient';
import type { ICENode, NetrunState, NetFloor, ArchitectureMeta, ArchitectureListEntry } from '@shared/types/netrun';
import { ICE_ID_RE } from '@shared/types/netrun';
import type { CyberdeckLoadout } from '@shared/types/session';
import type { PlayerRollBlock } from '@shared/types/chat';
import { isIceDataMissingError, type ArchitectureOutcome } from './netrunErrors';

interface NetrunningState {
  state: NetrunState | null;
  lastRoll: PlayerRollBlock | null;
  loading: boolean;
  error: string | null;
  /** True when the last failed request was the backend's Black ICE refusal (409). */
  iceDataMissing: boolean;
  architectureList: ArchitectureListEntry[];
  generatedFloors: NetFloor[] | null;
  pendingArchitectureName: string | null;
  loadout: CyberdeckLoadout[];

  fetchState: (campaignId: string) => Promise<void>;
  fetchArchitectures: (campaignId: string) => Promise<void>;
  generateArchitecture: (campaignId: string, name: string, difficulty: number, context?: string, floor_count?: number) => Promise<ArchitectureOutcome>;
  deleteArchitecture: (campaignId: string, name: string) => Promise<void>;
  jackIn: (campaignId: string, architectureId: string, interfaceRank: number, deckName?: string) => Promise<void>;
  jackOut: (campaignId: string, safe: boolean) => Promise<void>;
  moveFloor: (campaignId: string, direction: 'up' | 'down') => Promise<void>;
  navigateToFloor: (campaignId: string, targetIndex: number) => Promise<void>;
  endTurn: (campaignId: string) => Promise<void>;
  /** False when the server refused the check or the dive could not be re-read. */
  resolveAbility: (campaignId: string, ability: string, playerRoll: number, targetRoll: number) => Promise<boolean>;
  resolveICECombat: (campaignId: string, action: 'attack' | 'defend' | 'slide', rollBlock: PlayerRollBlock, programName?: string) => Promise<void>;
  resolveInitiative: (campaignId: string, rollBlock: PlayerRollBlock) => Promise<void>;
  rezzProgram: (campaignId: string, programName: string) => Promise<void>;
  extinguishFire: (campaignId: string) => Promise<void>;
  setLastRoll: (block: PlayerRollBlock | null) => void;
  clearError: () => void;
  setPendingArchitectureName: (name: string | null) => void;
  fetchLoadout: (campaignId: string) => Promise<void>;
  updateLoadout: (campaignId: string, deck: string, programs: string[]) => Promise<void>;
  importArchitecture: (campaignId: string, name: string, floors: unknown[], archMeta?: ArchitectureMeta) => Promise<ArchitectureOutcome>;
}

/** Outcome of a generate/import whose campaign the player has left: nothing to select or show. */
const LEFT_CAMPAIGN: ArchitectureOutcome = { ok: false, iceDataMissing: false };

/** Campaign of the last opened deck tab. A sheet can be open for a campaign that is not the active one. */
let loadoutCampaignId: string | null = null;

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
  settle(campaignId, { state, ...extra });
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
  loadout: [],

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

  jackIn: async (campaignId, architectureId, interfaceRank, deckName) => {
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      const data = await apiClient.post<{ netrun_state: NetrunState }>(
        `/api/netrunning/jack-in/${campaignId}`,
        { architectureId, interfaceRank, ...(deckName ? { deckName } : {}) }
      );
      applyDive(campaignId, data.netrun_state, { generatedFloors: null });
      refreshPlayerHp(campaignId);
    } catch (err) {
      settle(campaignId, { error: String(err), iceDataMissing: isIceDataMissingError(err) });
    }
  },

  moveFloor: async (campaignId, direction) => {
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      const data = await apiClient.post<{ state: NetrunState }>(
        `/api/netrunning/move/${campaignId}`,
        { direction }
      );
      applyDive(campaignId, data.state);
    } catch (err) {
      settle(campaignId, { error: String(err) });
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

  resolveICECombat: async (campaignId, action, rollBlock, programName) => {
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      const { result } = await apiClient.post<{ result: { success: boolean; damage?: number; ice_status?: string; log: string; iceRoll: number; playerTotal: number } }>(
        `/api/netrunning/ice-action/${campaignId}`,
        { action, playerRoll: rollBlock.total, ...(programName ? { programName } : {}) }
      );
      // Build complete opposed-roll block for RollFeedback
      const lastRoll: PlayerRollBlock = {
        ...rollBlock,
        dv: result.iceRoll,
        hit: result.success,
      };
      // Refresh state after combat resolves
      const data = await apiClient.get<{ state: NetrunState | null }>(
        `/api/netrunning/status/${campaignId}`
      );
      applyDive(campaignId, data.state, { lastRoll });
      refreshPlayerHp(campaignId);
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  resolveInitiative: async (campaignId, rollBlock) => {
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      const { result } = await apiClient.post<{ result: { iceRoll: number; success: boolean; log: string } }>(
        `/api/netrunning/initiative/${campaignId}`,
        { playerRoll: rollBlock.total }
      );
      const lastRoll: PlayerRollBlock = {
        ...rollBlock,
        dv: result.iceRoll,
        hit: result.success,
      };
      const data = await apiClient.get<{ state: NetrunState | null }>(
        `/api/netrunning/status/${campaignId}`
      );
      applyDive(campaignId, data.state, { lastRoll });
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  rezzProgram: async (campaignId, programName) => {
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      const data = await apiClient.post<{ netrun_state: NetrunState }>(
        `/api/netrunning/rezz-program/${campaignId}`,
        { programName }
      );
      applyDive(campaignId, data.netrun_state);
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
    } catch (err) {
      settle(campaignId, { error: String(err) });
    }
  },

  setLastRoll: (block) => set({ lastRoll: block }),
  clearError: () => set({ error: null, iceDataMissing: false }),
  setPendingArchitectureName: (name) => set({ pendingArchitectureName: name }),

  fetchLoadout: async (campaignId) => {
    if (loadoutCampaignId !== campaignId) {
      loadoutCampaignId = campaignId;
      set({ loadout: [] }); // another campaign's entry must never be the base of a toggle
    }
    try {
      const data = await apiClient.get<{ loadout: CyberdeckLoadout[] }>(`/api/netrunning/loadout/${campaignId}`);
      if (loadoutCampaignId === campaignId) set({ loadout: data.loadout });
    } catch {
      // non-critical
    }
  },

  updateLoadout: async (campaignId, deck, programs) => {
    try {
      const data = await apiClient.put<{ loadout: CyberdeckLoadout[] }>(
        `/api/netrunning/loadout/${campaignId}`,
        { deck, programs }
      );
      if (loadoutCampaignId === campaignId) set({ loadout: data.loadout });
    } catch (err) {
      if (loadoutCampaignId === campaignId) set({ error: String(err) });
    }
  },

  importArchitecture: async (campaignId, name, floors, archMeta) => {
    set({ loading: true, error: null, iceDataMissing: false });
    try {
      await apiClient.post(
        `/api/netrunning/import/${campaignId}`,
        { name, floors, ...(archMeta ? { arch_meta: archMeta } : {}) }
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

/** Post one ICE fence (#652). A refusal is logged as fixed text and answers false, so the GM's other fences still run. */
async function postIceFence(action: 'ice_combat' | 'ice_initiative', url: string, body: unknown): Promise<boolean> {
  try {
    await apiClient.post(url, body);
    return true;
  } catch {
    console.warn(`[netrunning] ${action} refused`);
    return false;
  }
}

/**
 * ICE acts first: put the player's Defend check in the chat box, rolled on the server (#652). Set only while the
 * campaign, the dive and that ICE are still active and no newer roll waits there. It does not take the panels' lock.
 */
async function injectDefendRoll(campaignId: string, ice: ICENode, rank: number): Promise<void> {
  const before = useDiceStore.getState().pendingRoll;
  let block: PlayerRollBlock;
  try {
    block = await requestInterfaceRoll(campaignId, { label: `Defend vs ${ice.name}`, rank });
  } catch {
    console.warn('[netrunning] automatic Defend roll failed');
    return;
  }
  const dive = useNetrunningStore.getState().state;
  const same = (i: ICENode) => i.status === 'active' && (ice.id !== undefined ? i.id === ice.id : i.name === ice.name);
  if (useCampaignStore.getState().activeCampaign?.id !== campaignId
    || !dive?.active || !dive.floors[dive.current_floor]?.ice.some(same)
    || useDiceStore.getState().pendingRoll !== before) return;
  useDiceStore.getState().setPendingRoll(block);
}

/**
 * Dispatches a NETRUN_ACTION fence action to the store.
 * Called from ChatPanel when the GM emits a NETRUN_ACTION fence, with the GM message's own campaign id.
 * Validates action enum and per-action payload shape before dispatching.
 */
export async function dispatchNetrunAction(
  campaignId: string,
  parsed: { action: string; payload: Record<string, unknown> },
): Promise<void> {
  const VALID_ACTIONS = ['move_floor', 'encounter_ice', 'end_turn', 'jack_out', 'program_update', 'ice_combat', 'ice_initiative', 'interface_ability'] as const;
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
      if (!['attack', 'defend', 'slide', 'damage'].includes(action)) {
        console.warn('[netrunning] ice_combat: payload.action must be attack|defend|slide|damage');
        return;
      }
      if (typeof parsed.payload?.player_roll !== 'number') {
        console.warn('[netrunning] ice_combat: payload.player_roll must be a number');
        return;
      }
      break;
    }
    case 'ice_initiative':
      if (typeof parsed.payload?.player_roll !== 'number') {
        console.warn('[netrunning] ice_initiative: payload.player_roll must be a number');
        return;
      }
      break;
    case 'interface_ability': {
      const VALID_ABILITIES = ['backdoor', 'cloak', 'control', 'eye-dee', 'pathfinder', 'virus', 'zap', 'interface_check'];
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
  }

  // Dispatch to backend — returns Promise so ChatPanel can await sequential batches
  const store = useNetrunningStore.getState();
  const netState = store.state;
  if (!netState?.active) return;

  // Every request goes to the GM message's own campaign; once another campaign is active the fence does nothing.
  if (!campaignId || useCampaignStore.getState().activeCampaign?.id !== campaignId) return;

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
      const currentFloor = store.state?.current_floor ?? 0;
      const targetIndex = floors.findIndex((f) => String(f.level) === targetLevelStr);
      if (targetIndex !== -1) {
        const direction = targetIndex > currentFloor ? 'up' : 'down';
        await store.moveFloor(campaignId, direction);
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
      const progName = parsed.payload?.program_name as string;
      const progStatus = parsed.payload?.status as string;
      if (progStatus === 'rezzed') {
        await store.rezzProgram(campaignId, progName);
      } else {
        await store.fetchState(campaignId);
      }
      break;
    }
    case 'ice_combat': {
      const action = parsed.payload?.action as 'attack' | 'defend' | 'slide' | 'damage';
      const playerRoll = parsed.payload?.player_roll as number;
      const programName = typeof parsed.payload?.program_name === 'string'
        ? parsed.payload.program_name as string
        : undefined;
      const resolved = await postIceFence(
        'ice_combat', `/api/netrunning/ice-action/${campaignId}`, { action, playerRoll, ...(programName ? { programName } : {}) },
      );
      await store.fetchState(campaignId);
      if (!resolved || isOtherCampaign(campaignId)) break;
      // After an attack resolves, check if it was a HIT and auto-inject the damage chip
      // so the player doesn't need a second GM turn to get the damage roll prompt.
      if (action === 'attack') {
        const updatedState = useNetrunningStore.getState().state;
        const lastLog = updatedState?.encounter_log?.slice(-1)[0] ?? '';
        const hitMatch = lastLog.match(/ATTACK:.*SUCCESS.*HIT.*Roll (\d+d6)/i);
        if (hitMatch) {
          const diceExpr = hitMatch[1]; // e.g. "3d6"
          const currentFloorIndex = updatedState?.current_floor ?? 0;
          const activeIce = updatedState?.floors[currentFloorIndex]?.ice.find(
            (ice: { status: string; name: string }) => ice.status === 'active'
          );
          const iceName = activeIce?.name ?? 'ICE';
          const label = programName ? `${programName} Damage vs ${iceName}` : `Damage vs ${iceName}`;
          const diceCount = parseInt(diceExpr.split('d')[0], 10);
          const rollBlock = rollRawDice(label, diceCount, 6);
          useDiceStore.getState().setPendingRoll(rollBlock);
        }
      }
      break;
    }
    case 'ice_initiative': {
      const playerRoll = parsed.payload?.player_roll as number;
      const resolved = await postIceFence('ice_initiative', `/api/netrunning/initiative/${campaignId}`, { playerRoll });
      await store.fetchState(campaignId);
      if (!resolved || isOtherCampaign(campaignId)) break;
      // After initiative resolves, check if ICE acts first and auto-inject a defend roll chip
      const updatedState = useNetrunningStore.getState().state;
      const lastLog = updatedState?.encounter_log?.slice(-1)[0] ?? '';
      if (lastLog.includes('ICE ACTS FIRST')) {
        const currentFloorIndex = updatedState?.current_floor ?? 0;
        const activeIce = updatedState?.floors[currentFloorIndex]?.ice.find(
          (ice) => ice.status === 'active'
        );
        if (activeIce) await injectDefendRoll(campaignId, activeIce, updatedState?.interface_rank ?? 1);
      }
      break;
    }
    case 'interface_ability': {
      const ability = parsed.payload?.ability as string;
      const playerRoll = parsed.payload?.player_roll as number;
      const targetRoll = parsed.payload?.target_roll as number;
      const resolved = await store.resolveAbility(campaignId, ability, playerRoll, targetRoll);
      // Zap: on success inject a 1d6 REZ damage chip so the player can roll damage immediately
      if (resolved && !isOtherCampaign(campaignId) && ability === 'zap') {
        const updatedState = useNetrunningStore.getState().state;
        const lastLog = updatedState?.encounter_log?.slice(-1)[0] ?? '';
        if (lastLog.includes('ZAP') && lastLog.includes('SUCCESS')) {
          useDiceStore.getState().setPendingRoll(rollRawDice('Zap Damage — 1d6 REZ', 1, 6));
        }
      }
      break;
    }
  }
}
