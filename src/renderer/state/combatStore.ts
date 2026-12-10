import { create } from 'zustand';
import { ApiError, apiClient } from '@/lib/api';
import type {
  CombatStatus, CombatResult, CombatantView, EncounterView, HealResult, RepairResult, DeathSaveResult,
  TreatInjuryResult, RestResult, StabilizeResult, ShieldRepairResult,
} from '@shared/types/combat';
import { rollD10 } from '@shared/dice/index';
import type { RngFn } from '@shared/dice/index';
import { orderInitiative } from '@shared/combat/rules';

/** Id of the synthesized player entry in `initiativeOrder` / `tieBreaks`. */
export const PLAYER_ID = 'player';

export type CombatActionResult =
  | CombatResult | HealResult | RepairResult | DeathSaveResult | TreatInjuryResult | RestResult | StabilizeResult
  | ShieldRepairResult;

/** An NPC row of the server encounter (#272) plus its client-side initiative (#469 owns the turn queue). */
export interface NpcCombatant {
  id: string;
  name: string;
  hp: { current: number; max: number };
  armor: { head_sp: number; body_sp: number };
  /** Null until typed in this session (the NPC is then listed after the ordered ones). */
  initiative: number | null;
  isPlayer: false;
  defeated: boolean;
}

/** Body of `POST /api/game/encounter/:campaignId/combatants` (the server validates every field). */
export interface NewNpcInput {
  name: string;
  hp_max: number;
  stats?: Record<string, number>;
  skills?: Record<string, number>;
  armor?: { head: { current: number; max: number }; body: { current: number; max: number } };
}

/** Fields the Combat window PATCHes on an NPC row. */
export interface CombatantPatch {
  hp_current?: number;
  defeated?: boolean;
}

/** NPC rows of an encounter view mapped onto the tracker shape (the player row stays outside). */
export function npcCombatantsFromView(
  view: EncounterView | null, initiative: ReadonlyMap<string, number>,
): NpcCombatant[] {
  if (!view) return [];
  return view.combatants
    .filter((c) => c.kind === 'npc')
    .map((c) => ({
      id: c.id,
      name: c.name,
      hp: c.hp ?? { current: 0, max: 0 },
      armor: { head_sp: c.armor.head.current, body_sp: c.armor.body.current },
      initiative: initiative.get(c.id) ?? null,
      isPlayer: false as const,
      defeated: c.defeated,
    }));
}

const encounterPath = (campaignId: string) => `/api/game/encounter/${encodeURIComponent(campaignId)}`;
const combatantPath = (campaignId: string, id: string) =>
  `${encounterPath(campaignId)}/combatants/${encodeURIComponent(id)}`;
const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

interface CombatState {
  status: CombatStatus | null;
  lastResult: CombatActionResult | null;
  combatLog: string[]; // capped at 5
  /** The campaign's active server encounter (#272), or null. */
  encounter: EncounterView | null;
  /** Client-typed NPC initiative keyed by server combatant id. */
  npcInitiative: Map<string, number>;
  combatants: NpcCombatant[]; // NPC rows of `encounter` only (player entry synthesized from status)
  /** REF + 1d10, or null until rolled (the player is then excluded from ordering and shown last). */
  playerInitiative: number | null;
  /** Ids (NPC ids and PLAYER_ID once rolled), highest initiative first, ties re-rolled. */
  initiativeOrder: string[];
  /** Settled tie-break d10 rolls per id, kept so unrelated changes never reshuffle a tie. */
  tieBreaks: Map<string, number[]>;
  round: number;
  activeTurnIndex: number; // index into sorted initiative list
  loading: boolean;
  error: string | null;

  fetchStatus: (campaignId: string) => Promise<void>;
  setLastResult: (result: CombatActionResult, logEntry: string) => void;
  addLogEntry: (entry: string) => void;
  rollPlayerInitiative: (ref: number, rng?: RngFn) => number;
  /** Replace the encounter view; recomputes the order and drops the initiative of vanished ids. */
  applyEncounter: (view: EncounterView | null, rng?: RngFn) => void;
  fetchEncounter: (campaignId: string, rng?: RngFn) => Promise<void>;
  /** Start (or reuse) the campaign's active encounter; null on failure (`error` set). */
  startEncounter: (campaignId: string) => Promise<EncounterView | null>;
  endEncounter: (campaignId: string) => Promise<void>;
  /** Add an NPC row on the server (starting an encounter first when none), then store its initiative. */
  addNpc: (campaignId: string, input: NewNpcInput, initiative: number, rng?: RngFn) => Promise<boolean>;
  patchCombatant: (campaignId: string, id: string, patch: CombatantPatch) => Promise<void>;
  removeNpc: (campaignId: string, id: string) => Promise<void>;
  /** PATCH `hp_current` clamped to 0..max; never sets `defeated` (the GM toggles it). */
  damageNpc: (campaignId: string, id: string, amount: number) => Promise<void>;
  healNpc: (campaignId: string, id: string, amount: number) => Promise<void>;
  nextTurn: () => void;
  /** End the active encounter (if any), start a new one and clear the initiative. */
  startCombat: (campaignId: string) => Promise<void>;
  /** End the active encounter and clear the tracker. */
  endCombat: (campaignId: string) => Promise<void>;
  clearError: () => void;
  applyPlayerStatusDelta: (field: string, delta: number) => void;
}

