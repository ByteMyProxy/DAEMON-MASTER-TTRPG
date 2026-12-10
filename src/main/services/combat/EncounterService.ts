/**
 * #272 (plan .omc/02_plans/resolved/issue-272.md Phase 2): the encounter entity (`encounters`, `encounter_combatants`,
 * schema v42). One active encounter per campaign; its player row holds no stats/HP/armor (it resolves live from the
 * world-state character), NPC rows hold their own.
 *
 * Every method is synchronous (better-sqlite3), so CombatService can call them from inside its atomic units and the
 * test-only `beforeUnit` hook can flip state through this service without an `await`. `withNpcTarget` runs one
 * `db.transaction`; a `db.transaction` opened inside it (e.g. by `patch` or `end` from that hook) becomes a savepoint
 * of the outer transaction (better-sqlite3 nesting), so it commits or rolls back with it.
 *
 * Every combatant query is scoped by campaign through `encounters.campaign_id` and the active status; NPC-column
 * writes carry `AND kind = 'npc'`. Errors are fixed text; Ajv text and row data are never echoed.
 */
import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import type { DatabaseService } from '../database/sqlite.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors.js';
import { parseJsonObject, ownValue } from '../../../shared/utils/rawObject.js';
import { stripInvisible, capCodePoints } from '../../../shared/utils/displayText.js';
import {
  COMBATANT_LIMITS, DODGE_MIN_REF, ENCOUNTER_ERRORS, cleanCombatantSkills, cleanCombatantStats,
} from '../../../shared/combat/combatants.js';
import { validateNewCombatant, validatePatchCombatant } from '../../../shared/schemas/encounter.js';
import type { CombatantInput } from '../../../shared/schemas/encounter.js';
import type { CombatantArmor, CombatantView, EncounterView } from '../../../shared/types/combat.js';
import type { ActiveCriticalInjury } from '../../../shared/types/character.js';

/** Ended encounters kept per campaign; older ones are deleted (cascade) when a new encounter starts. */
const ENDED_KEEP = 20;
const MAX_STORED_INJURIES = 22;
const MAX_RUNNING_PENALTY = 50;
const INVALID = 'Invalid combatant';

interface CombatantRow {
  id: string;
  encounter_id: string;
  kind: string;
  name: string;
  npc_id: string | null;
  stats: string | null;
  skills: string | null;
  hp_current: unknown;
  hp_max: unknown;
  armor: string | null;
  critical_injuries: string | null;
  death_save_penalty: unknown;
  defeated: unknown;
  sort: number;
}

/** The hit columns `withNpcTarget`'s callback may write (values clamped again on write). */
export interface NpcHitUpdate {
  hp_current: number;
  armor: CombatantArmor;
  critical_injuries: ActiveCriticalInjury[];
  death_save_penalty: number;
}

const isIntIn = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

const clampInt = (v: unknown, lo: number, hi: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.floor(v))) : lo;

const now = (): string => new Date().toISOString();

/** Cleaned display name: NFKC, invisible characters removed, trimmed, capped at 100 code points. '' when nothing is left. */
function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return capCodePoints(stripInvisible(raw).trim(), COMBATANT_LIMITS.name).trim();
}

const ZERO_SP = () => ({ current: 0, max: 0 });

function readSp(raw: unknown): { current: number; max: number } {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return ZERO_SP();
  const current = ownValue(raw, 'current');
  const max = ownValue(raw, 'max');
  const [lo, hi] = COMBATANT_LIMITS.sp;
  return isIntIn(max, lo, hi) && isIntIn(current, lo, max) ? { current, max } : ZERO_SP();
}

/** Stored armor re-checked per location: integers 0-50 with current <= max, anything else 0/0. */
function readArmor(json: unknown): CombatantArmor {
  const o = parseJsonObject(json);
  return { head: readSp(ownValue(o, 'head')), body: readSp(ownValue(o, 'body')) };
}

/** Stored injuries: objects only (as CombatService.getInjuries), at most 22. */
function readInjuries(json: unknown): ActiveCriticalInjury[] {
  if (typeof json !== 'string') return [];
  let v: unknown;
  try { v = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(v)) return [];
  return v.filter((i) => i !== null && typeof i === 'object' && !Array.isArray(i)).slice(0, MAX_STORED_INJURIES) as ActiveCriticalInjury[];
}

