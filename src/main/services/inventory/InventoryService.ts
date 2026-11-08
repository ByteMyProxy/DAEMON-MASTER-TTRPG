import { v4 as uuidv4 } from 'uuid';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { ValidationError, NotFoundError } from '../../../shared/errors.js';
import { validCost } from '../../../shared/data/catalogGuards.js';
import { isShield, shieldRowHp, equippedTwoHanded, type ShieldHp } from '../../../shared/data/shields.js';
import { itemRepairHint } from '../../../shared/data/shieldRepair.js';
import {
  makeCyberwareLookup, readCyberware, seededInstallColumns, uninstallCascade, validateInstall,
  type CyberwareRowInput, type InstallError, type Side,
} from '../../../shared/data/cyberwareInstall.js';
import { safeNumber } from '../../../shared/utils/math.js';
import { MAX_CHARACTER_MONEY } from '../../../shared/schemas/character-library.js';
import { sanitizeLog } from '../../utils/sanitizeLog.js';
import type { CyberpunkCharacter, CharacterArmor } from '../../../shared/types/character.js';
import type { ItemRepairHint, ShieldInterposeResult, ShieldRepairResult, ShieldSummary } from '../../../shared/types/combat.js';

// Matches the wizard constant in compliance.ts
const EQUIPMENT_BUDGET = 2550;

function safeParseCovers(itemData: string): ('head' | 'body')[] {
  try {
    const parsed = JSON.parse(itemData);
    if (!Array.isArray(parsed?.covers)) {
      return [];
    }
    return parsed.covers.filter((v: unknown) => v === 'head' || v === 'body');
  } catch {
    console.warn('[InventoryService] safeParseCovers: malformed item_data');
    return [];
  }
}

// #288: fixed text per install error code (no item names, forwarded by ValidationError class).
const INSTALL_ERROR_MESSAGES: Readonly<{ [K in InstallError]: string }> = {
  already_installed: 'Already installed',
  side_required: 'Choose left or right',
  side_not_allowed: 'This cyberware has no side',
  side_taken: 'That side is already taken',
  max_per_character: 'Maximum installed for this cyberware',
  parent_missing: 'Install the required foundation first',
  no_free_slots: 'No free option slots',
  cross_slot_missing: 'Needs a free slot in another foundation',
  pair_needs_two: 'Paired cyberware needs both foundations installed',
  already_on_side: 'One copy per side',
  duplicate_in_parent: 'Already installed in this foundation',
  limb_options_overflow: "Installed limb options exceed this limb's slots",
};

// SEC: 4KB cap on item_data JSON snapshot per item (T4 from milestone)
const MAX_ITEM_DATA_BYTES = 4096;
const exceedsItemDataCap = (json: string): boolean => Buffer.byteLength(json, 'utf8') > MAX_ITEM_DATA_BYTES;

function assertItemDataCap(json: string): void {
  if (exceedsItemDataCap(json)) {
    throw new ValidationError(`Item data exceeds ${MAX_ITEM_DATA_BYTES} byte limit`);
  }
}

/** Catalog item JSON without a `current_hp` key. Strips from a copy: the catalog object is never mutated. */
function catalogItemJson(item: Record<string, unknown>): string {
  const { current_hp: _drop, ...clean } = item;
  return JSON.stringify(clean);
}

export interface InventoryItem {
  id: string;
  character_id: string;
  item_key: string;
  item_name: string;
  item_category: string;
  item_data: string;
  quantity: number;
  purchase_price: number | null;
  acquired_at: string;
  equipped: 0 | 1;
  slot?: string | null;
}

export interface Transaction {
  id: string;
  character_id: string;
  type: 'purchase' | 'sell' | 'adjustment' | 'seed';
  amount: number;
  balance_after: number;
  description: string;
  item_ids: string | null;
  created_at: string;
}

export interface WishlistItem {
  id: string;
  character_id: string;
  item_key: string;
  item_name: string;
  item_data: string;
  added_at: string;
}

interface CheckoutRequestItem {
  itemKey: string;
  quantity: number;
}

export class InventoryService {
  constructor(
    private readonly db: DatabaseService,
    private readonly gameDataService: GameDataService,
  ) {}

  // ── Balance ────────────────────────────────────────────────────────────────

  getBalance(characterId: string): number {
    const row = this.db.getDatabase()
      .prepare('SELECT balance FROM character_money WHERE character_id = ?')
      .get(characterId) as { balance: number } | undefined;
    return row?.balance ?? 0;
  }

  /**
   * Adjust character balance by amount (positive = receive, negative = spend).
   * Creates a transaction record. Throws ValidationError if balance would go negative.
   */
  adjustBalance(characterId: string, amount: number, description: string, type: Transaction['type'] = 'adjustment'): number {
    let newBalance: number;
    this.db.getDatabase().transaction(() => {
      const current = this.getBalanceForUpdate(characterId);
      newBalance = current + amount;
      if (newBalance < 0) {
        throw new ValidationError('Insufficient funds');
      }
      const now = new Date().toISOString();
      this.db.getDatabase().prepare(
        'INSERT OR REPLACE INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?)'
      ).run(characterId, newBalance, now);
      this.db.getDatabase().prepare(`
        INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, item_ids, created_at)
        VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
      `).run(uuidv4(), characterId, type, amount, newBalance, description, now);
    })();
    return newBalance!;
  }

