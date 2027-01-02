import { ensurePatronHold } from '../character/patronHold.js';
import { readGrapples } from '../../../shared/combat/grapple.js';
import { readAmbush, without } from '../../../shared/combat/ambush.js';
import { readTurnLog, withoutCombatant } from '../../../shared/combat/specialMoves.js';
import { readBlast } from '../../../shared/combat/blast.js';
import { FacedownStore } from '../combat/FacedownStore.js';
import { v4 as uuidv4 } from 'uuid';
import path from 'path';
import fs from 'fs/promises';
import { DatabaseService } from '../database/sqlite.js';
import { writeJsonAtomic, validatePath, readJson, updateJson } from '../../utils/json.js';
import { ValidationError, NotFoundError } from '../../../shared/errors.js';
import { readGameTime } from '../../../shared/rules/calendar.js';
import { withoutMonths } from '../../../shared/rules/settlement.js';
import { TABLE_ERRORS, isCampaignTone, readEntries, storedEntries } from '../../../shared/rules/tableRules.js';
import type { Campaign, CreateCampaignInput, CampaignMetadata, UpdateCampaignInput } from '../../../shared/types/campaign.js';
import type { WorldState } from '../../../shared/types/session.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';
import DOMPurify from 'isomorphic-dompurify';
import type { InventoryService } from '../inventory/InventoryService.js';
import { getDataDir } from '../../utils/dataDir.js';
import { mirrorHumanity, mirrorVitals, overlayAuthoritativeCharacterFields } from '../../utils/characterOverlay.js';
import { parseJsonObject } from '../../../shared/utils/rawObject.js';

/**
 * What belongs to the character that leaves: their run (#566: its hits take programs away), their old loadout, the Meat Action
 * of their Turn, their Speedware's cooldown, and the Defenses they countered (their Agent, not the next character's, controls those).
 */
function dropCharacterState(state: WorldState): void {
  delete state.netrun_state;
  delete state.cyberdeck_loadout;
  delete state.meat_turn_key;
  delete state.speedware;
  delete state.therapy_done;
  delete state.care_done; // #534
  delete state.falls_done; // #538
  delete state.rams_done; // #591
  delete state.vehicles_done; // #593
  delete state.doses_done; // #539
  // #557: a message costs Humanity once, whoever plays; the GM is not told the old character's loss again
  if (state.trauma_done) state.trauma_done = { message_id: state.trauma_done.message_id, at: state.trauma_done.at };
  if (state.harvest) delete state.harvest.offered; // #558: that body stays looted, the GM is not told of it again
  delete state.bodysculpt_done;
  delete state.hospital; // #623
  delete state.night_market; // #121: the old character got in; the message stays used
  delete state.street_encounter; // #638
  delete state.current_location; // #636: the next character does not stand where this one stood
  if (state.defenses) state.defenses = state.defenses.map(({ countered: _countered, ...d }) => d);
}

/** #584: nor does the next character stand on the trap the last one stepped on, or in the sights of a Defense that had them. */
function leaveDefenses(state: WorldState, player: string): void {
  state.defenses = state.defenses?.map((d) => {
    const { on, targets, aim, triggered, ...rest } = d;
    const [standing, named] = [on?.filter((o) => o.id !== player), targets?.filter((t) => t !== player)];
    const nobodyLeft = Boolean(on?.length || targets?.length) && !standing?.length && !named?.length;
    return {
      ...rest, ...(standing?.length ? { on: standing } : {}), ...(named?.length ? { targets: named } : {}),
      ...(aim && aim.target !== player ? { aim } : {}), ...(triggered && !nobodyLeft ? { triggered } : {}),
    };
  });
}

export class CampaignManager {
  private db: DatabaseService;
  private dataDir: string;
  private inventoryService?: InventoryService;
  private static readonly DEFAULT_WORLD_STATE: WorldState = {
    character: null,
    npcs: [],
    locations: [],
    facts: [],
    reputation: { base: 0, faction_modifiers: {} },
    corpo_heat: { level: 0, decay: 0.1, sources: [] },
  };

  constructor(db: DatabaseService, dataDir: string = getDataDir(), inventoryService?: InventoryService) {
    this.db = db;
    this.dataDir = dataDir;
    this.inventoryService = inventoryService;
  }

