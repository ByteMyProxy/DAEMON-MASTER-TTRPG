import { create } from 'zustand';
import { ApiError, apiClient } from '@/lib/api';
import type {
  CombatStatus, CombatResult, CombatantView, EncounterView, HealResult, RepairResult, DeathSaveResult,
  TreatInjuryResult, RestResult, StabilizeResult, ShieldRepairResult,
} from '@shared/types/combat';
import { initiativeRef } from '@shared/combat/rules';
import { TURN_ERRORS } from '@shared/combat/combatants';
import type { RequestTerm } from '@shared/dice/modifiers';

export type CombatActionResult =
  | CombatResult | HealResult | RepairResult | DeathSaveResult | TreatInjuryResult | RestResult | StabilizeResult
  | ShieldRepairResult;

/** An NPC row of the server encounter (#272) in the shape CommandPalette/entityTokenizer read. */
export interface NpcCombatant {
  id: string;
  name: string;
  hp: { current: number; max: number };
  armor: { head_sp: number; body_sp: number };
  /** The server-rolled Initiative (#469); null until rolled. */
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
export function npcCombatantsFromView(view: EncounterView | null): NpcCombatant[] {
  if (!view) return [];
  return view.combatants
    .filter((c) => c.kind === 'npc')
    .map((c) => ({
      id: c.id,
      name: c.name,
      hp: c.hp ?? { current: 0, max: 0 },
      armor: { head_sp: c.armor.head.current, body_sp: c.armor.body.current },
      initiative: c.initiative,
      isPlayer: false as const,
      defeated: c.defeated,
    }));
}

/** One Initiative tracker row (#469), derived from the server view only. */
export interface QueueRow {
  id: string;
  name: string;
  kind: CombatantView['kind'];
  initiative: number | null;
  /** Tie-break Initiative totals (ordering only; the displayed Initiative stays `initiative`). */
  tie_breaks: readonly number[];
  defeated: boolean;
  hp: { current: number; max: number };
  isActive: boolean;
  /** Unrolled and without a REF: Initiative cannot be rolled until the GM adds one. */
  refMissing: boolean;
}

/**
 * Tracker rows: the server queue (`view.order`, defeated included), then the unrolled rows in insertion order. Pure;
 * call it in a `useMemo` over the selected `encounter`, never inside a store selector (a fresh array every call).
 */
export function queueRows(view: EncounterView | null): QueueRow[] {
  if (!view) return [];
  const byId = new Map(view.combatants.map((c) => [c.id, c]));
  const row = (c: CombatantView): QueueRow => ({
    id: c.id,
    name: c.name,
    kind: c.kind,
    initiative: c.initiative,
    tie_breaks: c.initiative_roll?.tie_breaks ?? [],
    defeated: c.defeated,
    hp: c.hp ?? { current: 0, max: 0 },
    isActive: c.id === view.active_combatant_id,
    refMissing: c.initiative === null && initiativeRef(c.stats) === null,
  });
  const out: QueueRow[] = [];
  const seen = new Set<string>();
  for (const id of view.order) {
    const c = byId.get(id);
    if (c && !seen.has(id)) { out.push(row(c)); seen.add(id); }
  }
  const rest = view.combatants.filter((c) => !seen.has(c.id)).sort((a, b) => a.sort - b.sort);
  for (const c of rest) out.push(row(c));
  return out;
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
  combatants: NpcCombatant[]; // NPC rows of `encounter` only
  loading: boolean;
  error: string | null;

  fetchStatus: (campaignId: string) => Promise<void>;
  setLastResult: (result: CombatActionResult, logEntry: string) => void;
  addLogEntry: (entry: string) => void;
  /** Replace the encounter view (the turn state is the server's, #469). */
  applyEncounter: (view: EncounterView | null) => void;
  fetchEncounter: (campaignId: string) => Promise<void>;
  /** Start (or reuse) the campaign's active encounter; null on failure (`error` set). */
  startEncounter: (campaignId: string) => Promise<EncounterView | null>;
  endEncounter: (campaignId: string) => Promise<void>;
  /** Add an NPC row on the server (starting an encounter first when none); the server rolls it mid-combat. */
  addNpc: (campaignId: string, input: NewNpcInput) => Promise<boolean>;
  /** Roll Initiative on the server for every unrolled row; `modifiers` apply to the player's roll only. */
  rollInitiative: (campaignId: string, modifiers?: RequestTerm[]) => Promise<void>;
  patchCombatant: (campaignId: string, id: string, patch: CombatantPatch) => Promise<void>;
  removeNpc: (campaignId: string, id: string) => Promise<void>;
  /** PATCH `hp_current` clamped to 0..max; never sets `defeated` (the GM toggles it). */
  damageNpc: (campaignId: string, id: string, amount: number) => Promise<void>;
  healNpc: (campaignId: string, id: string, amount: number) => Promise<void>;
  /**
   * End the active turn: compare-and-swap on the stored view's active id and version. A 409 TURN_CHANGED (another
   * tab or the GM moved on) re-fetches silently; any other error sets `error`.
   */
  nextTurn: (campaignId: string) => Promise<void>;
  /** End the active encounter (if any) and start a new one (Initiative is rolled again). */
  startCombat: (campaignId: string) => Promise<void>;
  /** End the active encounter and clear the tracker. */
  endCombat: (campaignId: string) => Promise<void>;
  clearError: () => void;
  applyPlayerStatusDelta: (field: string, delta: number) => void;
}

export const useCombatStore = create<CombatState>((set, get) => ({
  status: null,
  lastResult: null,
  combatLog: [],
  encounter: null,
  combatants: [],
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

  applyEncounter: (view) => set({ encounter: view, combatants: npcCombatantsFromView(view) }),

  fetchEncounter: async (campaignId) => {
    try {
      const { encounter } = await apiClient.get<{ encounter: EncounterView | null }>(encounterPath(campaignId));
      get().applyEncounter(encounter);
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

  addNpc: async (campaignId, input) => {
    if (!get().encounter && !(await get().startEncounter(campaignId))) return false;
    try {
      await apiClient.post<{ combatant: CombatantView }>(`${encounterPath(campaignId)}/combatants`, input);
    } catch (err) {
      set({ error: errorText(err, 'Failed to add the NPC') });
      return false;
    }
    await get().fetchEncounter(campaignId);
    return true;
  },

  rollInitiative: async (campaignId, modifiers) => {
    try {
      const { encounter } = await apiClient.post<{ encounter: EncounterView | null }>(
        `${encounterPath(campaignId)}/initiative`, modifiers && modifiers.length > 0 ? { modifiers } : {},
      );
      get().applyEncounter(encounter);
    } catch (err) {
      set({ error: errorText(err, 'Failed to roll Initiative') });
    }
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

  nextTurn: async (campaignId) => {
    const view = get().encounter;
    if (!view) return;
    try {
      const { encounter } = await apiClient.post<{ encounter: EncounterView | null }>(
        `${encounterPath(campaignId)}/next-turn`,
        { expected_active_id: view.active_combatant_id, expected_version: view.turn_version },
      );
      get().applyEncounter(encounter);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.message === TURN_ERRORS.TURN_CHANGED) {
        await get().fetchEncounter(campaignId);
        return;
      }
      set({ error: errorText(err, 'Failed to end the turn') });
    }
  },

  startCombat: async (campaignId) => {
    if (get().encounter) {
      await get().endEncounter(campaignId);
      if (get().encounter) return; // the end failed (`error` set): keep the current encounter
    }
    set({ combatLog: [] });
    await get().startEncounter(campaignId);
  },
  endCombat: async (campaignId) => {
    await get().endEncounter(campaignId);
    if (get().encounter) return;
    set({ combatLog: [] });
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