function computeOrder(
  combatants: readonly NpcCombatant[],
  playerInitiative: number | null,
  tieBreaks: ReadonlyMap<string, number[]>,
  rng?: RngFn,
): { initiativeOrder: string[]; tieBreaks: Map<string, number[]> } {
  const next = new Map(tieBreaks);
  // NPCs without a typed initiative stay out of the order (listed after it, like an unrolled player)
  const entries: Array<{ id: string; initiative: number }> = [];
  for (const c of combatants) if (c.initiative !== null) entries.push({ id: c.id, initiative: c.initiative });
  if (playerInitiative !== null) entries.push({ id: PLAYER_ID, initiative: playerInitiative });
  return { initiativeOrder: orderInitiative(entries, rng, next), tieBreaks: next };
}

/** Render order: `initiativeOrder` (unknown ids dropped), NPCs missing from it, then the player if not yet rolled. */
export function orderedCombatantIds(
  s: Pick<CombatState, 'combatants' | 'playerInitiative' | 'initiativeOrder'>,
): string[] {
  const npcIds = new Set(s.combatants.map((c) => c.id));
  const ordered = s.initiativeOrder.filter((id) => npcIds.has(id) || (id === PLAYER_ID && s.playerInitiative !== null));
  const seen = new Set(ordered);
  for (const c of s.combatants) if (!seen.has(c.id)) ordered.push(c.id);
  if (!seen.has(PLAYER_ID)) ordered.push(PLAYER_ID);
  return ordered;
}

