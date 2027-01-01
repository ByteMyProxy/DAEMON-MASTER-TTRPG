import { topIn } from '@shared/combat/driving';
import { STABILIZATION_LOST } from '@shared/combat/rules';
import { luckChanged, withLuck } from '@/lib/luckPool';
import { create } from 'zustand';
import { ApiError, apiClient } from '@/lib/api';
import type {
  HazardResult,
  AreaAttackResult, SuppressionResult, CombatStatus, CombatResult, CombatantView, EncounterView, HealResult, RepairResult, DeathSaveResult,
  TreatInjuryResult, RestResult, StabilizeResult, NpcWeaponKind, NpcWeapons,
} from '@shared/types/combat';
import { conditionLine } from '@/lib/grapple';
import { turnKey } from '@/lib/enemyTurn';
import { KEY as LOG_KEY, LOG_MAX, readLog, resultTag, writeLog, type LogLine } from '@/lib/combatLog';
import { initiativeRef } from '@shared/combat/rules';
import { isVacuumLoss, type HazardName } from '@shared/combat/hazards';
import { timedPenaltyLines } from '@shared/combat/timedPenalties';
import { TURN_ERRORS } from '@shared/combat/combatants';
import { ENEMY_TURN_ERRORS } from '@shared/combat/enemyTurn';
import type { BlockRequest } from '@shared/combat/statBlocks';
import type { AttackKind } from '@shared/combat/rules';
import type { NewVehicle } from '@shared/combat/vehicleTarget';
import type { RequestTerm, RollModifier } from '@shared/dice/modifiers';
import { npcDamageBody } from '@/lib/damageText';
import type { DamageTarget } from '@/lib/damageText';
import { isOtherCampaign, onCampaignChange } from './activeCampaign';
import { refreshInventoryOf } from './inventoryStore';

export type CombatActionResult =
  | CombatResult | AreaAttackResult | SuppressionResult | HealResult | RepairResult | DeathSaveResult | TreatInjuryResult | RestResult | StabilizeResult;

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
  /** #649: the worst worn-armor penalty (-10..0) and the quality of each weapon (absent = 0 / standard). */
  armor_penalty?: number;
  weapon_quality?: Partial<Record<NpcWeaponKind, NpcWeapons[NpcWeaponKind]['quality']>>;
  /** #525 */
  shield?: { current: number; max: number };
}

/** Fields the Combat window PATCHes on an NPC row. */
export interface CombatantPatch {
  hp_current?: number;
  defeated?: boolean;
  /** All of them: what is left out is gone. */
  stats?: Record<string, number>;
  /** #626 */
  reputation?: number | null;
}

