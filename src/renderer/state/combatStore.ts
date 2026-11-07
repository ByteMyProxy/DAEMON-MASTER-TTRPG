import { create } from 'zustand';
import { apiClient } from '@/lib/api';
import type {
  CombatStatus, CombatResult, HealResult, RepairResult, DeathSaveResult, TreatInjuryResult, RestResult, StabilizeResult,
  ShieldRepairResult,
} from '@shared/types/combat';
import { rollD10 } from '@shared/dice/index';
import type { RngFn } from '@shared/dice/index';
import { orderInitiative } from '@shared/combat/rules';

/** Id of the synthesized player entry in `initiativeOrder` / `tieBreaks`. */
export const PLAYER_ID = 'player';

export type CombatActionResult =
  | CombatResult | HealResult | RepairResult | DeathSaveResult | TreatInjuryResult | RestResult | StabilizeResult
  | ShieldRepairResult;

export interface NpcCombatant {
  id: string;
  name: string;
  hp: { current: number; max: number };
  armor: { head_sp: number; body_sp: number };
  initiative: number;
  isPlayer: false;
  defeated: boolean;
}

interface CombatState {
  status: CombatStatus | null;
  lastResult: CombatActionResult | null;
  combatLog: string[]; // capped at 5
  combatants: NpcCombatant[]; // NPCs only (player entry synthesized from status)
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
  addNpc: (npc: Omit<NpcCombatant, 'id'>, rng?: RngFn) => void;
  removeNpc: (id: string) => void;
  damageNpc: (id: string, amount: number) => void;
  healNpc: (id: string, amount: number) => void;
  nextTurn: () => void;
  startCombat: () => void;
  endCombat: () => void;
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
  const entries = combatants.map((c) => ({ id: c.id, initiative: c.initiative }));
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

export const useCombatStore = create<CombatState>((set) => ({
  status: null,
  lastResult: null,
  combatLog: [],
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

  addNpc: (npc, rng) =>
    set((s) => {
      const combatants = [...s.combatants, { ...npc, id: crypto.randomUUID() }];
      return { combatants, ...computeOrder(combatants, s.playerInitiative, s.tieBreaks, rng) };
    }),

  removeNpc: (id) =>
    set((s) => {
      const combatants = s.combatants.filter((c) => c.id !== id);
      const tieBreaks = new Map(s.tieBreaks);
      tieBreaks.delete(id);
      return { combatants, ...computeOrder(combatants, s.playerInitiative, tieBreaks) };
    }),

  damageNpc: (id, amount) =>
    set((s) => ({
      combatants: s.combatants.map((c) =>
        c.id === id
          ? {
              ...c,
              hp: { ...c.hp, current: Math.max(0, c.hp.current - amount) },
              defeated: c.hp.current - amount <= 0,
            }
          : c,
      ),
    })),

  healNpc: (id, amount) =>
    set((s) => ({
      combatants: s.combatants.map((c) =>
        c.id === id ? { ...c, hp: { ...c.hp, current: Math.min(c.hp.max, c.hp.current + amount) } } : c,
      ),
    })),

  nextTurn: () =>
    set((s) => {
      const totalCombatants = s.combatants.length + 1; // +1 for player
      const next = s.activeTurnIndex + 1;
      const newRound = next >= totalCombatants ? s.round + 1 : s.round;
      return { activeTurnIndex: next % totalCombatants, round: newRound };
    }),

  startCombat: () =>
    set((s) => ({
      round: 1, activeTurnIndex: 0, combatLog: [],
      ...computeOrder(s.combatants, s.playerInitiative, s.tieBreaks),
    })),
  endCombat: () =>
    set({
      combatants: [], round: 1, activeTurnIndex: 0, combatLog: [],
      playerInitiative: null, initiativeOrder: [], tieBreaks: new Map(),
    }),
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