/** HP re-checked on read: `hp_max` must be an integer 1-200 and `hp_current` an integer, clamped to 0..max; else null. */
function readHp(row: CombatantRow): { current: number; max: number } | null {
  const [lo, hi] = COMBATANT_LIMITS.hpMax;
  if (!isIntIn(row.hp_max, lo, hi)) return null;
  if (typeof row.hp_current !== 'number' || !Number.isInteger(row.hp_current)) return null;
  return { current: Math.min(row.hp_max, Math.max(0, row.hp_current)), max: row.hp_max };
}

function toView(row: CombatantRow): CombatantView {
  const stats = cleanCombatantStats(parseJsonObject(row.stats));
  const ref = stats.REF;
  return {
    id: row.id,
    kind: row.kind === 'player' ? 'player' : 'npc',
    name: row.name,
    npc_id: typeof row.npc_id === 'string' ? row.npc_id : null,
    sort: row.sort,
    hp: readHp(row),
    armor: readArmor(row.armor),
    stats,
    skills: cleanCombatantSkills(parseJsonObject(row.skills)),
    critical_injuries: readInjuries(row.critical_injuries),
    death_save_penalty: clampInt(row.death_save_penalty, 0, MAX_RUNNING_PENALTY),
    defeated: row.defeated === 1,
    can_dodge: ref !== undefined && ref >= DODGE_MIN_REF,
  };
}

/** A plain JSON copy of a validated map (own keys only, through an `Object.create(null)` map). */
function mapJson(map: Record<string, number> | undefined): string {
  const out = Object.create(null) as Record<string, number>;
  if (map) for (const k of Object.keys(map)) out[k] = map[k];
  return JSON.stringify(out);
}

/** Armor of a row after an input: input locations replace stored ones; each current <= max, else 400. */
function mergeArmor(stored: CombatantArmor, input: CombatantInput['armor']): CombatantArmor {
  const merged: CombatantArmor = { head: input?.head ?? stored.head, body: input?.body ?? stored.body };
  for (const loc of ['head', 'body'] as const) {
    if (merged[loc].current > merged[loc].max) throw new ValidationError(INVALID);
  }
  return { head: { current: merged.head.current, max: merged.head.max }, body: { current: merged.body.current, max: merged.body.max } };
}

const COMBATANT_COLUMNS = `c.id, c.encounter_id, c.kind, c.name, c.npc_id, c.stats, c.skills, c.hp_current, c.hp_max, c.armor,
  c.critical_injuries, c.death_save_penalty, c.defeated, c.sort`;

export class EncounterService {
  private readonly db: Database.Database;

  constructor(db: DatabaseService) {
    this.db = db.getDatabase();
  }

  private activeEncounterId(campaignId: string): string | null {
    const row = this.db.prepare("SELECT id FROM encounters WHERE campaign_id = ? AND status = 'active'").get(campaignId) as
      { id: string } | undefined;
    return row ? row.id : null;
  }

  private requireActiveEncounterId(campaignId: string): string {
    const id = this.activeEncounterId(campaignId);
    if (id === null) throw new NotFoundError('Encounter');
    return id;
  }

  /** A combatant of the campaign's active encounter (any id: the join on campaign and status scopes it). */
  private combatantRow(campaignId: string, encounterId: string, id: string): CombatantRow | undefined {
    return this.db.prepare(`SELECT ${COMBATANT_COLUMNS} FROM encounter_combatants c
      JOIN encounters e ON e.id = c.encounter_id AND e.campaign_id = ? AND e.status = 'active'
      WHERE c.id = ? AND c.encounter_id = ?`).get(campaignId, id, encounterId) as CombatantRow | undefined;
  }

  private requireCombatantRow(campaignId: string, id: string): CombatantRow {
    const encounterId = this.activeEncounterId(campaignId);
    const row = encounterId === null ? undefined : this.combatantRow(campaignId, encounterId, id);
    if (!row) throw new NotFoundError('Combatant');
    return row;
  }

  /** The campaign's active encounter with its combatants (insertion order), or null. */
  getActive(campaignId: string): EncounterView | null {
    const encounterId = this.activeEncounterId(campaignId);
    if (encounterId === null) return null;
    const rows = this.db.prepare(`SELECT ${COMBATANT_COLUMNS} FROM encounter_combatants c
      JOIN encounters e ON e.id = c.encounter_id AND e.campaign_id = ? AND e.status = 'active'
      WHERE c.encounter_id = ? ORDER BY c.sort, c.id`).all(campaignId, encounterId) as CombatantRow[];
    return { id: encounterId, campaign_id: campaignId, combatants: rows.map(toView) };
  }

  /** 404 `Encounter` unless `encounterId` is this campaign's active encounter (an ended or foreign one included). */
  requireActive(campaignId: string, encounterId: string): void {
    if (!this.db.prepare("SELECT 1 FROM encounters WHERE id = ? AND campaign_id = ? AND status = 'active'").get(encounterId, campaignId)) {
      throw new NotFoundError('Encounter');
    }
  }