export const useCombatStore = create<CombatState>((set, get) => ({
  status: null,
  lastResult: null,
  combatLog: [],
  encounter: null,
  npcInitiative: new Map(),
  combatants: [],
  playerInitiative: null,
  initiativeOrder: [],
  tieBreaks: new Map(),
  round: 1,
  activeTurnIndex: 0,
  loading: false,
  error: null,

  fetchStatus: async (campaignId) => {
    set({ loading: true, error: null });
    try {
      const status = await apiClient.get<CombatStatus>(`/api/game/combat-status/${encodeURIComponent(campaignId)}`);
      set({ status, loading: false });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : 'Failed to load combat status', loading: false });
    }
  },

  setLastResult: (result, logEntry) =>
    set((s) => ({ lastResult: result, combatLog: [logEntry, ...s.combatLog].slice(0, 5) })),

  addLogEntry: (entry) =>
    set((s) => ({ combatLog: [entry, ...s.combatLog].slice(0, 5) })),

  rollPlayerInitiative: (ref, rng) => {
    const total = ref + rollD10(rng);
    set((s) => {
      const tieBreaks = new Map(s.tieBreaks);
      tieBreaks.delete(PLAYER_ID); // a new roll: the old tie-break no longer applies
      return { playerInitiative: total, ...computeOrder(s.combatants, total, tieBreaks, rng) };
    });
    return total;
  },

  applyEncounter: (view, rng) =>
    set((s) => {
      const live = new Set((view?.combatants ?? []).map((c) => c.id));
      const npcInitiative = new Map([...s.npcInitiative].filter(([id]) => live.has(id)));
      const tieBreaks = new Map([...s.tieBreaks].filter(([id]) => id === PLAYER_ID || live.has(id)));
      const combatants = npcCombatantsFromView(view, npcInitiative);
      return {
        encounter: view, npcInitiative, combatants,
        ...computeOrder(combatants, s.playerInitiative, tieBreaks, rng),
      };
    }),

  fetchEncounter: async (campaignId, rng) => {
    try {
      const { encounter } = await apiClient.get<{ encounter: EncounterView | null }>(encounterPath(campaignId));
      get().applyEncounter(encounter, rng);
    } catch (err) {
      set({ error: errorText(err, 'Failed to load the encounter') });
    }
  },

  startEncounter: async (campaignId) => {
    try {
      const { encounter } = await apiClient.post<{ encounter: EncounterView }>('/api/game/encounter', { campaign_id: campaignId });
      get().applyEncounter(encounter);
      return encounter;
    } catch (err) {
      set({ error: errorText(err, 'Failed to start combat') });
      return null;
    }
  },

  endEncounter: async (campaignId) => {
    try {
      await apiClient.post(`${encounterPath(campaignId)}/end`);
    } catch (err) {
      // No active encounter (404) is already the wanted state
      if (!(err instanceof ApiError && err.status === 404)) {
        set({ error: errorText(err, 'Failed to end combat') });
        return;
      }
    }
    get().applyEncounter(null);
  },

  addNpc: async (campaignId, input, initiative, rng) => {
    if (!get().encounter && !(await get().startEncounter(campaignId))) return false;
    try {
      const { combatant } = await apiClient.post<{ combatant: CombatantView }>(
        `${encounterPath(campaignId)}/combatants`, input,
      );
      set((s) => ({ npcInitiative: new Map(s.npcInitiative).set(combatant.id, initiative) }));
    } catch (err) {
      set({ error: errorText(err, 'Failed to add the NPC') });
      return false;
    }
    await get().fetchEncounter(campaignId, rng);
    return true;
  },

  patchCombatant: async (campaignId, id, patch) => {
    try {
      await apiClient.patch(combatantPath(campaignId, id), patch);
    } catch (err) {
      set({ error: errorText(err, 'Failed to update the combatant') });
    }
    await get().fetchEncounter(campaignId);
  },

  removeNpc: async (campaignId, id) => {
    try {
      await apiClient.delete(combatantPath(campaignId, id));
    } catch (err) {
      set({ error: errorText(err, 'Failed to remove the NPC') });
    }
    await get().fetchEncounter(campaignId);
  },

  damageNpc: async (campaignId, id, amount) => {
    const c = get().combatants.find((n) => n.id === id);
    if (!c) return;
    await get().patchCombatant(campaignId, id, { hp_current: Math.max(0, Math.min(c.hp.max, c.hp.current - amount)) });
  },

  healNpc: async (campaignId, id, amount) => {
    const c = get().combatants.find((n) => n.id === id);
    if (!c) return;
    await get().patchCombatant(campaignId, id, { hp_current: Math.max(0, Math.min(c.hp.max, c.hp.current + amount)) });
  },

  nextTurn: () =>
    set((s) => {
      const totalCombatants = s.combatants.length + 1; // +1 for player
      const next = s.activeTurnIndex + 1;
      const newRound = next >= totalCombatants ? s.round + 1 : s.round;
      return { activeTurnIndex: next % totalCombatants, round: newRound };
    }),

  startCombat: async (campaignId) => {
    if (get().encounter) {
      await get().endEncounter(campaignId);
      if (get().encounter) return; // the end failed (`error` set): keep the current encounter
    }
    set({
      round: 1, activeTurnIndex: 0, combatLog: [],
      playerInitiative: null, initiativeOrder: [], tieBreaks: new Map(), npcInitiative: new Map(),
    });
    await get().startEncounter(campaignId);
  },
  endCombat: async (campaignId) => {
    await get().endEncounter(campaignId);
    if (get().encounter) return;
    set({
      combatants: [], round: 1, activeTurnIndex: 0, combatLog: [],
      playerInitiative: null, initiativeOrder: [], tieBreaks: new Map(), npcInitiative: new Map(),
    });
  },
  clearError: () => set({ error: null }),

  applyPlayerStatusDelta: (field, delta) =>
    set((s) => {
      if (!s.status) return s;
      const st = s.status;
      if (field === 'combat.hp') {
        return { status: { ...st, hp: { ...st.hp, current: Math.max(0, Math.min(st.hp.max, st.hp.current + delta)) } } };
      }
      if (field === 'combat.armorHead.current') {
        return { status: { ...st, armor: { ...st.armor, head_sp: { ...st.armor.head_sp, current: Math.max(0, Math.min(st.armor.head_sp.max, st.armor.head_sp.current + delta)) } } } };
      }
      if (field === 'combat.armorBody.current') {
        return { status: { ...st, armor: { ...st.armor, body_sp: { ...st.armor.body_sp, current: Math.max(0, Math.min(st.armor.body_sp.max, st.armor.body_sp.current + delta)) } } } };
      }
      return s;
    }),
}));