  /**
   * #519: whoever plays now has not used their Action of this Round; that goes with `meat_turn_key`. Nor did anybody keep them down (#523),
   * hold them or knock them out, or take anything out of a hand (#526): it lies on the ground. Nobody has hit or dodged them (#527), and
   * who was defeated was somebody else.
   */
  private freshRow(campaignId: string, state: WorldState): void {
    const db = this.db.getDatabase();
    db.prepare('DELETE FROM turn_undo WHERE campaign_id = ?').run(campaignId); // #789: that Turn was somebody else's
    new FacedownStore(db).forgetCharacter(campaignId); // #626
    db.prepare('UPDATE npcs SET fan = 0 WHERE campaign_id = ? AND fan = 1').run(campaignId); // #504: they were fans of somebody else
    const players = db.prepare("SELECT c.id FROM encounter_combatants c JOIN encounters e ON e.id = c.encounter_id WHERE e.campaign_id = ? AND e.status = 'active' AND c.kind = 'player'").all(campaignId) as { id: string }[];
    for (const { id } of players) leaveDefenses(state, id);
    // #589: a place in the queue stays, or somebody would lose a Turn or have two
    db.prepare("UPDATE encounter_combatants SET turn_action = NULL, take_cover = 0, conditions = CASE WHEN json_valid(conditions) AND json_type(conditions, '$.on_top') = 'object' THEN json_object('on_top', json_extract(conditions, '$.on_top')) END, turn_log = NULL, defeated = 0 WHERE kind = 'player' AND encounter_id IN (SELECT id FROM encounters WHERE campaign_id = ?)").run(campaignId);
    // #589, #590: the vehicles were the other character's: off the board with them, and nobody is in one or drives it
    const owned = "json_valid(conditions) AND json_type(conditions, '$.vehicle.item') IS NOT NULL AND encounter_id IN (SELECT id FROM encounters WHERE campaign_id = ?)";
    for (const { id } of db.prepare(`SELECT id FROM encounter_combatants WHERE ${owned}`).all(campaignId) as { id: string }[]) leaveDefenses(state, id);
    db.prepare(`DELETE FROM encounter_combatants WHERE ${owned}`).run(campaignId);
    for (const [key, names] of [['$.driving', '$.driving.item'], ['$.aboard', '$.aboard']]) {
      db.prepare(`UPDATE encounter_combatants SET conditions = json_remove(conditions, ?) WHERE json_valid(conditions) AND json_type(conditions, ?) IS NOT NULL
        AND json_extract(conditions, ?) NOT IN (SELECT id FROM encounter_combatants) AND encounter_id IN (SELECT id FROM encounters WHERE campaign_id = ?)`).run(key, key, names, campaignId);
    }
    db.prepare('UPDATE encounters SET trauma_team = NULL WHERE campaign_id = ?').run(campaignId); // #542: they came for somebody else
    // #787: an attack that waits for a reaction was made at whoever was there before. The NPC still has their Action.
    db.prepare("UPDATE encounters SET enemy_turn = NULL WHERE campaign_id = ? AND json_valid(enemy_turn) AND json_extract(enemy_turn, '$.step') = 'reaction'").run(campaignId);
    const ambushes = db.prepare("SELECT e.id, e.ambush, e.blast, c.id AS player FROM encounters e JOIN encounter_combatants c ON c.encounter_id = e.id AND c.kind = 'player' WHERE e.campaign_id = ? AND e.ambush IS NOT NULL")
      .all(campaignId) as { id: string; ambush: string; blast: string | null; player: string }[];
    for (const { id, ambush, blast, player } of ambushes) { // #528: whoever comes in was on no side of it, and sees a blast that waits
      const [sides, waiting] = [readAmbush(ambush), readBlast(blast)];
      db.prepare('UPDATE encounters SET ambush = ?, blast = ? WHERE id = ?')
        .run(sides && JSON.stringify(without(sides, player)), waiting && JSON.stringify({ ...waiting, unseen: waiting.unseen?.filter((v) => v !== player) }), id);
    }
    const logs = db.prepare(`SELECT c.id, c.turn_log, e.round, p.id AS player FROM encounter_combatants c JOIN encounters e ON e.id = c.encounter_id
      JOIN encounter_combatants p ON p.encounter_id = e.id AND p.kind = 'player' WHERE e.campaign_id = ? AND c.kind = 'npc' AND c.turn_log IS NOT NULL AND e.round IS NOT NULL`)
      .all(campaignId) as { id: string; turn_log: string; round: number; player: string }[];
    for (const { id, turn_log, round, player } of logs) {
      db.prepare('UPDATE encounter_combatants SET turn_log = ? WHERE id = ?').run(JSON.stringify(withoutCombatant(readTurnLog(turn_log, round), player)), id);
    }
    const held = db.prepare("SELECT e.id, e.grapples, c.id AS player FROM encounters e JOIN encounter_combatants c ON c.encounter_id = e.id AND c.kind = 'player' WHERE e.campaign_id = ? AND e.grapples IS NOT NULL")
      .all(campaignId) as { id: string; grapples: string; player: string }[];
    for (const { id, grapples, player } of held) {
      const left = readGrapples(grapples).filter((g) => g.attacker !== player && g.defender !== player);
      db.prepare('UPDATE encounters SET grapples = ? WHERE id = ?').run(left.length > 0 ? JSON.stringify(left) : null, id);
    }
    for (const [column, at] of [['weapons', '$.ranged.taken_by'], ['weapons', '$.melee.taken_by'], ['shield', '$.taken_by']]) {
      db.prepare(`UPDATE encounter_combatants SET ${column} = json_remove(${column}, '${at}') WHERE kind = 'npc'
        AND CASE WHEN json_valid(${column}) THEN json_extract(${column}, '${at}') END = (SELECT p.id FROM encounter_combatants p WHERE p.encounter_id = encounter_combatants.encounter_id AND p.kind = 'player')
        AND encounter_id IN (SELECT id FROM encounters WHERE campaign_id = ?)`).run(campaignId);
    }
  }