  getCombatant(campaignId: string, encounterId: string, id: string): CombatantView {
    const row = this.combatantRow(campaignId, encounterId, id);
    if (!row) throw new NotFoundError('Combatant');
    return toView(row);
  }

  /**
   * The campaign's active encounter, or a new one with one player row. In the same transaction, this campaign's ended
   * encounters beyond the newest 20 (`updated_at DESC, id DESC`) are deleted (their combatants cascade).
   */
  start(campaignId: string, playerName: unknown): { created: boolean; encounter: EncounterView } {
    const created = this.db.transaction((): boolean => {
      if (!this.db.prepare('SELECT 1 FROM campaigns WHERE id = ?').get(campaignId)) throw new NotFoundError('Campaign');
      if (this.activeEncounterId(campaignId) !== null) return false;
      this.db.prepare(`DELETE FROM encounters WHERE campaign_id = ? AND status = 'ended' AND id NOT IN (
        SELECT id FROM encounters WHERE campaign_id = ? AND status = 'ended' ORDER BY updated_at DESC, id DESC LIMIT ?)`)
        .run(campaignId, campaignId, ENDED_KEEP);
      const encounterId = randomUUID();
      const at = now();
      this.db.prepare("INSERT INTO encounters (id, campaign_id, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)")
        .run(encounterId, campaignId, at, at);
      this.db.prepare(`INSERT INTO encounter_combatants (id, encounter_id, kind, name, sort, created_at)
        VALUES (?, ?, 'player', ?, 0, ?)`).run(randomUUID(), encounterId, cleanName(playerName) || 'Player', at);
      return true;
    })();
    return { created, encounter: this.getActive(campaignId) as EncounterView };
  }

  end(campaignId: string): void {
    const result = this.db.prepare("UPDATE encounters SET status = 'ended', updated_at = ? WHERE campaign_id = ? AND status = 'active'")
      .run(now(), campaignId);
    if (result.changes === 0) throw new NotFoundError('Encounter');
  }

  addNpc(campaignId: string, input: unknown): CombatantView {
    if (!validateNewCombatant(input)) throw new ValidationError(INVALID);
    const name = cleanName(input.name);
    if (!name) throw new ValidationError(INVALID);
    let hpCurrent: number | null = null;
    let hpMax: number | null = null;
    if (input.hp_max !== undefined) {
      hpMax = input.hp_max;
      hpCurrent = input.hp_current ?? hpMax;
      if (hpCurrent > hpMax) throw new ValidationError(INVALID);
    } else if (input.hp_current !== undefined) {
      throw new ValidationError(INVALID);
    }
    const armor = mergeArmor({ head: ZERO_SP(), body: ZERO_SP() }, input.armor);

    const id = randomUUID();
    const encounterId = this.db.transaction((): string => {
      const encId = this.requireActiveEncounterId(campaignId);
      if (input.npc_id !== undefined
        && !this.db.prepare('SELECT 1 FROM npcs WHERE id = ? AND campaign_id = ?').get(input.npc_id, campaignId)) {
        throw new NotFoundError('NPC');
      }
      const { n, top } = this.db.prepare('SELECT COUNT(*) AS n, MAX(sort) AS top FROM encounter_combatants WHERE encounter_id = ?')
        .get(encId) as { n: number; top: number | null };
      if (n >= COMBATANT_LIMITS.combatants) throw new ConflictError(ENCOUNTER_ERRORS.ENCOUNTER_FULL);
      this.db.prepare(`INSERT INTO encounter_combatants (id, encounter_id, kind, name, npc_id, stats, skills, hp_current, hp_max,
        armor, critical_injuries, death_save_penalty, defeated, sort, created_at)
        VALUES (?, ?, 'npc', ?, ?, ?, ?, ?, ?, ?, '[]', 0, 0, ?, ?)`).run(
        id, encId, name, input.npc_id ?? null, mapJson(input.stats), mapJson(input.skills), hpCurrent, hpMax,
        JSON.stringify(armor), (top ?? 0) + 1, now());
      return encId;
    })();
    return this.getCombatant(campaignId, encounterId, id);
  }

