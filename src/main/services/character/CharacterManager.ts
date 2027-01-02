import { ensurePatronHold } from './patronHold.js';
import { v4 as uuidv4 } from 'uuid';
import { DatabaseService } from '../database/sqlite.js';
import { ConflictError, ValidationError, NotFoundError } from '../../../shared/errors.js';
import { validateCharacterData, formatValidationErrors, MAX_CHARACTER_DATA_LENGTH, MAX_CHARACTER_MONEY } from '../../../shared/schemas/character-library.js';
import type { LibraryCharacter, CreateCharacterInput, UpdateCharacterInput, CyberpunkCharacter, CyberpunkRole, CharacterOrigin } from '../../../shared/types/character.js';
import type { InventoryService } from '../inventory/InventoryService.js';
import { isValidHumanity } from '../../../shared/rules/humanity.js';
import { parseJsonObject } from '../../../shared/utils/rawObject.js';
import { AMMO_ERRORS } from '../../../shared/data/ammoUnit.js';
import { creationProblems } from '../../../shared/data/creationRules.js';
import { CREATION_ERRORS } from '../../../shared/schemas/moneyLimits.js';
import { carriedDamage, derivedVitals, shiftHp, type Vitals } from '../../../shared/rules/derived.js';
import { fillLuck } from '../../../shared/rules/luck.js';
import { readLifepath, withoutRoleTables } from '../../../shared/data/lifepath.js';
import { nativeLanguageSkill } from '../../../shared/data/culturalOrigin.js';
import { copyRecovery } from '../../../shared/rules/therapy.js';
import { copyLiving, followRank, readLiving, startingLiving } from '../../../shared/rules/living.js';
import { copyRoleRanks, currentRank, editedRanks, needsStartRank, readRoleRanks, ROLE_RANK_ERRORS, START_RANK, storeRoleRanks, withRank } from '../../../shared/rules/roleRanks.js';
import { AWARENESS_ERRORS, awarenessCosts, awarenessView, copyAwareness, isStored, readSplit, type AwarenessView } from '../../../shared/rules/combatAwareness.js';
import type { RoleAbilityRow } from '../../../shared/types/gamedata.js';
import { withoutMonths } from '../../../shared/rules/settlement.js';
import { copySheetFields, SHEET_ERRORS, SHEET_FIELDS, type SheetPatch } from '../../../shared/data/sheetNotes.js';

/** #658: what a character bought at creation. The inventory rows were seeded from these; a sheet save never changes them. */
const PURCHASE_FIELDS = ['weapons', 'armor', 'cyberware', 'gear', 'fashion'] as const;
/** What a sheet save cannot change: the purchases, how it was created (#484, #482, #486) and its patron (#483). */
const CREATION_FIELDS = [...PURCHASE_FIELDS, 'creation_method', 'stat_rank', 'patron', 'kit_choices'] as const;
/** #487: the sheet areas are written only by `updateSheet` and the Death Save is derived; the character PUT keeps the stored values like the creation fields. */
const SERVER_FIELDS = [...CREATION_FIELDS, ...SHEET_FIELDS, 'death_save', 'addiction_recovery', 'gm_controlled', 'family_gift', 'living', 'dead', 'unconscious', 'combat_awareness'] as const;
/** Play state the wizard does not send: a sheet save that omits a key keeps the stored value (#658). */
const KEPT_FIELDS = ['ip', 'wounds', 'conditions', 'critical_injuries', 'stabilized', 'death_save_penalty'] as const;