  // ── Inventory ──────────────────────────────────────────────────────────────

  getInventory(characterId: string): InventoryItem[] {
    return this.db.getDatabase()
      .prepare('SELECT * FROM character_inventory WHERE character_id = ? ORDER BY acquired_at DESC')
      .all(characterId) as InventoryItem[];
  }

  /**
   * Atomic cart checkout. All items added and EB deducted in a single transaction.
   * Server derives prices from GameDataService — client-submitted prices are NEVER trusted.
   * TOCTOU-safe: balance read and deduction happen inside the same transaction.
   */
  checkout(characterId: string, items: CheckoutRequestItem[], source: 'street' | 'night_market'): { items: InventoryItem[]; newBalance: number } {
    let newBalance: number;
    const insertedItems: InventoryItem[] = [];

    this.db.getDatabase().transaction(() => {
      // 1. Resolve all items and prices server-side
      let total = 0;
      const resolved: Array<{ key: string; item: Record<string, unknown>; itemJson: string; catalogCategory: string; quantity: number; cost: number }> = [];
      for (const req of items) {
        const result = this.gameDataService.getItemByKey(req.itemKey);
        if (!result) {
          throw new ValidationError(`Item not found: ${req.itemKey}`);
        }
        // SEC: T4 — enforce 4KB cap on the stored item_data JSON (milestone requirement).
        // current_hp is stripped so a shield always starts at full HP (#286).
        const itemJson = catalogItemJson(result.item);
        assertItemDataCap(itemJson);
        // SEC (S1): never price a checkout from a negative/non-finite catalog cost
        if (!validCost(result.item.cost)) {
          throw new ValidationError('Invalid item price');
        }
        const cost = result.item.cost;
        total += cost * req.quantity;
        resolved.push({ key: req.itemKey, item: result.item, itemJson, catalogCategory: result.catalogCategory, quantity: req.quantity, cost });
      }

      // 2. Re-read balance inside the transaction (TOCTOU-safe)
      const balance = this.getBalanceForUpdate(characterId);
      if (balance < total) {
        throw new ValidationError('Insufficient funds');
      }

      // 3. Deduct balance
      newBalance = balance - total;
      const now = new Date().toISOString();
      this.db.getDatabase().prepare(
        'INSERT OR REPLACE INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?)'
      ).run(characterId, newBalance, now);

      // 4. Insert inventory items.
      // Cyberware is always inserted as individual quantity=1 rows so each unit
      // can be independently slotted (e.g. left/right cybereye) and equipped.
      // Shields likewise get one row per unit so each has its own HP (#286).
      const itemIds: string[] = [];
      for (const r of resolved) {
        const perUnit = r.catalogCategory === 'cyberware' || (r.catalogCategory === 'armor' && isShield(r.item));
        const insertCount = perUnit ? r.quantity : 1;
        const unitQuantity = perUnit ? 1 : r.quantity;
        const itemData = r.itemJson;
        const itemName = typeof r.item.name === 'string' ? r.item.name : r.key;

        for (let u = 0; u < insertCount; u++) {
          const id = uuidv4();
          itemIds.push(id);
          const row: InventoryItem = {
            id,
            character_id: characterId,
            item_key: r.key,
            item_name: itemName,
            item_category: r.catalogCategory,
            item_data: itemData,
            quantity: unitQuantity,
            purchase_price: r.cost,
            acquired_at: now,
            equipped: 0,
          };
          this.db.getDatabase().prepare(`
            INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(row.id, row.character_id, row.item_key, row.item_name, row.item_category, row.item_data, row.quantity, row.purchase_price, row.acquired_at);
          insertedItems.push(row);
        }
      }

      // 5. Insert transaction record
      this.db.getDatabase().prepare(`
        INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, item_ids, created_at)
        VALUES (?, ?, 'purchase', ?, ?, ?, ?, ?)
      `).run(uuidv4(), characterId, -total, newBalance, `Purchased ${insertedItems.length} item(s) from ${source}`, JSON.stringify(itemIds), now);
    })();

    return { items: insertedItems, newBalance: newBalance! };
  }

  /**
   * Sell an inventory item. Returns full purchase price per CP:R RAW:
   * "As long as it works, you can sell an item for how much it costs." (RTG FAQ 3-19-21)
   */
  sellItem(characterId: string, inventoryId: string): { sellPrice: number; newBalance: number } {
    let sellPrice: number;
    let newBalance: number;

    this.db.getDatabase().transaction(() => {
      // SEC: Filter by BOTH id AND character_id to prevent cross-character inventory theft
      const item = this.db.getDatabase()
        .prepare('SELECT * FROM character_inventory WHERE id = ? AND character_id = ?')
        .get(inventoryId, characterId) as InventoryItem | undefined;
      if (!item) throw new NotFoundError('Inventory item');
      // #288: selling an installed foundation would orphan its options.
      if (item.item_category === 'cyberware' && item.equipped === 1) {
        throw new ValidationError('Uninstall cyberware before selling');
      }

      // CP:R RAW: sell at full purchase price × quantity. NULL purchase_price defaults to 0.
      sellPrice = (item.purchase_price ?? 0) * item.quantity;

      const balance = this.getBalanceForUpdate(characterId);
      newBalance = balance + sellPrice;
      const now = new Date().toISOString();

      this.db.getDatabase().prepare(
        'INSERT OR REPLACE INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?)'
      ).run(characterId, newBalance, now);
      this.db.getDatabase().prepare('DELETE FROM character_inventory WHERE id = ? AND character_id = ?')
        .run(inventoryId, characterId);
      const sellDesc = item.quantity > 1 ? `Sold ${item.quantity}× ${item.item_name}` : `Sold ${item.item_name}`;
      this.db.getDatabase().prepare(`
        INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, item_ids, created_at)
        VALUES (?, ?, 'sell', ?, ?, ?, ?, ?)
      `).run(uuidv4(), characterId, sellPrice, newBalance, sellDesc, JSON.stringify([inventoryId]), now);
    })();

    return { sellPrice: sellPrice!, newBalance: newBalance! };
  }

  /**
   * Toggle equipped state for an inventory item.
   * SEC: Filters by BOTH id AND character_id to prevent cross-character access.
   * When equipping armor, auto-unequips any existing armor that covers the same slot.
   * Shields (#286) go to slot 'shield' (at most one equipped) and never evict or get evicted by head/body armor.
   */
  setEquipped(characterId: string, inventoryId: string, equipped: boolean, forcedSlot?: 'head' | 'body' | 'set' | 'left' | 'right' | 'shield'): { equipped: InventoryItem; unequipped: InventoryItem[]; warnings?: string[] } {
    // SEC: ownership check — item must belong to this character
    const item = this.db.getDatabase()
      .prepare('SELECT * FROM character_inventory WHERE id = ? AND character_id = ?')
      .get(inventoryId, characterId) as InventoryItem | undefined;
    if (!item) throw new NotFoundError('Inventory item');

    // SEC: reject bad forced slots BEFORE any slot assignment, on equip and unequip alike.
    const shieldRow = shieldRowHp(item) !== null;
    if (forcedSlot === 'shield' && !shieldRow) {
      throw new ValidationError('Only a shield fits the shield slot');
    }
    // #288: cyberware install state is written only by installCyberware/uninstallCyberware.
    if (item.item_category === 'cyberware') {
      throw new ValidationError('Install cyberware from the Cyberware tab');
    }

    const unequipped: InventoryItem[] = [];

    if (equipped && shieldRow) {
      // Shield: slot 'shield', evict other equipped shield rows (any slot), leave head/body armor alone.
      return this.db.getDatabase().transaction(() => {
        const equippedArmor = this.db.getDatabase()
          .prepare(`SELECT * FROM character_inventory WHERE character_id = ? AND item_category = 'armor' AND equipped = 1 AND id != ?`)
          .all(characterId, inventoryId) as InventoryItem[];
        for (const existing of equippedArmor) {
          if (!shieldRowHp(existing)) continue;
          this.db.getDatabase()
            .prepare('UPDATE character_inventory SET equipped = 0, slot = NULL WHERE id = ? AND character_id = ?')
            .run(existing.id, characterId);
          unequipped.push({ ...existing, equipped: 0, slot: null });
        }
        this.db.getDatabase()
          .prepare(`UPDATE character_inventory SET equipped = 1, slot = 'shield' WHERE id = ? AND character_id = ?`)
          .run(inventoryId, characterId);
        const equippedRows = this.db.getDatabase()
          .prepare('SELECT item_category, equipped, item_data FROM character_inventory WHERE character_id = ? AND equipped = 1')
          .all(characterId) as Array<{ item_category: string; equipped: number; item_data: string }>;
        const warnings = equippedTwoHanded(equippedRows) ? ['two_handed_weapon'] : [];
        return {
          equipped: { ...item, equipped: 1 as const, slot: 'shield' },
          unequipped,
          ...(warnings.length > 0 ? { warnings } : {}),
        };
      })();
    }

    // Determine the slot to assign when equipping
    const ARMOR_SLOT_VALUES = new Set<string>(['head', 'body', 'set']);
    let newSlot: string | null = item.slot ?? null;
    if (equipped && item.item_category === 'armor') {
      try {
        const parsed = JSON.parse(item.item_data) as Record<string, unknown>;
        const isSet = parsed.is_set === true;
        const covers = safeParseCovers(item.item_data);
        if (forcedSlot && ARMOR_SLOT_VALUES.has(forcedSlot)) newSlot = forcedSlot;
        else if (isSet) newSlot = 'set';
        else if (covers.length === 1) newSlot = covers[0];
        // covers has both and !is_set and no forcedSlot → leave null
      } catch { /* keep existing slot */ }
    }

    const result = this.db.getDatabase().transaction(() => {
      if (equipped && item.item_category === 'armor') {
        const incomingCovers = safeParseCovers(item.item_data);
        // Determine which slots the incoming armor will occupy (for conflict eviction).
        // Guard: only treat forcedSlot as an armor slot if it is actually an armor value;
        // 'left'/'right' are cyberware-only and must not enter eviction logic.
        const armorSlot = (forcedSlot && ARMOR_SLOT_VALUES.has(forcedSlot))
          ? forcedSlot as 'head' | 'body' | 'set'
          : undefined;
        const slotsToEvict: ('head' | 'body')[] = armorSlot === 'set'
          ? ['head', 'body']
          : armorSlot
            ? [armorSlot]
            : incomingCovers;
        const equippedArmor = this.db.getDatabase()
          .prepare(`SELECT * FROM character_inventory WHERE character_id = ? AND item_category = 'armor' AND equipped = 1 AND id != ?`)
          .all(characterId, inventoryId) as InventoryItem[];
        for (const existing of equippedArmor) {
          // Shields are carried in addition to worn armor (p.723): never evicted by head/body armor.
          if (shieldRowHp(existing)) continue;
          const existingCovers = safeParseCovers(existing.item_data);
          const existingSlot = existing.slot as string | null;
          // A "set" in the existing slot covers both head and body — always conflicts
          const shouldEvict = existingSlot === 'set'
            ? slotsToEvict.length > 0
            : existingSlot
              ? slotsToEvict.includes(existingSlot as 'head' | 'body')
              : existingCovers.some(c => slotsToEvict.includes(c));
          if (shouldEvict) {
            this.db.getDatabase()
              .prepare('UPDATE character_inventory SET equipped = 0, slot = NULL WHERE id = ?')
              .run(existing.id);
            unequipped.push({ ...existing, equipped: 0, slot: null });
          }
        }
      }
      this.db.getDatabase()
        .prepare('UPDATE character_inventory SET equipped = ?, slot = ? WHERE id = ? AND character_id = ?')
        .run(equipped ? 1 : 0, equipped ? newSlot : null, inventoryId, characterId);
      return {
        equipped: { ...item, equipped: (equipped ? 1 : 0) as 0 | 1, slot: equipped ? newSlot : null },
        unequipped,
      };
    })();

    return result;
  }

  // ── Cyberware install (#288) ───────────────────────────────────────────────

  /** The character's cyberware rows as install-state input (inside the caller's transaction). */
  private cyberwareStates(characterId: string) {
    const rows = this.db.getDatabase()
      .prepare(`SELECT id, item_name, item_data, equipped, slot, acquired_at FROM character_inventory WHERE character_id = ? AND item_category = 'cyberware'`)
      .all(characterId) as CyberwareRowInput[];
    return readCyberware(rows, makeCyberwareLookup(this.gameDataService.getCyberware()));
  }

  /** Owned cyberware row by id AND character_id (404 otherwise, 400 for a non-cyberware row). */
  private ownedCyberwareRow(characterId: string, inventoryId: string): InventoryItem {
    const item = this.db.getDatabase()
      .prepare('SELECT * FROM character_inventory WHERE id = ? AND character_id = ?')
      .get(inventoryId, characterId) as InventoryItem | undefined;
    if (!item) throw new NotFoundError('Inventory item');
    if (item.item_category !== 'cyberware') throw new ValidationError('Not a cyberware item');
    return item;
  }

  /**
   * Install one owned cyberware row (on `side` when it needs one). Validation and write happen in one
   * synchronous transaction; no await may be added inside (that is what rules out a validate-then-write race).
   */
  installCyberware(characterId: string, inventoryId: string, side?: Side): { installed: InventoryItem } {
    return this.db.getDatabase().transaction(() => {
      const item = this.ownedCyberwareRow(characterId, inventoryId);
      const check = validateInstall(this.cyberwareStates(characterId), inventoryId, side);
      if (!check.ok) throw new ValidationError(INSTALL_ERROR_MESSAGES[check.reason]);
      this.db.getDatabase()
        .prepare('UPDATE character_inventory SET equipped = 1, slot = ? WHERE id = ? AND character_id = ?')
        .run(check.side, inventoryId, characterId);
      return { installed: { ...item, equipped: 1 as const, slot: check.side } };
    })();
  }

  /**
   * Uninstall one cyberware row and every option that depends on it, in one synchronous transaction
   * (no await inside). Ids are bound, one placeholder each; they are never interpolated into SQL text.
   */
  uninstallCyberware(characterId: string, inventoryId: string): { uninstalled: InventoryItem[] } {
    return this.db.getDatabase().transaction(() => {
      const item = this.ownedCyberwareRow(characterId, inventoryId);
      if (item.equipped !== 1) return { uninstalled: [] };
      const ids = uninstallCascade(this.cyberwareStates(characterId), inventoryId);
      const placeholders = ids.map(() => '?').join(', ');
      this.db.getDatabase()
        .prepare(`UPDATE character_inventory SET equipped = 0, slot = NULL WHERE character_id = ? AND id IN (${placeholders})`)
        .run(characterId, ...ids);
      const select = this.db.getDatabase()
        .prepare('SELECT * FROM character_inventory WHERE id = ? AND character_id = ?');
      return { uninstalled: ids.map(id => select.get(id, characterId) as InventoryItem) };
    })();
  }

  // ── Shields (#286) ─────────────────────────────────────────────────────────

  /** Every owned shield row with its parsed HP (newest first). */
  private shieldRows(characterId: string): Array<{ row: InventoryItem; hp: ShieldHp }> {
    const rows = this.db.getDatabase()
      .prepare(`SELECT * FROM character_inventory WHERE character_id = ? AND item_category = 'armor' ORDER BY acquired_at DESC, id DESC`)
      .all(characterId) as InventoryItem[];
    const result: Array<{ row: InventoryItem; hp: ShieldHp }> = [];
    for (const row of rows) {
      const hp = shieldRowHp(row);
      if (hp) result.push({ row, hp });
    }
    return result;
  }

  /** Owned shields and their repair hints (Core Rulebook PDF p.480), built in one pass, same order. */
  getShieldStatus(characterId: string): {
    shields: ShieldSummary[];
    shield_repair: Array<{ inventory_id: string; hint: ItemRepairHint | null }>;
  } {
    const shields: ShieldSummary[] = [];
    const shield_repair: Array<{ inventory_id: string; hint: ItemRepairHint | null }> = [];
    for (const { row, hp } of this.shieldRows(characterId)) {
      shields.push({ inventory_id: row.id, name: row.item_name, current: hp.current, max: hp.max, equipped: row.equipped === 1 });
      shield_repair.push({ inventory_id: row.id, hint: itemRepairHint(row.item_data) });
    }
    return { shields, shield_repair };
  }

  /**
   * Repair one owned shield to max HP (Core Rulebook PDF p.723 "until repaired if inorganic"; p.480 Item
   * Repair "to perfect condition"). The TECH check, DV and time are not enforced. Equip state is untouched.
   * A full shield is a no-op (no write). Read and write happen in one transaction.
   */
  repairShield(characterId: string, inventoryId: string): ShieldRepairResult {
    return this.db.getDatabase().transaction(() => {
      const row = this.db.getDatabase()
        .prepare('SELECT * FROM character_inventory WHERE id = ? AND character_id = ?')
        .get(inventoryId, characterId) as InventoryItem | undefined;
      if (!row) throw new NotFoundError('Inventory item');
      const hp = shieldRowHp(row);
      if (!hp) throw new ValidationError('Item is not a shield');

      const parsed = JSON.parse(row.item_data) as Record<string, unknown>;
      const result: ShieldRepairResult = {
        inventory_id: row.id,
        name: row.item_name,
        hp_before: hp.current,
        hp_after: hp.max,
        hp_max: hp.max,
        repaired: hp.current !== hp.max,
        hint: itemRepairHint(parsed),
      };
      if (!result.repaired) return result;

      // Dropping current_hp means full HP (same shape as a fresh purchase).
      const itemJson = catalogItemJson(parsed);
      // SEC: T4 — re-check the 4KB cap (snapshot restore does not enforce it)
      assertItemDataCap(itemJson);
      this.db.getDatabase()
        .prepare('UPDATE character_inventory SET item_data = ? WHERE id = ? AND character_id = ?')
        .run(itemJson, row.id, characterId);
      return result;
    })();
  }

  /**
   * Interpose the equipped shield: it takes the entire attack to its HP (Core Rulebook p.723).
   * Damage is floored and never negative, so HP can only go down; excess over 0 HP is lost.
   * The shield is read and written in one transaction. Throws ValidationError when no shield is
   * equipped or the equipped shield is at 0 HP.
   */
  damageEquippedShield(characterId: string, amount: number): ShieldInterposeResult {
    const dmg = Math.max(0, Math.floor(safeNumber(amount)));
    return this.db.getDatabase().transaction(() => {
      // Prefer slot 'shield', then newest; id breaks acquired_at ties (checkout rows share one timestamp).
      // `slot IS 'shield'` (not `=`) so a NULL slot (restored snapshot) sorts as 0, not NULL.
      const rows = this.db.getDatabase()
        .prepare(`SELECT * FROM character_inventory WHERE character_id = ? AND item_category = 'armor' AND equipped = 1
                  ORDER BY (slot IS 'shield') DESC, acquired_at DESC, id DESC`)
        .all(characterId) as InventoryItem[];
      let shield: InventoryItem | undefined;
      let hp: ShieldHp | null = null;
      for (const row of rows) {
        hp = shieldRowHp(row);
        if (hp) { shield = row; break; }
      }
      if (!shield || !hp) throw new ValidationError('No shield equipped');
      if (hp.destroyed) throw new ValidationError('Shield is destroyed');

      const hpAfter = Math.min(hp.max, Math.max(0, hp.current - dmg));
      const parsed = JSON.parse(shield.item_data) as Record<string, unknown>;
      const itemJson = JSON.stringify({ ...parsed, current_hp: hpAfter });
      // SEC: T4 — re-check the 4KB cap on the stored string
      assertItemDataCap(itemJson);
      this.db.getDatabase()
        .prepare('UPDATE character_inventory SET item_data = ? WHERE id = ? AND character_id = ?')
        .run(itemJson, shield.id, characterId);
      return {
        inventory_id: shield.id,
        name: shield.item_name,
        hp_before: hp.current,
        hp_after: hpAfter,
        hp_max: hp.max,
        absorbed: hp.current - hpAfter,
        excess_lost: Math.max(0, dmg - hp.current),
        destroyed: hpAfter === 0,
      };
    })();
  }

  getTransactions(characterId: string): Transaction[] {
    return this.db.getDatabase()
      .prepare('SELECT * FROM character_transactions WHERE character_id = ? ORDER BY created_at DESC LIMIT 100')
      .all(characterId) as Transaction[];
  }

  // ── Wishlist ───────────────────────────────────────────────────────────────

  getWishlist(characterId: string): WishlistItem[] {
    return this.db.getDatabase()
      .prepare('SELECT * FROM character_wishlist WHERE character_id = ? ORDER BY added_at DESC')
      .all(characterId) as WishlistItem[];
  }

  addWishlistItem(characterId: string, itemKey: string): WishlistItem {
    // Server derives item_name and item_data — never trust client-supplied values
    const result = this.gameDataService.getItemByKey(itemKey);
    if (!result) throw new NotFoundError('Catalog item');

    // SEC: T4 — enforce 4KB cap on item_data JSON
    const itemJson = JSON.stringify(result.item);
    assertItemDataCap(itemJson);

    const itemName = typeof result.item.name === 'string' ? result.item.name : itemKey;
    const now = new Date().toISOString();
    const id = uuidv4();

    // UNIQUE(character_id, item_key) — duplicate adds are silently ignored
    this.db.getDatabase().prepare(`
      INSERT OR IGNORE INTO character_wishlist (id, character_id, item_key, item_name, item_data, added_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, characterId, itemKey, itemName, itemJson, now);

    // Return the row (may be pre-existing if already wishlisted)
    const row = this.db.getDatabase()
      .prepare('SELECT * FROM character_wishlist WHERE character_id = ? AND item_key = ?')
      .get(characterId, itemKey) as WishlistItem;
    return row;
  }

  removeWishlistItem(characterId: string, wishlistId: string): void {
    const result = this.db.getDatabase()
      .prepare('DELETE FROM character_wishlist WHERE id = ? AND character_id = ?')
      .run(wishlistId, characterId);
    if (result.changes === 0) throw new NotFoundError('Wishlist item');
  }

  // ── Character Creation Seeding ─────────────────────────────────────────────

  /**
   * Seed character_money and character_inventory from creation wizard data.
   * Called synchronously after character INSERT in CharacterManager.create().
   * All DB ops are inside a single transaction — synchronous (better-sqlite3 requirement).
   * Idempotent: INSERT OR IGNORE on character_money; guard on inventory count prevents duplication.
   */
  seedFromCreation(characterId: string, data: CyberpunkCharacter): void {
    this.db.getDatabase().transaction(() => {
      // Idempotency guard: skip if inventory rows already exist for this character
      const existing = this.db.getDatabase()
        .prepare('SELECT COUNT(*) as count FROM character_inventory WHERE character_id = ?')
        .get(characterId) as { count: number };
      if (existing.count > 0) return;

      // Wizard shield: client sends only the name; the row is the server-resolved catalog shield, owned but not
      // equipped (equipping is an Action, p.723). The wizard already deducted the cost from money, so there is no second
      // charge. Resolved before the money row: a name that does not seed as a catalog shield is refunded at its catalog
      // cost; with no catalog entry the cost the wizard charged is unknown, so the create is rejected (never dropped).
      const shieldName = data.armor && typeof data.armor === 'object' ? (data.armor as CharacterArmor).shield_name : undefined;
      let shieldSeed: { json: string; name: string; cost: number | null } | null = null;
      let shieldRefund = 0;
      if (typeof shieldName === 'string' && shieldName.length > 0) {
        const catalogShield = this.gameDataService.getItemByKey(`armor:${shieldName}`);
        const cost = catalogShield && validCost(catalogShield.item.cost) ? catalogShield.item.cost : null;
        const shieldJson = catalogShield ? catalogItemJson(catalogShield.item) : '';
        if (catalogShield && catalogShield.catalogCategory === 'armor' && isShield(catalogShield.item) && !exceedsItemDataCap(shieldJson)) {
          const catalogName = typeof catalogShield.item.name === 'string' ? catalogShield.item.name : shieldName;
          shieldSeed = { json: shieldJson, name: catalogName, cost };
        } else if (cost !== null) {
          console.warn(`[InventoryService] Wizard shield ${sanitizeLog(shieldName)} is not a catalog shield; not seeded, cost refunded`); // nosemgrep: unsafe-formatstring
          shieldRefund = cost;
        } else {
          console.warn(`[InventoryService] Wizard shield ${sanitizeLog(shieldName)} is not in the catalog; character creation rejected`); // nosemgrep: unsafe-formatstring
          throw new ValidationError('Selected shield is not in the catalog. Choose the shield again.');
        }
      }

      // Use data.money if the wizard set it; otherwise default to full equipment budget. A shield refund never lifts the
      // balance above the schema's money cap.
      const startingBalance = Math.min((data.money ?? EQUIPMENT_BUDGET) + shieldRefund, MAX_CHARACTER_MONEY);
      const now = new Date().toISOString();

      // INSERT OR IGNORE: safe for lazy migration calls on pre-existing characters
      this.db.getDatabase().prepare(`
        INSERT OR IGNORE INTO character_money (character_id, balance, updated_at)
        VALUES (?, ?, ?)
      `).run(characterId, Math.max(0, startingBalance), now);

      // Seed weapons (skip string-only items — no structured data or catalog match)
      for (const weapon of data.weapons ?? []) {
        if (typeof weapon === 'string') continue;
        const itemJson = JSON.stringify(weapon);
        if (exceedsItemDataCap(itemJson)) continue;
        const weaponKey = `weapons:${weapon.name}`;
        const catalogEntry = this.gameDataService.getItemByKey(weaponKey);
        const purchasePrice = catalogEntry ? (catalogEntry.item.cost as number | undefined) ?? null : null;
        this.db.getDatabase().prepare(`
          INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at)
          VALUES (?, ?, ?, ?, 'weapon', ?, 1, ?, ?)
        `).run(uuidv4(), characterId, weaponKey, weapon.name, itemJson, purchasePrice, now);
      }

      // Seed armor — one row per slot (head and body may be different items)
      if (data.armor && typeof data.armor === 'object') {
        // shield_name is destructured out so the head/body rows below never carry it (#286).
        const { shield_name: _shieldName, ...armorData } = data.armor as CharacterArmor;
        const headName = armorData.head_name;
        const bodyName = armorData.body_name;

        type SeedEntry = { slot: string; name: string };
        let armorEntries: SeedEntry[];

        // Determine set status via catalog lookup (is_set: true means covers both slots simultaneously).
        // Fallback: if catalog has no entry (e.g. expansion not loaded in test env), same name in
        // both slots is assumed to be a set item (legacy heuristic).
        const isSet = (() => {
          if (!headName || headName !== bodyName) return false;
          const catalogEntry = this.gameDataService.getItemByKey(`armor:${headName}`);
          if (!catalogEntry) return true; // No catalog entry — treat same-name pair as set
          return (catalogEntry.item as Record<string, unknown>)?.is_set === true;
        })();

        if (isSet && headName) {
          // Full-body set (e.g. Bodyweight Suit) — one row, slot='set'
          armorEntries = [{ slot: 'set', name: headName }];
        } else {
          armorEntries = [
            headName ? { slot: 'head', name: headName } : null,
            bodyName ? { slot: 'body', name: bodyName } : null,
          ].filter((e): e is SeedEntry => e !== null);
        }

        for (const entry of armorEntries) {
          const armorItemKey = `armor:${entry.name}`;
          const catalogEntry = this.gameDataService.getItemByKey(armorItemKey);
          const purchasePrice = catalogEntry ? (catalogEntry.item.cost as number | undefined) ?? null : null;
          const entryJson = JSON.stringify({ ...armorData, slot: entry.slot });
          if (exceedsItemDataCap(entryJson)) continue;
          this.db.getDatabase().prepare(`
            INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, slot)
            VALUES (?, ?, ?, ?, 'armor', ?, 1, ?, ?, ?)
          `).run(uuidv4(), characterId, armorItemKey, entry.name, entryJson, purchasePrice, now, entry.slot);
        }

        // Wizard shield (resolved above, before the money row)
        if (shieldSeed) {
          this.db.getDatabase().prepare(`
            INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at)
            VALUES (?, ?, ?, ?, 'armor', ?, 1, ?, ?)
          `).run(uuidv4(), characterId, `armor:${shieldSeed.name}`, shieldSeed.name, shieldSeed.json, shieldSeed.cost, now);
        }
      }

      // Seed cyberware (skip string-only items)
      for (const cw of data.cyberware ?? []) {
        if (typeof cw === 'string') continue;
        const cwJson = JSON.stringify(cw);
        if (exceedsItemDataCap(cwJson)) continue;
        const cwKey = `cyberware:${cw.name}`;
        const cwCatalogEntry = this.gameDataService.getItemByKey(cwKey);
        const cwPurchasePrice = cwCatalogEntry ? (cwCatalogEntry.item.cost as number | undefined) ?? null : null;
        // #288: install state lives in the columns (same derivation as V33 and old-snapshot restore)
        const cwColumns = seededInstallColumns(cw);
        this.db.getDatabase().prepare(`
          INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
          VALUES (?, ?, ?, ?, 'cyberware', ?, 1, ?, ?, ?, ?)
        `).run(uuidv4(), characterId, cwKey, cw.name, cwJson, cwPurchasePrice, now, cwColumns.equipped, cwColumns.slot);
      }

      // gear is always string[] in CyberpunkCharacter — never seeded to inventory
      // (no cost, no structured data, no catalog match)

      // Record a seed transaction
      this.db.getDatabase().prepare(`
        INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, item_ids, created_at)
        VALUES (?, ?, 'seed', 0, ?, 'Character creation seeding', NULL, ?)
      `).run(uuidv4(), characterId, Math.max(0, startingBalance), now);
    })();
  }

  /**
   * Clone all inventory data from one character to another atomically.
   * Deletes existing data for `toId` first, then copies all rows from `fromId`.
   * Used when assigning a library character to a campaign (deep copy).
   */
  cloneInventory(fromId: string, toId: string): void {
    this.db.getDatabase().transaction(() => {
      const now = new Date().toISOString();

      // Clear existing data for target character
      this.db.getDatabase().prepare('DELETE FROM character_inventory WHERE character_id = ?').run(toId);
      this.db.getDatabase().prepare('DELETE FROM character_money WHERE character_id = ?').run(toId);
      this.db.getDatabase().prepare('DELETE FROM character_transactions WHERE character_id = ?').run(toId);
      this.db.getDatabase().prepare('DELETE FROM character_wishlist WHERE character_id = ?').run(toId);

      // Copy inventory items (including equipped/slot state)
      const items = this.db.getDatabase()
        .prepare('SELECT item_key, item_name, item_category, item_data, quantity, purchase_price, slot, equipped, acquired_at FROM character_inventory WHERE character_id = ?')
        .all(fromId) as Array<{ item_key: string; item_name: string; item_category: string; item_data: string | null; quantity: number; purchase_price: number | null; slot: string | null; equipped: 0 | 1; acquired_at: string }>;
      const insertItem = this.db.getDatabase().prepare(
        'INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, slot, equipped, acquired_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );
      for (const item of items) {
        insertItem.run(uuidv4(), toId, item.item_key, item.item_name, item.item_category, item.item_data, item.quantity, item.purchase_price, item.slot, item.equipped, item.acquired_at);
      }

      // Copy balance
      const money = this.db.getDatabase()
        .prepare('SELECT balance FROM character_money WHERE character_id = ?')
        .get(fromId) as { balance: number } | undefined;
      if (money !== undefined) {
        this.db.getDatabase().prepare(
          'INSERT INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?)'
        ).run(toId, money.balance, now);
      }

      // Copy transactions — normalize any type not in the CHECK constraint to 'adjustment'
      // (e.g. 'gm_grant' written by the ChatPanel mechanics dispatcher)
      const VALID_TXN_TYPES = new Set(['purchase', 'sell', 'adjustment', 'seed']);
      const txns = this.db.getDatabase()
        .prepare('SELECT type, amount, balance_after, description, item_ids, created_at FROM character_transactions WHERE character_id = ? ORDER BY created_at ASC')
        .all(fromId) as Array<{ type: string; amount: number; balance_after: number; description: string | null; item_ids: string | null; created_at: string }>;
      const insertTxn = this.db.getDatabase().prepare(
        'INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, item_ids, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      );
      for (const txn of txns) {
        const safeType = VALID_TXN_TYPES.has(txn.type) ? txn.type : 'adjustment';
        insertTxn.run(uuidv4(), toId, safeType, txn.amount, txn.balance_after, txn.description, txn.item_ids, txn.created_at);
      }

      // Copy wishlist
      const wishlist = this.db.getDatabase()
        .prepare('SELECT item_key, item_name, item_data, added_at FROM character_wishlist WHERE character_id = ?')
        .all(fromId) as Array<{ item_key: string; item_name: string; item_data: string | null; added_at: string }>;
      const insertWish = this.db.getDatabase().prepare(
        'INSERT INTO character_wishlist (id, character_id, item_key, item_name, item_data, added_at) VALUES (?, ?, ?, ?, ?, ?)'
      );
      for (const wish of wishlist) {
        insertWish.run(uuidv4(), toId, wish.item_key, wish.item_name, wish.item_data, wish.added_at);
      }
    })();
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  /**
   * Read balance inside a transaction. Returns 0 if no row exists yet.
   * Must be called within an active better-sqlite3 transaction context.
   */
  private getBalanceForUpdate(characterId: string): number {
    const row = this.db.getDatabase()
      .prepare('SELECT balance FROM character_money WHERE character_id = ?')
      .get(characterId) as { balance: number } | undefined;
    return row?.balance ?? 0;
  }
}