  /**
   * Edit a combatant of the active encounter. The player row accepts only `defeated` (409 PLAYER_LOCKED otherwise).
   * NPC cross-checks (hp_current <= hp_max, armor current <= max) run on the merged row, in the UPDATE's transaction.
   */
  patch(campaignId: string, id: string, input: unknown): CombatantView {
    if (!validatePatchCombatant(input)) throw new ValidationError(INVALID);
    const encounterId = this.db.transaction((): string => {
      const row = this.requireCombatantRow(campaignId, id);
      if (row.kind === 'player') {
        if (Object.keys(input).some((k) => k !== 'defeated')) throw new ConflictError(ENCOUNTER_ERRORS.PLAYER_LOCKED);
        this.db.prepare("UPDATE encounter_combatants SET defeated = ? WHERE id = ? AND encounter_id = ? AND kind = 'player'")
          .run(input.defeated ? 1 : 0, row.id, row.encounter_id);
        return row.encounter_id;
      }

      // Fixed column names only; values are bound.
      const set: string[] = [];
      const values: unknown[] = [];
      if (input.name !== undefined) {
        const name = cleanName(input.name);
        if (!name) throw new ValidationError(INVALID);
        set.push('name = ?'); values.push(name);
      }
      if (input.stats !== undefined) { set.push('stats = ?'); values.push(mapJson(input.stats)); }
      if (input.skills !== undefined) { set.push('skills = ?'); values.push(mapJson(input.skills)); }
      if (input.hp_current !== undefined || input.hp_max !== undefined) {
        const stored = readHp(row);
        const hpMax = input.hp_max ?? stored?.max;
        if (hpMax === undefined) throw new ValidationError(INVALID);
        const hpCurrent = input.hp_current ?? stored?.current ?? hpMax;
        if (hpCurrent > hpMax) throw new ValidationError(INVALID);
        set.push('hp_current = ?', 'hp_max = ?'); values.push(hpCurrent, hpMax);
      }
      if (input.armor !== undefined) {
        set.push('armor = ?'); values.push(JSON.stringify(mergeArmor(readArmor(row.armor), input.armor)));
      }
      if (input.defeated !== undefined) { set.push('defeated = ?'); values.push(input.defeated ? 1 : 0); }
      this.db.prepare(`UPDATE encounter_combatants SET ${set.join(', ')} WHERE id = ? AND encounter_id = ? AND kind = 'npc'`)
        .run(...values, row.id, row.encounter_id);
      return row.encounter_id;
    })();
    return this.getCombatant(campaignId, encounterId, id);
  }

  /** Remove an NPC combatant of the active encounter; the player row cannot be removed (409 PLAYER_LOCKED). */
  remove(campaignId: string, id: string): void {
    this.db.transaction(() => {
      const row = this.requireCombatantRow(campaignId, id);
      if (row.kind === 'player') throw new ConflictError(ENCOUNTER_ERRORS.PLAYER_LOCKED);
      this.db.prepare("DELETE FROM encounter_combatants WHERE id = ? AND encounter_id = ? AND kind = 'npc'").run(row.id, row.encounter_id);
    })();
  }

  /**
   * One synchronous transaction for a hit on an NPC: re-read the encounter (active, this campaign; else 404 Encounter)
   * and the NPC row (else 404 Combatant), call `fn` (synchronous) with the fresh view, write `update` when given.
   * A throw inside `fn` rolls the transaction back. Defeated checks are the caller's (CombatService), inside `fn`.
   * `before` (CombatService's test-only `beforeUnit` hook) runs as the first statement inside the transaction, before
   * the re-read; a `db.transaction` it opens through this service is a savepoint of this one.
   */
  withNpcTarget<T>(
    campaignId: string, encounterId: string, combatantId: string,
    fn: (target: CombatantView) => { result: T; update?: NpcHitUpdate },
    before?: () => void,
  ): T {
    return this.db.transaction((): T => {
      before?.();
      this.requireActive(campaignId, encounterId);
      const row = this.combatantRow(campaignId, encounterId, combatantId);
      if (!row || row.kind !== 'npc') throw new NotFoundError('Combatant');
      const target = toView(row);
      const { result, update } = fn(target);
      if (update) {
        const max = target.hp?.max ?? 0;
        const armor = { head: readSp(update.armor.head), body: readSp(update.armor.body) };
        this.db.prepare(`UPDATE encounter_combatants SET hp_current = ?, armor = ?, critical_injuries = ?, death_save_penalty = ?
          WHERE id = ? AND encounter_id = ? AND kind = 'npc'`).run(
          clampInt(update.hp_current, 0, max), JSON.stringify(armor),
          JSON.stringify(update.critical_injuries.slice(0, MAX_STORED_INJURIES)),
          clampInt(update.death_save_penalty, 0, MAX_RUNNING_PENALTY), row.id, row.encounter_id);
      }
      return result;
    })();
  }
}
