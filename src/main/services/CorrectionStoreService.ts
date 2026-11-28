import { randomUUID } from 'crypto';
import type { DatabaseService } from './database/sqlite.js';
import type { GameDataCorrection, StaleReason } from '../../shared/types/rag.js';

export class CorrectionStoreService {
  constructor(private db: DatabaseService) {}

  // All SQL goes through db.getDatabase() since DatabaseService only exposes
  // getDatabase(): Database.Database, not prepare()/transaction() directly.

  insert(c: Omit<GameDataCorrection, 'id' | 'applied_at' | 'stale' | 'stale_reason' | 'correction_type' | 'item_json'>): GameDataCorrection {
    const id = randomUUID();
    const raw = this.db.getDatabase();
    raw.prepare(`
      INSERT INTO gamedata_corrections
        (id, sourcebook_slug, category, item_name, field, old_value, new_value,
         source, approved_at, applied_at, stale, stale_reason, correction_type, item_json)
      VALUES (?,?,?,?,?,?,?,?,?,NULL,0,NULL,'field_patch',NULL)
    `).run(id, c.sourcebook_slug, c.category, c.item_name, c.field,
           c.old_value, c.new_value, c.source, c.approved_at);
    return raw.prepare(`SELECT * FROM gamedata_corrections WHERE id = ?`).get(id) as GameDataCorrection;
  }

  insertUpsert(c: { sourcebook_slug: string; category: string; item_name: string; item_json: string; source: string }): GameDataCorrection {
    const id = randomUUID();
    const raw = this.db.getDatabase();
    raw.prepare(`
      INSERT INTO gamedata_corrections
        (id, sourcebook_slug, category, item_name, field, old_value, new_value,
         source, approved_at, applied_at, stale, stale_reason, correction_type, item_json)
      VALUES (?,?,?,?,'','','',?,?,NULL,0,NULL,'item_upsert',?)
    `).run(id, c.sourcebook_slug, c.category, c.item_name, c.source, new Date().toISOString(), c.item_json);
    return raw.prepare(`SELECT * FROM gamedata_corrections WHERE id = ?`).get(id) as GameDataCorrection;
  }

  insertRemove(c: { sourcebook_slug: string; category: string; item_name: string; source: string }): GameDataCorrection {
    const id = randomUUID();
    const raw = this.db.getDatabase();
    raw.prepare(`
      INSERT INTO gamedata_corrections
        (id, sourcebook_slug, category, item_name, field, old_value, new_value,
         source, approved_at, applied_at, stale, stale_reason, correction_type, item_json)
      VALUES (?,?,?,?,'','','',?,?,NULL,0,NULL,'item_remove',NULL)
    `).run(id, c.sourcebook_slug, c.category, c.item_name, c.source, new Date().toISOString());
    return raw.prepare(`SELECT * FROM gamedata_corrections WHERE id = ?`).get(id) as GameDataCorrection;
  }

  listActive(slug?: string, category?: string): GameDataCorrection[] {
    // Returns non-stale corrections, ordered so last approved_at wins on conflict
    let q = `SELECT * FROM gamedata_corrections WHERE stale = 0`;
    const params: string[] = [];
    if (slug) { q += ` AND sourcebook_slug = ?`; params.push(slug); }
    if (category) { q += ` AND category = ?`; params.push(category); }
    q += ` ORDER BY approved_at ASC`;
    return this.db.getDatabase().prepare(q).all(...params) as GameDataCorrection[];
  }

  list(slug?: string, category?: string): GameDataCorrection[] {
    // All corrections including stale — for admin GET endpoint
    let q = `SELECT * FROM gamedata_corrections WHERE 1=1`;
    const params: string[] = [];
    if (slug) { q += ` AND sourcebook_slug = ?`; params.push(slug); }
    if (category) { q += ` AND category = ?`; params.push(category); }
    q += ` ORDER BY approved_at DESC`;
    return this.db.getDatabase().prepare(q).all(...params) as GameDataCorrection[];
  }

  markStale(id: string, reason: StaleReason): void {
    this.db.getDatabase()
      .prepare(`UPDATE gamedata_corrections SET stale = 1, stale_reason = ? WHERE id = ?`)
      .run(reason, id);
  }

  markApplied(id: string): void {
    this.db.getDatabase()
      .prepare(`UPDATE gamedata_corrections SET applied_at = ? WHERE id = ?`)
      .run(new Date().toISOString(), id);
  }

  /** #359: remove every correction of a sourcebook name (all types, active and stale). Returns the row count. */
  deleteBySlug(slug: string): number {
    return this.db.getDatabase()
      .prepare(`DELETE FROM gamedata_corrections WHERE sourcebook_slug = ?`)
      .run(slug).changes;
  }

  delete(id: string): boolean {
    const r = this.db.getDatabase()
      .prepare(`DELETE FROM gamedata_corrections WHERE id = ?`)
      .run(id);
    return r.changes > 0;
  }
}