  private validateCampaignName(name: string): void {
    const trimmed = name?.trim();
    if (!trimmed || trimmed.length < 1 || trimmed.length > 100) {
      throw new ValidationError('Campaign name must be 1-100 characters');
    }
    if (name.includes('/') || name.includes('\\') || name.includes('..') || name.includes('\0')) {
      throw new ValidationError('Campaign name contains invalid characters');
    }
  }

  /** #643 */
  private entries(raw: unknown): string[] {
    const list = readEntries(raw);
    if (!list) throw new ValidationError(TABLE_ERRORS.ENTRIES);
    return list;
  }

  async create(input: CreateCampaignInput): Promise<Campaign> {
    this.validateCampaignName(input.name);

    if (input.character_name) {
      this.validateCampaignName(input.character_name);
    }

    if (!isCampaignTone(input.tone)) {
      throw new ValidationError('Invalid tone value');
    }

    const campaign: Campaign = {
      id: uuidv4(),
      name: input.name,
      created_at: new Date().toISOString(),
      last_played: null,
      session_count: 0,
      character_name: input.character_name || null,
      tone: input.tone,
      corpo_heat_decay: 0.1,
      reputation_base: 0,
      lines: this.entries(input.lines ?? []),
      veils: this.entries(input.veils ?? []),
    };

    const stmt = this.db.getDatabase().prepare(`
      INSERT INTO campaigns (
        id, name, created_at, last_played, session_count,
        character_name, tone, corpo_heat_decay, reputation_base, lines, veils
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      campaign.id,
      campaign.name,
      campaign.created_at,
      campaign.last_played,
      campaign.session_count,
      campaign.character_name,
      campaign.tone,
      campaign.corpo_heat_decay,
      campaign.reputation_base,
      JSON.stringify(campaign.lines),
      JSON.stringify(campaign.veils)
    );

    // Create campaign directory structure
    const campaignDir = path.join(this.dataDir, 'campaigns', campaign.id);
    await fs.mkdir(campaignDir, { recursive: true });
    await fs.mkdir(path.join(campaignDir, 'saves'), { recursive: true });

    // Initialize world state
    const emptyState: WorldState = {
      character: null,
      npcs: [],
      locations: [],
      facts: [],
      reputation: { base: 0, faction_modifiers: {} },
      corpo_heat: { level: 0, decay: 0.1, sources: [] }
    };

    await writeJsonAtomic(
      path.join(campaignDir, 'world-state.json'),
      emptyState,
      this.dataDir
    );

    await writeJsonAtomic(
      path.join(campaignDir, 'session-log.json'),
      { entries: [] },
      this.dataDir
    );

    return campaign;
  }

  async list(): Promise<CampaignMetadata[]> {
    const stmt = this.db.getDatabase().prepare(`
      SELECT id, name, session_count, last_played, tone, character_name
      FROM campaigns
      ORDER BY last_played DESC NULLS FIRST, created_at DESC
    `);
    return stmt.all() as CampaignMetadata[];
  }

  async get(id: string): Promise<Campaign | null> {
    const stmt = this.db.getDatabase().prepare(
      'SELECT * FROM campaigns WHERE id = ?'
    );
    const row = stmt.get(id) as (Omit<Campaign, 'lines' | 'veils'> & { lines: string; veils: string }) | undefined;
    return row ? { ...row, lines: storedEntries(row.lines) ?? [], veils: storedEntries(row.veils) ?? [] } : null;
  }

  /** The player changes their lines and veils (#643); a list that is not given stays. */
  async update(id: string, input: UpdateCampaignInput): Promise<Campaign> {
    const lines = input.lines === undefined ? null : JSON.stringify(this.entries(input.lines));
    const veils = input.veils === undefined ? null : JSON.stringify(this.entries(input.veils));
    this.db.getDatabase().prepare('UPDATE campaigns SET lines = COALESCE(?, lines), veils = COALESCE(?, veils) WHERE id = ?').run(lines, veils, id);
    const campaign = await this.get(id);
    if (!campaign) throw new NotFoundError('Campaign');
    return campaign;
  }

  async delete(id: string): Promise<void> {
    // H-2: Validate path before any mutation to prevent traversal
    const campaignDir = path.join(this.dataDir, 'campaigns', id); // nosemgrep: path-join-resolve-traversal -- id is a UUID validated upstream; validatePath() call on next line enforces path confinement
    validatePath(campaignDir, this.dataDir);

    // Delete campaign-scoped character copies before the campaign row.
    // SQLite ALTER TABLE cannot add FK constraints, so this explicit cleanup
    // prevents orphaned rows when the campaign is deleted.
    this.db.getDatabase().prepare('DELETE FROM characters WHERE campaign_id = ?').run(id);

    const stmt = this.db.getDatabase().prepare(
      'DELETE FROM campaigns WHERE id = ?'
    );
    stmt.run(id);

    await fs.rm(campaignDir, { recursive: true, force: true });

    const activePath = path.join(this.dataDir, 'active-campaign.txt');
    try {
      const activeId = await fs.readFile(activePath, 'utf8');
      if (activeId.trim() === id) {
        await fs.rm(activePath);
      }
    } catch {
      // Ignore if file doesn't exist
    }
  }

  async setActive(id: string): Promise<void> {
    const campaign = await this.get(id);
    if (!campaign) {
      throw new NotFoundError('Campaign');
    }
    const activePath = path.join(this.dataDir, 'active-campaign.txt');
    const tmpPath = `${activePath}.tmp.${process.pid}.${Date.now()}`;
    await fs.writeFile(tmpPath, id, 'utf8');
    await fs.rename(tmpPath, activePath);
  }

  async getActive(): Promise<Campaign | null> {
    const activePath = path.join(this.dataDir, 'active-campaign.txt');
    try {
      const id = await fs.readFile(activePath, 'utf8');
      return await this.get(id.trim());
    } catch {
      return null;
    }
  }

  /**
   * Assign a character to a campaign (snapshot copy).
   * This creates a copy of the character in world-state.json and updates campaign metadata.
   * The original library character remains unchanged (snapshot isolation).
   *
   * @param campaignId - UUID of the target campaign
   * @param character - Complete character object from library
   * @param libraryCharacterId - UUID of the originating library character (enables Market tab)
   * @throws Error if path validation fails or file I/O errors
   */
  /** Id of the campaign-scoped character row (inventory owner), or null when the campaign has none. */
  getCampaignCharacterId(campaignId: string): string | null {
    const row = this.db.getDatabase()
      .prepare('SELECT id FROM characters WHERE campaign_id = ?')
      .get(campaignId) as { id: string } | undefined;
    return row?.id ?? null;
  }

  /** The in-game moment (#618, `shared/rules/calendar.ts`). */
  gameTime(campaignId: string): string {
    const row = this.db.getDatabase().prepare('SELECT game_time FROM campaigns WHERE id = ?').get(campaignId) as { game_time: string | null } | undefined;
    return readGameTime(row?.game_time);
  }

  /** Inside the caller's transaction. */
  setGameTime(campaignId: string, time: string): void {
    this.db.getDatabase().prepare('UPDATE campaigns SET game_time = ? WHERE id = ?').run(time, campaignId);
  }

  async assignCharacter(campaignId: string, given: CyberpunkCharacter, libraryCharacterId?: string): Promise<void> {
    const character = withoutMonths(given); // #618
    const wsPath = path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: path-join-resolve-traversal -- campaignId is a UUID validated upstream; validatePath() call below enforces path confinement

    // SECURITY FIX #3: Prevent path traversal attacks
    validatePath(wsPath, this.dataDir);

    // Step 1: Create campaign-scoped character copy in the DB.
    // This row isolates inventory, balance, and transactions from the library character.
    // If a previous campaign copy exists (re-assign), delete it first so the UNIQUE index allows the new insert.
    this.db.getDatabase()
      .prepare('DELETE FROM characters WHERE campaign_id = ?')
      .run(campaignId);

    const campaignCharacterId = uuidv4();
    const now = new Date().toISOString();
    try {
      this.db.getDatabase().prepare(
        `INSERT INTO characters (id, name, role, data, origin, campaign_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`
      ).run(campaignCharacterId, character.name, character.role, JSON.stringify(character), campaignId, now, now);
    } catch (err: unknown) {
      // UNIQUE constraint on (campaign_id) — concurrent request already created the row
      if (err instanceof Error && err.message.includes('SQLITE_CONSTRAINT_UNIQUE')) {
        const existing = this.db.getDatabase()
          .prepare('SELECT id FROM characters WHERE campaign_id = ?')
          .get(campaignId) as { id: string } | undefined;
        if (!existing) throw err;
        return;
      }
      throw err;
    }

    // SECURITY FIX #5: Transaction-style error handling with rollback
    try {
      ensurePatronHold(this.db.getDatabase(), campaignCharacterId, libraryCharacterId); // #641
      // Step 2: Clone inventory from library character to campaign copy.
      if (libraryCharacterId && this.inventoryService) {
        this.inventoryService.cloneInventory(libraryCharacterId, campaignCharacterId);
      }

      // Step 3: Update world-state.json atomically (single callback — no partial-write window)
      await updateJson<WorldState>(
        wsPath,
        (state) => {
          state.character = character;
          for (const key of ['dead', 'unconscious'] as const) delete state.character[key]; // #531: only what happens in play sets them
          dropCharacterState(state);
          this.freshRow(campaignId, state);
          return state;
        },
        CampaignManager.DEFAULT_WORLD_STATE,
        this.dataDir
      );

      // Step 4: Write source_character_id to the campaign character row in DB
      if (libraryCharacterId) {
        this.db.getDatabase()
          .prepare('UPDATE characters SET source_character_id = ? WHERE id = ?')
          .run(libraryCharacterId, campaignCharacterId);
      }

      // Step 5: Synchronize campaign.character_name with world-state.json
      // Defense-in-depth: DOMPurify strips HTML tags from name before storage.
      // The parameterized query below already prevents SQL injection; this guards
      // against stored XSS if the name is later rendered as HTML.
      const sanitizedName = DOMPurify.sanitize(character.name, {
        ALLOWED_TAGS: [],
        ALLOWED_ATTR: []
      });

      const campaign = await this.get(campaignId);
      if (campaign) {
        const stmt = this.db.getDatabase().prepare(
          'UPDATE campaigns SET character_name = ? WHERE id = ?'
        );
        stmt.run(sanitizedName, campaignId);
      }
    } catch (err) {
      // Rollback: Clear character from world-state.json and best-effort delete campaign row
      try {
        await updateJson<WorldState>(
          wsPath,
          (state) => {
            state.character = null;
            dropCharacterState(state);
            return state;
          },
          CampaignManager.DEFAULT_WORLD_STATE,
          this.dataDir
        );
        console.warn(`Rolled back character assignment for campaign ${campaignId} after error`);
      } catch (rollbackErr) {
        console.error('Rollback failed after assignment error', {
          campaignId,
          originalError: err,
          rollbackError: rollbackErr
        });
      }
      // Best-effort cleanup of the campaign character row
      try {
        this.db.getDatabase()
          .prepare('DELETE FROM characters WHERE id = ? AND campaign_id = ?')
          .run(campaignCharacterId, campaignId);
      } catch { /* ignore cleanup errors */ }
      throw err;
    }
  }

  /**
   * Unassign a character from a campaign.
   * Sets world-state.json character to null and clears campaigns.character_name.
   *
   * @param campaignId - UUID of the target campaign
   * @throws NotFoundError if campaign doesn't exist
   * @throws Error if path validation fails or file I/O errors
   */
  async unassignCharacter(campaignId: string): Promise<void> {
    const wsPath = path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: path-join-resolve-traversal -- campaignId is a UUID validated upstream; validatePath() call below enforces path confinement

    // SECURITY: Prevent path traversal attacks
    validatePath(wsPath, this.dataDir);

    // Verify campaign exists and capture current state for rollback
    const campaign = await this.get(campaignId);
    if (!campaign) throw new NotFoundError('Campaign');

    try {
      // Step 1: Set character to null in world-state.json; the character's netrun goes too (#566)
      await updateJson<WorldState>(
        wsPath,
        (state) => {
          state.character = null;
          dropCharacterState(state);
          this.freshRow(campaignId, state);
          return state;
        },
        CampaignManager.DEFAULT_WORLD_STATE,
        this.dataDir
      );

      // Step 2: Delete the campaign-scoped character copy from the DB (WHERE double predicate).
      // Inventory/transactions cascade via the character_id FK on those tables.
      this.db.getDatabase()
        .prepare('DELETE FROM characters WHERE campaign_id = ?')
        .run(campaignId);

      // Step 3: Clear character_name in campaigns table
      const stmt = this.db.getDatabase().prepare(
        'UPDATE campaigns SET character_name = NULL WHERE id = ?'
      );
      stmt.run(campaignId);
    } catch (err) {
      // Rollback: Restore character in world-state.json if SQL update failed
      try {
        // Re-read to check if we need to rollback (only if file was already modified)
        const currentState = await readJson<WorldState>(wsPath, CampaignManager.DEFAULT_WORLD_STATE, this.dataDir);
        if (currentState.character === null && campaign.character_name) {
          console.warn(`Unassign partially failed for campaign ${campaignId}, world-state may be inconsistent`);
        }
      } catch (rollbackErr) {
        console.error('Rollback check failed after unassign error', {
          campaignId,
          originalError: err,
          rollbackError: rollbackErr,
        });
      }
      throw err;
    }
  }

  /**
   * Export campaign character as library-ready object.
   * Returns the character from world-state.json without modifying it.
   * Caller is responsible for creating the library entry.
   *
   * @param campaignId - UUID of the source campaign
   * @returns Character object or null if no character assigned
   * @throws Error if path validation fails or file I/O errors
   */
  async exportCharacter(campaignId: string): Promise<CyberpunkCharacter | null> {
    const wsPath = path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: path-join-resolve-traversal -- campaignId is a UUID validated upstream; validatePath() call below enforces path confinement

    // SECURITY FIX #3: Prevent path traversal attacks
    validatePath(wsPath, this.dataDir);

    const state = await readJson<WorldState>(wsPath, CampaignManager.DEFAULT_WORLD_STATE, this.dataDir);
    if (!state.character) return null;
    // #292 (F8): characters.data is authoritative for humanity and the IP fields (same overlay as getCharacterData).
    const row = this.db.getDatabase()
      .prepare('SELECT data FROM characters WHERE campaign_id = ?')
      .get(campaignId) as { data: string } | undefined;
    return row ? overlayAuthoritativeCharacterFields(state.character, row.data) : state.character;
  }

  /**
   * Mirror the campaign character's authoritative Humanity (#292), maximum HP, Death Save and sheet areas (#487) from
   * `characters.data` into world-state.json. Current HP belongs to the world state: only the maximum moves it.
   * Called after the DB commit. The DB is read INSIDE the synchronous updater, i.e. after every earlier queued
   * update of this file, so the file always gets the latest committed value. Invalid or absent -> key removed.
   */
  async mirrorCharacterSheet(campaignId: string): Promise<void> {
    const wsPath = path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: path-join-resolve-traversal -- campaignId comes from the DB-verified characters row; validatePath() below enforces path confinement
    validatePath(wsPath, this.dataDir);
    await updateJson<WorldState>(
      wsPath,
      (state) => {
        const row = this.db.getDatabase()
          .prepare('SELECT data FROM characters WHERE campaign_id = ?')
          .get(campaignId) as { data: string } | undefined;
        if (!state.character || !row) return state;
        const data = parseJsonObject(row.data);
        mirrorHumanity(data, state.character);
        if (data) mirrorVitals(data, state.character);
        return state;
      },
      CampaignManager.DEFAULT_WORLD_STATE,
      this.dataDir
    );
  }

}
