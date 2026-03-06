import { create } from 'zustand';
import { apiClient } from '@/lib/api';
import type { CombatStatus, CombatResult, HealResult, RepairResult, DeathSaveResult } from '@shared/types/combat';
import type { ActiveCriticalInjury } from '@shared/types/character';

// Not exported from combat.ts — define locally from CombatService.treatInjury() return shape
export interface TreatInjuryResult {
  success: boolean;
  roll: number;
  dv: number;
  injury: ActiveCriticalInjury;
}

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
  lastResult: CombatResult | HealResult | RepairResult | DeathSaveResult | TreatInjuryResult | null;
  combatLog: string[]; // capped at 5
  combatants: NpcCombatant[]; // NPCs only (player entry synthesized from status)
  round: number;
  activeTurnIndex: number; // index into sorted initiative list
  loading: boolean;
  error: string | null;

  fetchStatus: (campaignId: string) => Promise<void>;
  setLastResult: (
    result: CombatResult | HealResult | RepairResult | DeathSaveResult | TreatInjuryResult,
    logEntry: string,
  ) => void;
  addLogEntry: (entry: string) => void;
  addNpc: (npc: Omit<NpcCombatant, 'id'>) => void;
  removeNpc: (id: string) => void;
  damageNpc: (id: string, amount: number) => void;
  healNpc: (id: string, amount: number) => void;
  nextTurn: () => void;
  startCombat: () => void;
  endCombat: () => void;
  clearError: () => void;
  applyPlayerStatusDelta: (field: string, delta: number) => void;
}

export const useCombatStore = create<CombatState>((set, get) => ({
  status: null,
  lastResult: null,
  combatLog: [],
  combatants: [],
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

  addNpc: (npc) => set((s) => ({ combatants: [...s.combatants, { ...npc, id: crypto.randomUUID() }] })),

  removeNpc: (id) => set((s) => ({ combatants: s.combatants.filter((c) => c.id !== id) })),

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

  startCombat: () => set({ round: 1, activeTurnIndex: 0, combatLog: [] }),
  endCombat: () => set({ combatants: [], round: 1, activeTurnIndex: 0, combatLog: [] }),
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