function normalizeArmorShape(data: Record<string, unknown>): void {
  const armor = data.armor;
  if (!armor || typeof armor !== 'object') return;
  // Flat legacy shape: { head?: number, body?: number } — no head_sp key
  if (!('head_sp' in (armor as object))) {
    const flat = armor as { head?: number; body?: number } & Record<string, unknown>;
    const names = ['name', 'head_name', 'body_name', 'shield_name'].filter((key) => typeof flat[key] === 'string');
    data.armor = {
      ...Object.fromEntries(names.map((key) => [key, flat[key]])),
      head_sp: { current: flat.head ?? 0, max: flat.head ?? 0 },
      body_sp: { current: flat.body ?? 0, max: flat.body ?? 0 },
    };
  }
  // Migrate legacy `name` field to head_name/body_name
  const armorObj = data.armor as Record<string, unknown>;
  if ('name' in armorObj && !('head_name' in armorObj) && !('body_name' in armorObj)) {
    armorObj.head_name = armorObj.name;
    armorObj.body_name = armorObj.name;
    delete armorObj.name;
  }
}

/** Writes the derived maximum HP and Death Save (#487); a value that cannot be derived stays as stored (#252). */
function applyVitals(data: CyberpunkCharacter, vitals: Vitals): void {
  if (vitals.hpMax !== null) data.hp = shiftHp(data.hp, vitals.hpMax);
  if (vitals.deathSave !== null) data.death_save = vitals.deathSave;
}

/** The row's JSON; the server's own fields can take a body that fits past the column's limit. */
function serialized(data: object): string {
  const json = JSON.stringify(data);
  if (json.length > MAX_CHARACTER_DATA_LENGTH) throw new ValidationError('Character data exceeds size limit');
  return json;
}

export class CharacterManager {
  private db: DatabaseService;

  constructor(db: DatabaseService, private readonly inventoryService: InventoryService) {
    this.db = db;
  }

