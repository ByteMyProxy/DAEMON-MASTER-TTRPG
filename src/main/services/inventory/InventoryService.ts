import { v4 as uuidv4 } from 'uuid';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { ValidationError, NotFoundError } from '../../../shared/errors.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';

// Matches the wizard constant in compliance.ts
const EQUIPMENT_BUDGET = 2550;

// SEC: 4KB cap on item_data JSON snapshot per item (T4 from milestone)
const MAX_ITEM_DATA_BYTES = 4096;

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
      const resolved: Array<{ key: string; item: Record<string, unknown>; catalogCategory: string; quantity: number; cost: number }> = [];
      for (const req of items) {
        const result = this.gameDataService.getItemByKey(req.itemKey);
        if (!result) {
          throw new ValidationError(`Item not found: ${req.itemKey}`);
        }
        // SEC: T4 — enforce 4KB cap on item_data JSON (milestone requirement)
        const itemJson = JSON.stringify(result.item);
        if (itemJson.length > MAX_ITEM_DATA_BYTES) {
          throw new ValidationError(`Item data exceeds ${MAX_ITEM_DATA_BYTES} byte limit`);
        }
        const cost = typeof result.item.cost === 'number' ? result.item.cost : 0;
        total += cost * req.quantity;
        resolved.push({ key: req.itemKey, item: result.item, catalogCategory: result.catalogCategory, quantity: req.quantity, cost });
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

      // 4. Insert inventory items
      const itemIds: string[] = [];
      for (const r of resolved) {
        const id = uuidv4();
        itemIds.push(id);
        const row: InventoryItem = {
          id,
          character_id: characterId,
          item_key: r.key,
          item_name: typeof r.item.name === 'string' ? r.item.name : r.key,
          item_category: r.catalogCategory,
          item_data: JSON.stringify(r.item),
          quantity: r.quantity,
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

      // CP:R RAW: sell at full purchase price. NULL purchase_price defaults to 0.
      sellPrice = item.purchase_price ?? 0;

      const balance = this.getBalanceForUpdate(characterId);
      newBalance = balance + sellPrice;
      const now = new Date().toISOString();

      this.db.getDatabase().prepare(
        'INSERT OR REPLACE INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?)'
      ).run(characterId, newBalance, now);
      this.db.getDatabase().prepare('DELETE FROM character_inventory WHERE id = ? AND character_id = ?')
        .run(inventoryId, characterId);
      this.db.getDatabase().prepare(`
        INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, item_ids, created_at)
        VALUES (?, ?, 'sell', ?, ?, ?, ?, ?)
      `).run(uuidv4(), characterId, sellPrice, newBalance, `Sold ${item.item_name}`, JSON.stringify([inventoryId]), now);
    })();

    return { sellPrice: sellPrice!, newBalance: newBalance! };
  }

  /**
   * Toggle equipped state for an inventory item.
   * SEC: Filters by BOTH id AND character_id to prevent cross-character access.
   */
  setEquipped(characterId: string, inventoryId: string, equipped: boolean): InventoryItem {
    // SEC: ownership check — item must belong to this character
    const item = this.db.getDatabase()
      .prepare('SELECT * FROM character_inventory WHERE id = ? AND character_id = ?')
      .get(inventoryId, characterId) as InventoryItem | undefined;
    if (!item) throw new NotFoundError('Inventory item');

    this.db.getDatabase()
      .prepare('UPDATE character_inventory SET equipped = ? WHERE id = ? AND character_id = ?')
      .run(equipped ? 1 : 0, inventoryId, characterId);

    return { ...item, equipped: equipped ? 1 : 0 };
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
    if (itemJson.length > MAX_ITEM_DATA_BYTES) {
      throw new ValidationError(`Item data exceeds ${MAX_ITEM_DATA_BYTES} byte limit`);
    }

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

      // Use data.money if the wizard set it; otherwise default to full equipment budget
      const startingBalance = data.money ?? EQUIPMENT_BUDGET;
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
        if (itemJson.length > MAX_ITEM_DATA_BYTES) continue;
        const weaponKey = `weapons:${weapon.name}`;
        const catalogEntry = this.gameDataService.getItemByKey(weaponKey);
        const purchasePrice = catalogEntry ? (catalogEntry.item.cost as number | undefined) ?? null : null;
        this.db.getDatabase().prepare(`
          INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at)
          VALUES (?, ?, ?, ?, 'weapon', ?, 1, ?, ?)
        `).run(uuidv4(), characterId, weaponKey, weapon.name, itemJson, purchasePrice, now);
      }

      // Seed armor (skip string-only items)
      if (data.armor && typeof data.armor === 'object') {
        const armorJson = JSON.stringify(data.armor);
        if (armorJson.length <= MAX_ITEM_DATA_BYTES) {
          const armorName = (data.armor as { name?: string }).name;
          const armorItemKey = armorName ? `armor:${armorName}` : 'armor:equipped';
          const armorDisplayName = armorName ?? 'Armor';
          const armorCatalogEntry = armorName ? this.gameDataService.getItemByKey(armorItemKey) : undefined;
          const armorPurchasePrice = armorCatalogEntry ? (armorCatalogEntry.item.cost as number | undefined) ?? null : null;
          this.db.getDatabase().prepare(`
            INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at)
            VALUES (?, ?, ?, ?, 'armor', ?, 1, ?, ?)
          `).run(uuidv4(), characterId, armorItemKey, armorDisplayName, armorJson, armorPurchasePrice, now);
        }
      }

      // Seed cyberware (skip string-only items)
      for (const cw of data.cyberware ?? []) {
        if (typeof cw === 'string') continue;
        const cwJson = JSON.stringify(cw);
        if (cwJson.length > MAX_ITEM_DATA_BYTES) continue;
        const cwKey = `cyberware:${cw.name}`;
        const cwCatalogEntry = this.gameDataService.getItemByKey(cwKey);
        const cwPurchasePrice = cwCatalogEntry ? (cwCatalogEntry.item.cost as number | undefined) ?? null : null;
        this.db.getDatabase().prepare(`
          INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at)
          VALUES (?, ?, ?, ?, 'cyberware', ?, 1, ?, ?)
        `).run(uuidv4(), characterId, cwKey, cw.name, cwJson, cwPurchasePrice, now);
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