/** One GM-entered hit on an NPC (#655); `attackKind` is not sent for direct damage. */
export interface NpcDamageInput {
  amount: number;
  target: DamageTarget;
  attackKind: AttackKind;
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
  /** #589: placed on top of the queue, now or with the next Round. */
  top?: 'now' | 'next';
  tie_breaks: readonly number[];
  defeated: boolean;
  hp: { current: number; max: number };
  isActive: boolean;
  /** Unrolled and without a REF: Initiative cannot be rolled until the GM adds one. */
  refMissing: boolean;
  /** #581: a Defense of a NET Architecture; it never rolls Initiative. Nor does a vehicle, which has no Turn at all (#590). */
  defense: boolean;
  vehicle?: true;
  /** #548: the named terms in the rolled Initiative. */
  applied_modifiers: readonly RollModifier[];
  /** #580: STATs of an NPC lowered for an hour. */
  lowered: string[];
  /** #523: has to get to cover. */
  mustTakeCover: boolean;
  /** #525 */
  shield: CombatantView['shield'];
  /** #526: Grapple, Prone, Unconscious, as one line. */
  condition: string;
  prone: boolean;
  unconscious: boolean;
  /** #531 */
  dead: boolean;
  /** #773: on fire, and somebody who can put it out. */
  burning: boolean;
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
    ...(c.on_top && view.round !== null ? { top: topIn(c.on_top, view.round) === undefined ? 'next' as const : 'now' as const } : {}),
    tie_breaks: c.initiative_roll?.tie_breaks ?? [],
    applied_modifiers: c.initiative_roll?.applied_modifiers ?? [],
    defeated: c.defeated,
    hp: c.hp ?? { current: 0, max: 0 },
    isActive: c.id === view.active_combatant_id,
    refMissing: c.defense_spot == null && c.initiative === null && initiativeRef(c.stats) === null,
    defense: c.defense_spot != null,
    ...(c.vehicle ? { vehicle: true as const } : {}),
    lowered: timedPenaltyLines((c.timed_penalties ?? []).filter((p) => !isVacuumLoss(p))),
    mustTakeCover: c.must_take_cover === true && !c.defeated,
    shield: c.shield ?? null,
    condition: c.dead ? 'Dead' : c.defeated ? '' : conditionLine(c, (id) => byId.get(id)?.name ?? '?'),
    prone: c.prone === true,
    unconscious: c.unconscious === true,
    dead: c.dead === true,
    burning: typeof c.burning === 'number' && c.hot_zone == null && !c.defeated,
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

export interface LastResult { result: CombatActionResult | null; text: string; old: boolean }

interface CombatState {
  status: CombatStatus | null;
  /** The campaign `status` was read for: another campaign's status is never kept on screen. */
  statusFor: string | null;
  /** #784: the last thing somebody did. `result` is null when its text says it all; `old`: the next one is being set up, or the Turn moved on. */
  last: LastResult | null;
  /** #784: the whole fight, newest first, at most LOG_MAX lines; kept in the browser for `logFor`. */
  combatLog: LogLine[];
  logFor: string | null;
  /** #784: who acts and at whom, for every panel of the board; '' = the usual one (`currentPair`). */
  actorId: string;
  targetId: string;
  /** The campaign's active server encounter (#272), or null. */
  encounter: EncounterView | null;
  combatants: NpcCombatant[]; // NPC rows of `encounter` only
  loading: boolean;
  error: string | null;