  /**
   * `options` is server-only: never build it from request data. `skipInventorySeed` is for the campaign export, which
   * replaces the inventory with `cloneInventory` (seeding would also reject a shield that left the catalog).
   * `seedMoney` (#473) is the seed's money mode: `'catalog'` (default) prices every purchase from the catalog, refuses
   * an over-budget build and writes the resulting cash back to `data.money` in the same transaction; `'payload'` (the
   * legacy export without a character row) keeps the payload money as the balance. `'catalog'` also means a new
   * character, so the creation limits apply (#480); an exported one (`'payload'`) may have advanced past them.
   * `afterInsert(id)` runs inside the create transaction, so a throw there leaves no character row behind.
   */
  async create(
    input: CreateCharacterInput,
    options: {
      skipInventorySeed?: boolean; seedMoney?: 'catalog' | 'payload'; afterInsert?: (characterId: string) => void;
    } = {},
  ): Promise<LibraryCharacter> {
    // Normalize legacy armor shapes before validation
    normalizeArmorShape(input.data as unknown as Record<string, unknown>);
    // Validate character data with Ajv
    if (!validateCharacterData(input.data)) {
      throw new ValidationError(
        `Invalid character data: ${formatValidationErrors(validateCharacterData.errors)}`
      );
    }

    const seedMoney = options.seedMoney ?? 'catalog';
    if (seedMoney === 'catalog'
      && creationProblems(input.data, this.inventoryService.skillCostMultiplier(), this.inventoryService.guidedTemplates()).length > 0) {
      throw new ValidationError(CREATION_ERRORS.RULES);
    }
    // #597: new ammunition has a calibre; a stored plain bullet still saves (PUT) and exports
    if (seedMoney === 'catalog' && input.data.gear?.some((g) => typeof g === 'object' && g.ammo_type === 'bullet')) {
      throw new ValidationError(AMMO_ERRORS.TYPE);
    }

    // #487: only the sheet route records a maximum-HP override.
    if (seedMoney === 'catalog') delete input.data.hp_max_override;
    copySheetFields(input.data, input.data, false); // stored cleaned, as the sheet route does
    // #556: only a therapy starts a year clean; an exported copy keeps it
    if (seedMoney === 'catalog') delete input.data.addiction_recovery;
    if (seedMoney === 'catalog') delete input.data.gm_controlled; // #557: likewise
    if (seedMoney === 'catalog') delete input.data.family_gift; // #594: likewise; a copy has had it
    delete input.data.dead; // #531: play state of a campaign
    delete input.data.unconscious;
    copyRecovery(input.data, input.data, false);
    // #616: a new character starts with the home and Lifestyle the book gives its Role (none without the rows, #252)
    // #501: a new character has as many single gains as its starting rank (FAQ p.2); a copy keeps its own
    if (seedMoney === 'catalog') delete input.data.role_ranks;
    copyRoleRanks(input.data, input.data);
    if (seedMoney === 'catalog') delete input.data.combat_awareness; // #505: a copy keeps its own
    copyAwareness(input.data, input.data);
    if (seedMoney === 'catalog') {
      const rows = this.inventoryService.economy();
      input.data.living = followRank(startingLiving(input.data.role, rows), input.data, rows);
    }
    if (!input.data.living) delete input.data.living;
    copyLiving(input.data, input.data, false);
    input.data.living = withoutMonths(input.data).living; // #618: a library character has no calendar
    if (!input.data.living) delete input.data.living;
    fillLuck(input.data); // #488: a new character, or an exported copy, starts with full Luck

    const origin = input.origin || null;
    const now = new Date().toISOString();
    const character: LibraryCharacter = {
      id: uuidv4(),
      name: input.data.name,
      role: input.data.role,
      origin: origin ?? undefined,
      created_at: now,
      updated_at: now,
      data: input.data,
    };

    const stmt = this.db.getDatabase().prepare(`
      INSERT INTO characters (id, name, role, data, origin, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    // One transaction: seeding can reject the create (an unknown wizard shield), which must not leave a character row
    // without money or inventory. The seed's own transaction nests as a savepoint.
    this.db.getDatabase().transaction(() => {
      stmt.run(character.id, character.name, character.role, serialized(character.data), origin, character.created_at, character.updated_at);
      // Seed normalized inventory and EB from creation data (Phase 5)
      if (!options.skipInventorySeed) {
        const seeded = this.inventoryService.seedFromCreation(character.id, character.data, { money: seedMoney });
        // #473: the server-priced cash is the character's money (the client's value is never kept).
        if (seeded && seedMoney === 'catalog') {
          character.data.money = seeded.balance;
          // #486: a guided character's Humanity follows from its kit and what it bought.
          if (seeded.humanity !== undefined) character.data.humanity = seeded.humanity;
          // #483: so is what the patron paid.
          if (character.data.patron) character.data.patron.paid_eb = seeded.patronSpent;
        }
      }
      // #487: a new character starts unhurt, with the maximum HP and Death Save of its BODY, WILL and implants. An
      // export (`'payload'`) keeps the HP it was played with.
      if (seedMoney === 'catalog') {
        const vitals = derivedVitals(character.data, this.inventoryService.bodyEffects(character.id));
        const sent = character.data.hp?.max;
        if (sent !== undefined && vitals.hpMax !== null && sent !== vitals.hpMax) throw new ValidationError(SHEET_ERRORS.HP_MAX);
        if (vitals.hpMax !== null) character.data.hp = { current: vitals.hpMax, max: vitals.hpMax };
        applyVitals(character.data, vitals);
        this.db.getDatabase().prepare('UPDATE characters SET data = ? WHERE id = ?')
          .run(serialized(character.data), character.id);
      }
      // A promise here would settle after the commit, outside the transaction: fail loudly and roll back instead.
      const hookResult: unknown = options.afterInsert?.(character.id);
      if (hookResult && typeof (hookResult as { then?: unknown }).then === 'function') {
        (hookResult as Promise<unknown>).then(undefined, () => { /* the transaction is rolled back: nothing to settle into */ });
        throw new Error('afterInsert must be synchronous (it runs inside a SQLite transaction)');
      }
      ensurePatronHold(this.db.getDatabase(), character.id); // #641: an exported copy has one by now
    })();
    return character;
  }

  async list(): Promise<LibraryCharacter[]> {
    const stmt = this.db.getDatabase().prepare(
      'SELECT id, name, role, data, origin, created_at, updated_at FROM characters WHERE campaign_id IS NULL ORDER BY updated_at DESC LIMIT 200'
    );
    const rows = stmt.all() as Array<{ id: string; name: string; role: CyberpunkRole; data: string; origin: string | null; created_at: string; updated_at: string }>;
    const results: LibraryCharacter[] = [];
    for (const row of rows) {
      try {
        results.push({ ...row, data: JSON.parse(row.data) as CyberpunkCharacter, origin: (row.origin as CharacterOrigin) ?? undefined });
      } catch (err) {
        console.error(`Skipping character ${row.id}: corrupted JSON data`);
      }
    }
    return results;
  }

  async get(id: string): Promise<LibraryCharacter | null> {
    const stmt = this.db.getDatabase().prepare(
      'SELECT id, name, role, data, origin, created_at, updated_at FROM characters WHERE id = ?'
    );
    const row = stmt.get(id) as { id: string; name: string; role: CyberpunkRole; data: string; origin: string | null; created_at: string; updated_at: string } | undefined;
    if (!row) return null;
    try {
      return { ...row, data: JSON.parse(row.data) as CyberpunkCharacter, origin: (row.origin as CharacterOrigin) ?? undefined };
    } catch (err) {
      console.error(`Character ${id} has corrupted JSON data`);
      return null;
    }
  }

  async update(id: string, input: UpdateCharacterInput): Promise<LibraryCharacter> {
    // Normalize legacy armor shapes before validation
    normalizeArmorShape(input.data as unknown as Record<string, unknown>);
    if (!validateCharacterData(input.data)) {
      throw new ValidationError(
        `Invalid character data: ${formatValidationErrors(validateCharacterData.errors)}`
      );
    }

    const existing = await this.get(id);
    if (!existing) throw new NotFoundError('Character');
    // Humanity is server-authoritative once stored (#294): a sheet save keeps it and ignores the client's value.
    if (isValidHumanity(existing.data.humanity)) input.data.humanity = existing.data.humanity;
    // #473 (S6): money is server-authoritative too: a sheet save keeps the stored value (else drops the field).
    const storedMoney = existing.data.money;
    if (typeof storedMoney === 'number' && Number.isFinite(storedMoney) && storedMoney >= 0 && storedMoney <= MAX_CHARACTER_MONEY) {
      input.data.money = storedMoney;
    } else {
      delete input.data.money;
    }
    // #658: purchases are server-authoritative as well. The stored fields replace the client's; a field that is not
    // stored is dropped (#482: `stat_rank` too). Buying and selling go through the Market, which moves the inventory and the money together.
    const next = input.data as unknown as Record<string, unknown>;
    const stored = existing.data as unknown as Record<string, unknown>;
    normalizeArmorShape(stored);
    for (const field of SERVER_FIELDS) {
      if (Object.hasOwn(stored, field)) next[field] = stored[field];
      else delete next[field];
    }
    // #501: the record of rank gains is the server's; the rank that was sent is what it has to come to
    const ranks = editedRanks(stored, input.data.role, input.data.role_ability_rank);
    if (typeof ranks === 'string') throw new ValidationError(ranks);
    storeRoleRanks(input.data, ranks);
    // #490: another role leaves the old role's own lifepath results behind.
    if (input.data.role !== existing.data.role && Object.hasOwn(next, 'lifepath_record')) {
      next.lifepath_record = readLifepath(withoutRoleTables(readLifepath(stored.lifepath_record), existing.data.role, input.data.role));
    }
    // #617: a higher Teamwork rank improves the corporate home; another Role has none
    const living = followRank(readLiving(next.living), input.data, this.inventoryService.economy());
    if (living) next.living = living;
    // #489: once chosen, the native language stands; an older character without one may still name it.
    if (Object.hasOwn(stored, 'cultural_origin')) next.cultural_origin = stored.cultural_origin;
    else if (nativeLanguageSkill(input.data.cultural_origin?.language) === null) delete next.cultural_origin;
    for (const field of KEPT_FIELDS) {
      if (!Object.hasOwn(next, field) && Object.hasOwn(stored, field)) next[field] = stored[field];
    }
    // #487: the maximum HP follows BODY and WILL. The client may leave it out, send the stored or the derived one; only
    // the stored one when none can be derived.
    const vitals = derivedVitals(input.data, this.inventoryService.bodyEffects(id));
    const storedHp = existing.data.hp;
    const sentMax = input.data.hp?.max;
    if (sentMax !== undefined && sentMax !== storedHp?.max && sentMax !== vitals.hpMax) {
      throw new ValidationError(SHEET_ERRORS.HP_MAX);
    }
    const hp = { ...storedHp, ...input.data.hp };
    delete hp.carried_damage; // server-kept
    // A maximum sent alone moves the stored HP like any other new maximum.
    if (input.data.hp?.current === undefined && storedHp?.max !== undefined) hp.max = storedHp.max;
    const carried = carriedDamage(storedHp);
    if (carried > 0) hp.carried_damage = carried;
    if (hp.current !== undefined && hp.max !== undefined) hp.current = Math.min(hp.current, hp.max);
    if (hp.current !== undefined || hp.max !== undefined) input.data.hp = hp;
    applyVitals(input.data, vitals);
    fillLuck(input.data); // #488: only campaign characters play sessions, and this route never writes one
    // The merge is no longer bounded by the request body limit.
    const json = serialized(input.data);

    const now = new Date().toISOString();
    const stmt = this.db.getDatabase().prepare(`
      UPDATE characters SET name = ?, role = ?, data = ?, updated_at = ? WHERE id = ? AND campaign_id IS NULL
    `);
    const result = stmt.run(input.data.name, input.data.role, json, now, id);
    if (result.changes === 0) throw new NotFoundError('Character');

    return { id, name: input.data.name, role: input.data.role, origin: existing.origin, created_at: existing.created_at, updated_at: now, data: input.data };
  }

  /**
   * The player-kept sheet areas and the maximum-HP override (#487), for a library or a campaign character. One
   * synchronous transaction. `campaignId` is for the route's world-state mirror only.
   */
  updateSheet(id: string, patch: SheetPatch): { campaignId: string | null } {
    // Entries that all fail the reader's rules must not silently clear the stored lifepath, whatever counts come with them.
    const sent = patch.lifepath_record?.entries;
    if (sent?.length && !readLifepath({ entries: sent })) throw new ValidationError(SHEET_ERRORS.INVALID);
    return this.db.getDatabase().transaction(() => {
      const row = this.db.getDatabase().prepare('SELECT data, campaign_id FROM characters WHERE id = ?')
        .get(id) as { data: string; campaign_id: string | null } | undefined;
      const data = row && parseJsonObject(row.data) as CyberpunkCharacter | null;
      if (!row || !data) throw new NotFoundError('Character');
      copySheetFields(patch, data, false);
      if (Object.hasOwn(patch, 'hp_max_override')) applyVitals(data, derivedVitals(data, this.inventoryService.bodyEffects(id)));
      const json = serialized(data);
      this.db.getDatabase().prepare('UPDATE characters SET data = ?, updated_at = ? WHERE id = ?')
        .run(json, new Date().toISOString(), id);
      return { campaignId: row.campaign_id };
    })();
  }

  /**
   * #501: sets a rank that is missing, or below the start (an older save: PDF p.143), for a library or a campaign
   * character. One synchronous transaction. `campaignId` is for the route's world-state mirror only.
   */
  setStartRank(id: string, rank: number): { campaignId: string | null } {
    return this.db.getDatabase().transaction(() => {
      const row = this.db.getDatabase().prepare('SELECT data, campaign_id FROM characters WHERE id = ?')
        .get(id) as { data: string; campaign_id: string | null } | undefined;
      const data = row && parseJsonObject(row.data) as CyberpunkCharacter | null;
      if (!row || !data) throw new NotFoundError('Character');
      if (!needsStartRank(readRoleRanks(data))) throw new ConflictError(ROLE_RANK_ERRORS.ALREADY_SET);
      storeRoleRanks(data, withRank(readRoleRanks(data), data.role, rank));
      if (currentRank(data) !== rank) throw new ValidationError(ROLE_RANK_ERRORS.INVALID); // a damaged row without a Role
      const living = followRank(readLiving(data.living), data, this.inventoryService.economy());
      if (living) data.living = living;
      this.db.getDatabase().prepare('UPDATE characters SET data = ?, updated_at = ? WHERE id = ?')
        .run(serialized(data), new Date().toISOString(), id);
      return { campaignId: row.campaign_id };
    })();
  }

  /**
   * #505: how a Solo splits the points of Combat Awareness (Core PDF p.147). Everything is checked on the row as it is now; `campaignId` is
   * the one the caller asked for, and the row has to be in it still. Synchronous, for the caller's own transaction.
   */
  setAwareness(id: string, campaignId: string | null, raw: unknown, rows: readonly RoleAbilityRow[]): AwarenessView {
    return this.db.getDatabase().transaction(() => {
      const row = this.db.getDatabase().prepare('SELECT data FROM characters WHERE id = ? AND campaign_id IS ?').get(id, campaignId) as { data: string } | undefined;
      const data = row && parseJsonObject(row.data) as CyberpunkCharacter | null;
      if (!data) throw new NotFoundError('Character');
      const view = awarenessView(data, rows);
      if (!view) throw new ValidationError(AWARENESS_ERRORS.NOT_A_SOLO);
      const costs = awarenessCosts(rows);
      if (!costs || view.rank === 0) throw new ConflictError(view.problem ?? AWARENESS_ERRORS.NO_TABLE);
      const split = readSplit(raw, costs, view.rank);
      if (typeof split === 'string') throw new ValidationError(split);
      if (isStored(data, split)) throw new ConflictError(AWARENESS_ERRORS.SAME);
      data.combat_awareness = split;
      this.db.getDatabase().prepare('UPDATE characters SET data = ?, updated_at = ? WHERE id = ?').run(serialized(data), new Date().toISOString(), id);
      return awarenessView(data, rows)!;
    })();
  }

  /** Library characters only: a campaign's own copy goes with `unassignCharacter`, which clears its run and sheet too. */
  async delete(id: string): Promise<void> {
    const stmt = this.db.getDatabase().prepare('DELETE FROM characters WHERE id = ? AND campaign_id IS NULL');
    const result = stmt.run(id);
    if (result.changes === 0) throw new NotFoundError('Character');
  }

  /**
   * Find a recently exported character by name (within windowSeconds).
   * Used for idempotency: prevents duplicate library entries on retry.
   */
  findRecentExport(characterName: string, windowSeconds: number = 60): LibraryCharacter | null {
    const cutoff = new Date(Date.now() - windowSeconds * 1000).toISOString();
    const stmt = this.db.getDatabase().prepare(
      `SELECT id, name, role, data, origin, created_at, updated_at FROM characters
       WHERE name = ? AND origin = 'exported' AND campaign_id IS NULL AND created_at > ?
       ORDER BY created_at DESC LIMIT 1`
    );
    const row = stmt.get(characterName, cutoff) as { id: string; name: string; role: CyberpunkRole; data: string; origin: string | null; created_at: string; updated_at: string } | undefined;
    if (!row) return null;
    try {
      return { ...row, data: JSON.parse(row.data) as CyberpunkCharacter, origin: (row.origin as CharacterOrigin) ?? undefined };
    } catch {
      return null;
    }
  }
}