  fetchStatus: (campaignId: string) => Promise<void>;
  /** Reads what a check or a change can have moved: the character's combat status and the encounter. */
  refreshFight: (campaignId: string) => Promise<void>;
  /** With the campaign it belongs to, a result or a line that comes after the player left that campaign is dropped. */
  setLastResult: (result: CombatActionResult | null, logEntry: string, campaignId?: string, fight?: string) => void;
  /** `fight`: the encounter it happened in; an answer that comes after the next one began is dropped. */
  addLogEntry: (entry: string, campaignId?: string, tag?: string, fight?: string | null, /** '' when it is no part of the Turn it is written in. */ turn?: string) => void;
  /** #789: the lines of a Turn that was undone go, and one says so. */
  takeBack: (turn: string, entry: string) => void;
  /** #812: the log of the fight on the board goes, here and in the browser. */
  forgetLog: (entry?: string) => void;
  markLastOld: () => void;
  setActor: (id: string) => void;
  setTarget: (id: string) => void;
  /** Replace the encounter view (the turn state is the server's, #469). */
  applyEncounter: (view: EncounterView | null) => void;
  fetchEncounter: (campaignId: string) => Promise<void>;
  /** Start (or reuse) the campaign's active encounter; null on failure (`error` set). */
  startEncounter: (campaignId: string) => Promise<EncounterView | null>;
  endEncounter: (campaignId: string) => Promise<void>;
  /** Add an NPC row on the server (starting an encounter first when none); the server rolls it mid-combat. */
  addNpc: (campaignId: string, input: NewNpcInput) => Promise<boolean>;
  /** #634: the name of who came in, null when nobody did. */
  addFromBlock: (campaignId: string, who: BlockRequest) => Promise<string | null>;
  /** #590: a vehicle joins the fight; its name there, or null (the store then has the reason). */
  addVehicle: (campaignId: string, vehicle: NewVehicle) => Promise<string | null>;
  /** Roll Initiative on the server for every unrolled row; `modifiers` apply to the player's roll only. */
  rollInitiative: (campaignId: string, modifiers?: RequestTerm[], luck?: number) => Promise<void>;
  /** False when it was refused (`error` says why). */
  patchCombatant: (campaignId: string, id: string, patch: CombatantPatch) => Promise<boolean>;
  removeNpc: (campaignId: string, id: string) => Promise<boolean>;
  /** #649: clear the jam of an NPC's weapon, then re-read the encounter. Rejects on a refusal (the caller shows it). */
  clearNpcJam: (campaignId: string, id: string, kind: NpcWeaponKind) => Promise<void>;
  pickUpNpcWeapon: (campaignId: string, id: string, kind: NpcWeaponKind) => Promise<void>;
  /** #523 */
  setCover: (campaignId: string, id: string, must: boolean) => Promise<void>;
  /** #533: m/yds on foot in this Turn, for an injury that goes by it; it takes no Action. */
  setMoved: (campaignId: string, id: string, distance: number) => Promise<void>;
  /** #525: an NPC takes its shield in hand or drops it, an Action. */
  setNpcShield: (campaignId: string, id: string, inHand: boolean) => Promise<void>;
  /** #526: what the table says; it takes no Action. */
  setCondition: (campaignId: string, id: string, change: { prone?: boolean; unconscious?: boolean; asleep?: boolean; machine?: boolean; mounted?: boolean; outage?: false; aboard?: string | null; outside?: true; moving?: boolean }) => Promise<void>;
  /** #600: the Action that wakes somebody asleep. Rejects on a refusal. */
  wake: (campaignId: string, id: string, targetId: string) => Promise<void>;
  /** #773: the fire on oneself is out, an Action (the player's Meat Action). Rejects on a refusal. */
  putOut: (campaignId: string, id: string) => Promise<void>;
  /** #537: a hazard begins or ends for a combatant, on the table's word. */
  changeHazard: (campaignId: string, id: string, hazard: { hazard: HazardName; level?: string; out_of_breath?: true }, end?: boolean) => Promise<HazardResult>;
  /**
   * #655: a GM-entered hit on an NPC through the server's hit function (SP, ablation, injuries), then a re-read of the
   * encounter (skipped when another campaign became active meanwhile). Rejects on a refusal (the caller shows it).
   */
  damageNpc: (campaignId: string, id: string, hit: NpcDamageInput) => Promise<CombatResult>;
  /** PATCH `hp_current` up by `amount`, clamped to max. */
  healNpc: (campaignId: string, id: string, amount: number) => Promise<boolean>;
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
}

export const useCombatStore = create<CombatState>((set, get) => {
  /** Show a server view; dropped once the player has left that campaign. */
  const show = (campaignId: string, view: EncounterView | null) => {
    if (!isOtherCampaign(campaignId)) get().applyEncounter(view);
  };
  /** The fight moved on or ended: what counts Rounds in the status did too (#548). */
  const follow = async (campaignId: string) => {
    if (!isOtherCampaign(campaignId)) await get().fetchStatus(campaignId);
  };
  /** Show a failure; dropped once the player has left that campaign. */
  const fail = (campaignId: string, err: unknown, fallback: string) => {
    if (!isOtherCampaign(campaignId)) set({ error: errorText(err, fallback) });
  };

  /** The answer belongs to a campaign or a fight that is no longer on the board. */
  const gone = (campaignId?: string, fight?: string | null) => (
    (campaignId !== undefined && isOtherCampaign(campaignId)) || (!!fight && get().logFor !== fight));

  const clearLog = () => {
    const { logFor } = get();
    if (logFor !== null) writeLog(logFor, []);
    set({ combatLog: [], logFor: null, last: null });
  };

  return {
  status: null,
  statusFor: null,
  last: null,
  combatLog: [],
  logFor: null,
  actorId: '',
  targetId: '',
  encounter: null,
  combatants: [],
  loading: false,
  error: null,

  fetchStatus: async (campaignId) => {
    const stale = get().statusFor !== campaignId && !isOtherCampaign(campaignId);
    set({ loading: true, error: null, ...(stale ? { status: null, statusFor: null } : {}) });
    try {
      const status = await apiClient.get<CombatStatus>(`/api/game/combat-status/${encodeURIComponent(campaignId)}`);
      const { status: before, statusFor } = get();
      set(isOtherCampaign(campaignId) ? { loading: false } : { status, statusFor: campaignId, loading: false });
      // #555, #525, #533: an outage ended, armor or a shield took a hit, or a hurt hand let go of something: the rows say it too, so an open sheet reads them again
      const inRows = (s: CombatStatus) => JSON.stringify([s.shorted, s.shields, s.armor?.sources, s.weapons?.filter((w) => w.dropped).map((w) => w.inventory_id)]);
      if (get().status === status && before && statusFor === campaignId && inRows(before) !== inRows(status)) {
        void refreshInventoryOf(status.inventory_character_id);
      }
    } catch (err) {
      set({ loading: false });
      fail(campaignId, err, 'Failed to load combat status');
    }
  },

  refreshFight: async (campaignId) => {
    await Promise.all([get().fetchStatus(campaignId), get().fetchEncounter(campaignId)]);
  },

  setLastResult: (result, logEntry, campaignId, fight) => {
    if (gone(campaignId, fight)) return;
    set({ last: { result, text: logEntry, old: false } });
    get().addLogEntry(logEntry, campaignId, resultTag(result), fight);
  },

  addLogEntry: (text, campaignId, tag, fight, turn = turnKey(get().encounter)) => {
    if (gone(campaignId, fight)) return;
    const { combatLog, encounter, logFor } = get();
    const lines = [{ text, round: encounter?.round ?? null, ...(tag ? { tag } : {}), ...(turn ? { turn } : {}) }, ...combatLog].slice(0, LOG_MAX);
    set({ combatLog: lines });
    if (logFor !== null) writeLog(logFor, lines);
  },

  takeBack: (turn, entry) => {
    set((s) => ({ last: null, combatLog: s.combatLog.filter((l) => l.turn !== turn) }));
    get().addLogEntry(entry, undefined, undefined, undefined, '');
  },

  forgetLog: (entry) => {
    const { logFor } = get();
    clearLog();
    set({ logFor });
    if (entry) get().addLogEntry(entry);
  },

  markLastOld: () => { if (get().last?.old === false) set((s) => ({ last: s.last && { ...s.last, old: true } })); },
  setActor: (id) => { get().markLastOld(); set({ actorId: id, targetId: '' }); },
  setTarget: (id) => { get().markLastOld(); set({ targetId: id }); },

  applyEncounter: (view) => {
    const { encounter: before, logFor, combatLog } = get();
    if (before && (view?.id !== before.id || view.round !== before.round || view.active_combatant_id !== before.active_combatant_id)) get().markLastOld();
    set({ encounter: view, combatants: npcCombatantsFromView(view) });
    if (view && view.id !== logFor) {
      // Another fight has another log; lines from just before this one was read stay on top of what is kept of it
      set({ logFor: view.id, combatLog: [...(logFor === null ? combatLog : []), ...readLog(view.id)].slice(0, LOG_MAX), actorId: '', targetId: '' });
    }
  },

  fetchEncounter: async (campaignId) => {
    try {
      const { encounter } = await apiClient.get<{ encounter: EncounterView | null }>(encounterPath(campaignId));
      show(campaignId, encounter);
    } catch (err) {
      fail(campaignId, err, 'Failed to load the encounter');
    }
  },

  startEncounter: async (campaignId) => {
    try {
      const { encounter } = await apiClient.post<{ encounter: EncounterView }>('/api/game/encounter', { campaign_id: campaignId });
      show(campaignId, encounter);
      return encounter;
    } catch (err) {
      fail(campaignId, err, 'Failed to start combat');
      return null;
    }
  },

  endEncounter: async (campaignId) => {
    try {
      await apiClient.post(`${encounterPath(campaignId)}/end`);
    } catch (err) {
      // No active encounter (404) is already the wanted state
      if (!(err instanceof ApiError && err.status === 404)) {
        fail(campaignId, err, 'Failed to end combat');
        return;
      }
    }
    show(campaignId, null);
    await follow(campaignId);
  },

  addNpc: async (campaignId, input) => {
    if (!get().encounter && !(await get().startEncounter(campaignId))) return false;
    try {
      await apiClient.post<{ combatant: CombatantView }>(`${encounterPath(campaignId)}/combatants`, input);
    } catch (err) {
      fail(campaignId, err, 'Failed to add the NPC');
      return false;
    }
    await get().fetchEncounter(campaignId);
    return true;
  },

  addFromBlock: async (campaignId, who) => {
    if (!get().encounter && !(await get().startEncounter(campaignId))) return null;
    let name: string;
    try {
      name = (await apiClient.post<{ combatant: CombatantView }>(`${encounterPath(campaignId)}/combatants/from-block`, who)).combatant.name;
    } catch (err) {
      fail(campaignId, err, 'Failed to add the NPC');
      return null;
    }
    await get().fetchEncounter(campaignId);
    return name;
  },

  addVehicle: async (campaignId, vehicle) => {
    if (!get().encounter && !(await get().startEncounter(campaignId))) return null;
    let name: string;
    try {
      name = (await apiClient.post<{ combatant: CombatantView }>(`${encounterPath(campaignId)}/vehicles`, vehicle)).combatant.name;
    } catch (err) {
      fail(campaignId, err, 'Failed to add the vehicle');
      return null;
    }
    await get().fetchEncounter(campaignId);
    return name;
  },

  rollInitiative: async (campaignId, modifiers, luck = 0) => {
    try {
      const { encounter } = await apiClient.post<{ encounter: EncounterView | null }>(
        `${encounterPath(campaignId)}/initiative`, withLuck(modifiers && modifiers.length > 0 ? { modifiers } : {}, luck),
      );
      show(campaignId, encounter);
      await follow(campaignId);
    } catch (err) {
      fail(campaignId, err, 'Failed to roll Initiative');
    } finally {
      if (luck > 0) luckChanged(campaignId);
    }
  },

  patchCombatant: async (campaignId, id, patch) => {
    let done = true;
    try {
      await apiClient.patch(combatantPath(campaignId, id), patch);
    } catch (err) {
      fail(campaignId, err, 'Failed to update the combatant');
      done = false;
    }
    await get().fetchEncounter(campaignId);
    return done;
  },

  removeNpc: async (campaignId, id) => {
    let done = true;
    try {
      await apiClient.delete(combatantPath(campaignId, id));
    } catch (err) {
      fail(campaignId, err, 'Failed to remove the NPC');
      done = false;
    }
    await get().fetchEncounter(campaignId);
    return done;
  },

  clearNpcJam: async (campaignId, id, kind) => {
    try {
      await apiClient.post(`${combatantPath(campaignId, id)}/clear-jam`, { attack_kind: kind });
    } finally {
      await get().fetchEncounter(campaignId);
    }
  },

  pickUpNpcWeapon: async (campaignId, id, kind) => {
    try {
      await apiClient.post(`${combatantPath(campaignId, id)}/pick-up`, { attack_kind: kind });
    } finally {
      await get().fetchEncounter(campaignId);
    }
  },

  setCover: async (campaignId, id, must) => {
    try {
      await apiClient.post(`${combatantPath(campaignId, id)}/cover`, { must });
    } finally {
      await get().fetchEncounter(campaignId);
    }
  },

  setMoved: async (campaignId, id, distance) => {
    try {
      await apiClient.post(`${combatantPath(campaignId, id)}/moved`, { distance });
    } finally {
      await get().fetchEncounter(campaignId);
    }
  },

  setNpcShield: async (campaignId, id, inHand) => {
    try {
      await apiClient.post(`${combatantPath(campaignId, id)}/shield`, { in_hand: inHand });
    } finally {
      await get().fetchEncounter(campaignId);
    }
  },

  setCondition: async (campaignId, id, change) => {
    try {
      await apiClient.post(`${combatantPath(campaignId, id)}/condition`, change);
    } finally {
      await get().fetchEncounter(campaignId);
    }
  },

  wake: async (campaignId, id, targetId) => {
    try {
      await apiClient.post(`${combatantPath(campaignId, id)}/wake`, { target_id: targetId, in_reach: true });
    } finally {
      await get().fetchEncounter(campaignId);
    }
  },

  putOut: async (campaignId, id) => {
    try {
      await apiClient.post(`${combatantPath(campaignId, id)}/put-out`);
    } finally {
      await get().refreshFight(campaignId);
    }
  },

  changeHazard: async (campaignId, id, hazard, end = false) => {
    try {
      return await apiClient.post<HazardResult>(end ? '/api/game/hazard/end' : '/api/game/hazard', { campaign_id: campaignId, combatant_id: id, ...hazard });
    } finally {
      await get().refreshFight(campaignId);
    }
  },

  damageNpc: async (campaignId, id, hit) => {
    try {
      return await apiClient.post<CombatResult>(
        `${combatantPath(campaignId, id)}/damage`, npcDamageBody(hit.amount, hit.target, hit.attackKind),
      );
    } finally {
      if (!isOtherCampaign(campaignId)) await get().fetchEncounter(campaignId);
    }
  },

  healNpc: async (campaignId, id, amount) => {
    const c = get().combatants.find((n) => n.id === id);
    if (!c) return false;
    return get().patchCombatant(campaignId, id, { hp_current: Math.max(0, Math.min(c.hp.max, c.hp.current + amount)) });
  },

  nextTurn: async (campaignId) => {
    const view = get().encounter;
    if (!view) return;
    const [turn, before] = [turnKey(view), get().status];
    try {
      const { encounter } = await apiClient.post<{ encounter: EncounterView | null }>(
        `${encounterPath(campaignId)}/next-turn`,
        { expected_active_id: view.active_combatant_id, expected_version: view.turn_version },
      );
      show(campaignId, encounter);
      await follow(campaignId);
      const after = get().status; // #535: fire, or an injury on the move, or something that went off, hurt when the Turn ended; no answer says so
      if (before?.stabilized && after && !after.stabilized && after.hp.current < before.hp.current) {
        get().addLogEntry(`After the end of the Turn: HP ${before.hp.current} → ${after.hp.current}, ${STABILIZATION_LOST}`, campaignId, undefined, view.id, turn);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && (err.message === TURN_ERRORS.TURN_CHANGED || err.message === ENEMY_TURN_ERRORS.OPEN)) {
        await get().fetchEncounter(campaignId); // a reaction that waits (#788) shows its question
        return;
      }
      fail(campaignId, err, 'Failed to end the turn');
    }
  },

  startCombat: async (campaignId) => {
    if (get().encounter) {
      await get().endEncounter(campaignId);
      // the end failed (`error` set): keep the current encounter; or the player left: touch nothing of the other campaign
      if (get().encounter || isOtherCampaign(campaignId)) return;
    }
    clearLog();
    await get().startEncounter(campaignId);
  },
  endCombat: async (campaignId) => {
    await get().endEncounter(campaignId);
    if (get().encounter || isOtherCampaign(campaignId)) return;
    clearLog();
  },
  clearError: () => set({ error: null }),
  };
});

/** Initiative is rolled and it is not the character's Turn (#562: in combat the NET Actions are that Turn). */
export function runnerWaits({ encounter: e }: { encounter: EncounterView | null }): boolean {
  return !!e && e.round !== null && e.combatants.find((c) => c.id === e.active_combatant_id)?.kind !== 'player';
}

// Another tab wrote a line of the same fight: take it over, or this one's next line would write over it
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    const { logFor } = useCombatStore.getState();
    if (e.key === LOG_KEY && logFor !== null) useCombatStore.setState({ combatLog: readLog(logFor) });
  });
}

onCampaignChange(() => {
  useCombatStore.setState({
    status: null, statusFor: null, last: null, combatLog: [], logFor: null, actorId: '', targetId: '', encounter: null, combatants: [], loading: false, error: null,
  });
});
