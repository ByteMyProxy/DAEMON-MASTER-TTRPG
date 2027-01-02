import { readNpcBlock } from '../../../shared/combat/statBlocks.js';
import { readNpcRole } from '../../../shared/data/npcRole.js';
import { v4 as uuidv4 } from 'uuid';
import { isSide } from '../../../shared/data/cyberwareMounts.js';
import path from 'path';
import { readFileSync, statSync } from 'fs';
import fs from 'fs/promises';
import Ajv from 'ajv';
import { DatabaseService } from '../database/sqlite.js';
import { tableRules } from './tableRules.js';
import { CampaignManager } from './CampaignManager.js';
import { LLMClient } from '../llm/LLMClient.js';
import { untilDone } from '../../utils/untilDone.js';
import { writeJsonAtomic, holdFiles, readJson, swapFiles, validatePath, type Swap } from '../../utils/json.js';
import { hasSheet, assertQuiet, CampaignFiles, restoreCharacter, restoreChat, restoreFights, saveWhole } from './snapshotParts.js';
import { SNAPSHOT_ERRORS, WHOLE_CAMPAIGN_VERSION } from '../../../shared/rules/snapshot.js';
import { ValidationError, NotFoundError, ConflictError } from '../../../shared/errors.js';
import { WorldStateSchema } from '../../../shared/schemas/world-state.js';
import { SnapshotEnvelopeSchema } from '../../../shared/schemas/snapshot-envelope.js';
import { MAX_CHARACTER_DATA_LENGTH } from '../../../shared/schemas/character-library.js';
import type { Session, Snapshot, WorldState, SnapshotEnvelope, SnapshotRow, SnapshotInventory, SnapshotNpcState } from '../../../shared/types/session.js';
import { getDataDir } from '../../utils/dataDir.js';
import { legacyDeckLinks, type LinkRow } from '../../../shared/netrunning/deck.js';
import { shieldRowHp } from '../../../shared/data/shields.js';
import { isSeededCyberwareShape, seededInstallColumns } from '../../../shared/data/cyberwareInstall.js';
import { clearHumanity, copyHumanity } from '../../../shared/rules/cyberpsychosis.js';
import { asObject, ownValue, parseJsonObject } from '../../../shared/utils/rawObject.js';
import { readFacedowns } from '../../../shared/combat/facedown.js';
import { readStoredChart } from '../../../shared/rules/beatChart.js';
import { settleReputation } from '../../../shared/rules/reputation.js';
import { hasRole, isRole, readRoleRanks, storeRoleRanks, withRank } from '../../../shared/rules/roleRanks.js';
import { readLiving } from '../../../shared/rules/living.js';
import { undated } from '../../../shared/rules/settlement.js';
import { monthOf, readGameTime } from '../../../shared/rules/calendar.js';
import { fillLuck, SAME_GAME_SESSION_MS } from '../../../shared/rules/luck.js';
import { overlayAuthoritativeCharacterFields, restoreVitals } from '../../utils/characterOverlay.js';

/** #618: a snapshot from before the character came brings back an earlier date: what is paid now stays paid then. */
function redateLiving(db: ReturnType<DatabaseService['getDatabase']>, owner: { id: string; data: string }, time: string): void {
  const record = parseJsonObject(owner.data);
  const living = readLiving(record?.living);
  if (record && living) db.prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify({ ...record, living: undated(living, monthOf(time)) }), owner.id);
}

/** #628: the tables of the I.P. window, saved and put back row by row (`campaign_id` always comes from the snapshot's own row). */
const IP_TABLES = {
  ip_history: ['id', 'session_id', 'type', 'warrior_ip', 'socializer_ip', 'explorer_ip', 'roleplayer_ip', 'group_ip', 'total_ip', 'skill_name', 'skill_level_from', 'skill_level_to', 'notes', 'created_at'],
  ip_session_moments: ['id', 'session_id', 'playstyle', 'tier', 'note', 'created_at'],
  session_beats: ['id', 'session_id', 'type', 'description', 'outcome', 'created_at'],
} as const;
type IpTable = keyof typeof IP_TABLES;

const ipRows = (db: ReturnType<DatabaseService['getDatabase']>, table: IpTable, campaignId: string): SnapshotRow[] =>
  db.prepare(`SELECT ${IP_TABLES[table].join(', ')} FROM ${table} WHERE campaign_id = ? ORDER BY rowid`).all(campaignId) as SnapshotRow[]; // nosemgrep -- names from the constant above

/** The table as the snapshot has it. One from before #628 does not have it: then only what came since goes, and rows an earlier restore removed stay gone. */
function restoreIpTable(db: ReturnType<DatabaseService['getDatabase']>, table: IpTable, campaignId: string, envelope: SnapshotEnvelope): void {
  const rows = envelope.ip_state?.[table];
  if (!rows) {
    db.prepare(`DELETE FROM ${table} WHERE campaign_id = ? AND created_at > ?`).run(campaignId, envelope.captured_at); // nosemgrep -- names from the constant above
    return;
  }
  db.prepare(`DELETE FROM ${table} WHERE campaign_id = ?`).run(campaignId); // nosemgrep -- names from the constant above
  const columns = IP_TABLES[table];
  const insert = db.prepare(`INSERT INTO ${table} (campaign_id, ${columns.join(', ')}) VALUES (?${', ?'.repeat(columns.length)})`); // nosemgrep -- names from the constant above
  const known = db.prepare('SELECT 1 FROM sessions WHERE id = ? AND campaign_id = ?');
  for (const row of rows) {
    if (table === 'session_beats' && !known.get(row.session_id, campaignId)) continue; // belongs to a session an earlier restore removed
    insert.run(campaignId, ...columns.map((c) => row[c] ?? null));
  }
}

/**
 * #628: what I.P. was earned and spent on, back as the snapshot has it; what it lacks was not there then. The caller takes `ip_history` back with it,
 * so the balance and its history never disagree.
 */
function restoreProgress(wsCharacter: object, record: Record<string, unknown>): void {
  const [ip, skills] = [ownValue(wsCharacter, 'ip'), ownValue(wsCharacter, 'skills')];
  if (typeof ip === 'number' && ip >= 0 && ip <= Number.MAX_SAFE_INTEGER) record.ip = ip; else delete record.ip;
  if (Array.isArray(skills)) record.skills = skills; else delete record.skills;
  // #503: the Role goes back with its ranks, also to before a second one was bought; a file that shares no Role with the row changes neither
  const role = ownValue(wsCharacter, 'role');
  const was = readRoleRanks(wsCharacter);
  const has = readRoleRanks(record);
  if (!isRole(role) || !(hasRole(record, role) || was.some((r) => hasRole(record, r.role)))) return;
  // #501: a snapshot from before the record only has the rank: the first gains keep their choices
  const upTo = has.slice(0, has.findIndex((r) => r.role === role) + 1);
  const back = was.length > 0 && !Object.hasOwn(wsCharacter, 'role_ranks') ? withRank(upTo, role, was[was.length - 1].gains.length) : was;
  if (JSON.stringify(back) === JSON.stringify(has) && ownValue(record, 'role') === role) return; // the same: the row stays as the snapshot has it
  storeRoleRanks(record, back);
  record.role = role;
}

/**
 * #292: write the restored Humanity to the DB-verified owner row (inside the caller's transaction). Only called when
 * the restored world-state character is a non-null, non-array object; a valid value is set. Anything else removes
 * the key (absent = EMP x 10) only for `snapshot_version >= 4` envelopes; older snapshots leave the
 * stored Humanity untouched (#294). HP, Death Save and the sheet areas follow (#487, `restoreVitals`); only version 5
 * envelopes and later know the sheet areas, and 6 the home and Lifestyle (#616), so an older one never clears them. Unreadable `characters.data` is left unchanged.
 */
function restoreCharacterSheet(db: ReturnType<DatabaseService['getDatabase']>, owner: { id: string; data: string }, wsCharacter: object, version: number, progress = false): boolean {
  const record = parseJsonObject(owner.data);
  if (!record) return false;
  if (progress) restoreProgress(wsCharacter, record);
  if (!copyHumanity(wsCharacter, record) && version >= 4) clearHumanity(record); // #557: with the flag that goes with it
  restoreVitals(wsCharacter, record, version >= 5, version >= 6);
  clampHp(wsCharacter);
  const json = JSON.stringify(record);
  if (json.length > MAX_CHARACTER_DATA_LENGTH) throw new ValidationError('Character data exceeds size limit');
  const role = ownValue(record, 'role');
  db.prepare('UPDATE characters SET data = ?, role = COALESCE(?, role), updated_at = ? WHERE id = ?').run(json, isRole(role) ? role : null, new Date().toISOString(), owner.id);
  return true;
}

/** A damaged envelope never leaves the world state with more HP than its maximum, as in the row (#487). */
function clampHp(wsCharacter: object): void {
  const hp = asObject(ownValue(wsCharacter, 'hp')) as { current?: unknown; max?: unknown } | null;
  if (hp && typeof hp.current === 'number' && typeof hp.max === 'number') hp.current = Math.min(hp.current, hp.max);
}

const isCharacterObject = (v: unknown): v is object => v !== null && typeof v === 'object' && !Array.isArray(v);

const MAX_SNAPSHOT_SIZE_BYTES = 50 * 1024 * 1024; // 50MB

// M-1: Compile validators once at module level, not per request
const ajv = new Ajv();
const validateWorldState = ajv.compile(WorldStateSchema);
const validateSnapshotEnvelope = ajv.compile(SnapshotEnvelopeSchema);

// ── Snapshot inventory install columns (#288) ────────────────────────────────

type RestoredItem = { item: Record<string, unknown>; equipped: 0 | 1; slot: string | null };

function itemDataOf(item: Record<string, unknown>): string {
  return typeof item.item_data === 'string' ? item.item_data : '';
}

/** Slot allowed for a restored row: a side only on cyberware and, left or right, on a glove (#609), head/body/set/shield only on armor
 *  (shield only on a shield row), always NULL when unequipped. */
function restoredSlot(category: unknown, slot: unknown, equipped: number, itemData: string): string | null {
  if (equipped !== 1 || typeof slot !== 'string') return null;
  if (category === 'cyberware') return isSide(slot) ? slot : null;
  if (category === 'weapons' || category === 'weapon') return slot === 'left' || slot === 'right' ? slot : null;
  if (category === 'armor') {
    if (slot === 'head' || slot === 'body' || slot === 'set') return slot;
    if (slot === 'shield') return shieldRowHp({ item_category: 'armor', item_data: itemData }) ? 'shield' : null;
  }
  return null;
}

/** v4 trusts the captured columns (sanitized slot); older envelopes derive seeded cyberware from item_data and
 *  restore other cyberware owned but uninstalled (no side was captured, #294). */
function restoredInstallColumns(item: Record<string, unknown>, version: number): RestoredItem {
  const equipped: 0 | 1 = item.equipped === 1 ? 1 : 0;
  if (version >= 4) {
    return { item, equipped, slot: restoredSlot(item.item_category, item.slot, equipped, itemDataOf(item)) };
  }
  if (item.item_category === 'cyberware') {
    const parsed = parseJsonObject(itemDataOf(item));
    if (isSeededCyberwareShape(parsed)) return { item, ...seededInstallColumns(parsed) };
    return { item, equipped: 0, slot: null };
  }
  return { item, equipped, slot: null };
}

/** #567: programs of a snapshot from before deck links go on their deck, and a link to a deck that is not there is dropped. */
function linkDecks(rows: RestoredItem[]): RestoredItem[] {
  const { changed, added } = legacyDeckLinks(
    rows.filter((r) => r.item.item_category === 'programs' && typeof r.item.item_data === 'string')
      .map((r) => ({ ...r.item, equipped: r.equipped }) as unknown as LinkRow),
    uuidv4,
  );
  const byId = new Map(changed.map((r) => [r.id, r]));
  const restored = (item: LinkRow): RestoredItem => ({ item: item as unknown as Record<string, unknown>, equipped: item.equipped === 1 ? 1 : 0, slot: null });
  return [...rows.map((r) => {
    const link = byId.get(r.item.id as string);
    return link ? restored(link) : r;
  }), ...added.map(restored)];
}

/**
 * At most one equipped armor row per slot key: every equipped shield row keys on 'shield' whatever its slot,
 * other equipped armor keys on a non-NULL slot; NULL-slot non-shield armor (head+body, not a set) is exempt.
 * The earliest (acquired_at, id) is kept; the kept shield gets slot 'shield', the others are unequipped.
 */
function dedupeEquippedArmor(rows: RestoredItem[]): RestoredItem[] {
  const groups = new Map<string, RestoredItem[]>();
  for (const r of rows) {
    if (r.item.item_category !== 'armor' || r.equipped !== 1) continue;
    const key = shieldRowHp({ item_category: 'armor', item_data: itemDataOf(r.item) }) ? 'shield' : r.slot;
    if (key === null) continue;
    const group = groups.get(key) ?? [];
    group.push(r);
    groups.set(key, group);
  }
  const order = (r: RestoredItem) => `${String(r.item.acquired_at ?? '')}\u0000${String(r.item.id ?? '')}`;
  for (const [key, group] of groups) {
    group.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
    group.forEach((r, i) => {
      if (i === 0) {
        if (key === 'shield') r.slot = 'shield';
      } else {
        r.equipped = 0;
        r.slot = null;
      }
    });
  }
  return rows;
}

/** The chart of a snapshot, which can hold anything: rebuilt from what a chart may have, or none when it cannot be played (#632). */
function sanitizeBeatChart(raw: string | null | undefined): string | null {
  const chart = readStoredChart(raw);
  return chart && JSON.stringify(chart);
}

/** A damaged file is no object; the parser's message can hold a piece of it and is not passed on. */
function parsed(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

export class SessionManager {
  private db: DatabaseService;
  private campaignManager: CampaignManager;
  private dataDir: string;
  private llmClient?: LLMClient;

  /** What ends with a game session (#121); must not reject. */
  onGameOver?: (campaignId: string) => Promise<void>;

  constructor(
    db: DatabaseService,
    campaignManager: CampaignManager,
    dataDir: string = getDataDir(),
    llmClient?: LLMClient
  ) {
    this.db = db;
    this.campaignManager = campaignManager;
    this.dataDir = dataDir;
    this.llmClient = llmClient;
  }

  /**
   * Whether a session started now goes on with the same game (#488): the campaign was last played (its latest message,
   * else the session start) within `SAME_GAME_SESSION_MS`, in a session that is still open or that "New Chat" ended.
   * A new chat must not refill the Luck Pool; one opened days later must.
   */
  private continuesGame(campaignId: string, now: number): boolean {
    const last = this.db.getDatabase().prepare(
      `SELECT ended_at, end_reason,
              COALESCE((SELECT MAX(created_at) FROM messages WHERE session_id = sessions.id), started_at) AS played_at
       FROM sessions WHERE campaign_id = ? ORDER BY played_at DESC, started_at DESC LIMIT 1`
    ).get(campaignId) as { ended_at: string | null; end_reason: string | null; played_at: string } | undefined;
    if (!last || (last.ended_at !== null && last.end_reason !== 'new_chat')) return false;
    return now - Date.parse(last.played_at) < SAME_GAME_SESSION_MS;
  }

  /** Refills the campaign character's Luck Pool (#488, Core PDF p.131) inside the caller's transaction. */
  private refillLuck(campaignId: string): void {
    const row = this.db.getDatabase().prepare('SELECT id, data FROM characters WHERE campaign_id = ?')
      .get(campaignId) as { id: string; data: string } | undefined;
    const record = parseJsonObject(row?.data);
    if (!row || !record) return;
    fillLuck(record);
    if (JSON.stringify(record).length > MAX_CHARACTER_DATA_LENGTH) delete record.current_luck; // absent = full
    this.db.getDatabase().prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify(record), row.id);
  }

  /** Starts a session and, when a new game session begins, refills the Luck Pool in the same transaction (#488). */
  async startSession(campaignId: string): Promise<Session> {
    const campaign = await this.campaignManager.get(campaignId);
    if (!campaign) {
      throw new NotFoundError('Campaign');
    }

    const session: Session = {
      id: uuidv4(),
      campaign_id: campaignId,
      started_at: new Date().toISOString(),
      ended_at: null,
      summary: null,
      end_reason: null,
      name: null,
      name_locked: false
    };

    const stmt = this.db.getDatabase().prepare(`
      INSERT INTO sessions (id, campaign_id, started_at, ended_at, summary, end_reason, name, name_locked, beat_chart)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    let fresh = false;
    this.db.getDatabase().transaction(() => {
      fresh = !this.continuesGame(campaignId, Date.parse(session.started_at));
      if (fresh) this.refillLuck(campaignId);
      stmt.run(session.id, session.campaign_id, session.started_at, session.ended_at, session.summary, null, null, 0, null);
    })();

    const updateStmt = this.db.getDatabase().prepare(
      'UPDATE campaigns SET last_played = ? WHERE id = ?'
    );
    updateStmt.run(session.started_at, campaignId);

    if (fresh) await this.onGameOver?.(campaignId);
    // Every reader overlays the row, so a failed mirror only leaves a stale copy in the file.
    await this.campaignManager.mirrorCharacterSheet(campaignId)
      .catch(() => console.error('[session] world-state character mirror failed'));

    return session;
  }

  async endSession(sessionId: string, summary: string, endReason: 'new_chat' | 'manual' = 'manual'): Promise<void> {
    if (summary && summary.length > 5000) {
      throw new ValidationError('Session summary must be ≤5000 characters');
    }

    const session = this.db.getDatabase().prepare(
      'SELECT campaign_id FROM sessions WHERE id = ?'
    ).get(sessionId) as { campaign_id: string } | undefined;

    if (!session) {
      throw new NotFoundError('Session');
    }

    const endedAt = new Date().toISOString();
    this.db.getDatabase().prepare(`
      UPDATE sessions SET ended_at = ?, summary = ?, end_reason = ? WHERE id = ?
    `).run(endedAt, summary, endReason, sessionId);

    // Only increment session_count for intentional closes, not 'new_chat' branching
    if (endReason === 'manual') {
      this.db.getDatabase().prepare(
        'UPDATE campaigns SET session_count = session_count + 1 WHERE id = ?'
      ).run(session.campaign_id);
      await this.onGameOver?.(session.campaign_id);
    }

    // Fire non-blocking final auto-name on session end using summary
    if (summary && this.llmClient) {
      const llmClient = this.llmClient;
      // In a then: a failure here must not look like one of the end of the session
      void Promise.resolve().then(() => llmClient.complete(
        `Generate a brief, evocative title (3-7 words) for this Cyberpunk Red TTRPG session. Return only the title, no explanations.\n${tableRules(this.db, session.campaign_id)}`,
        `Session summary:\n\n${summary}\n\nGenerate only the title.`
      )).then(({ text }) => this.autoNameSession(sessionId, text.trim().slice(0, 100)))
        .catch(() => { /* non-critical */ });
    }
  }

  async saveSnapshot(campaignId: string, name: string): Promise<Snapshot> {
    if (!name || name.length < 1 || name.length > 100) {
      throw new ValidationError('Snapshot name must be 1-100 characters');
    }
    if (name.includes('/') || name.includes('\\') || name.includes('..') || name.includes('\0')) {
      throw new ValidationError('Snapshot name contains invalid characters');
    }

    const campaign = await this.campaignManager.get(campaignId);
    if (!campaign) {
      throw new NotFoundError('Campaign');
    }

    const campaignDir = path.join(this.dataDir, 'campaigns', campaignId); // nosemgrep: path-join-resolve-traversal -- campaignId validated by DB lookup above; writeJsonAtomic enforces containment via validatePath
    const files = new CampaignFiles(this.dataDir, campaignId);
    const names = files.names();
    let envelope!: SnapshotEnvelope;
    await holdFiles(files.held(names), async () => {
      const world = await readJson<WorldState>(files.world,
        { character: null, npcs: [], locations: [], facts: [], reputation: { base: 0 }, corpo_heat: { level: 0, decay: 0.1 } }, this.dataDir);
      // From here on without a wait: all of it is of one moment
      assertQuiet(this.db.getDatabase(), campaignId, files, names);
      envelope = this.capture(campaignId, world, files);
    }, this.dataDir);
    // What could not be restored is no snapshot
    if (!validateSnapshotEnvelope(envelope) || !validateWorldState(envelope.world_state)) {
      console.error('[session] snapshot not saved', ajv.errorsText(validateSnapshotEnvelope.errors ?? validateWorldState.errors));
      throw new ValidationError(SNAPSHOT_ERRORS.INVALID);
    }
    if (!hasSheet(envelope.whole!.character)) throw new ValidationError(SNAPSHOT_ERRORS.INVALID);
    if (Buffer.byteLength(JSON.stringify(envelope, null, 2)) > MAX_SNAPSHOT_SIZE_BYTES) throw new ValidationError(SNAPSHOT_ERRORS.TOO_LARGE);
    const capturedAt = envelope.captured_at;

    const timestamp = capturedAt.replace(/:/g, '-');
    const snapshotId = uuidv4();
    const filename = `${timestamp}_${name}.json`;
    const snapshotPath = path.join(campaignDir, 'saves', filename); // nosemgrep: path-join-resolve-traversal -- filename uses ISO timestamp + name validated (no /\.. chars) above; writeJsonAtomic enforces containment
    const relativePath = path.join('campaigns', campaignId, 'saves', filename); // nosemgrep: path-join-resolve-traversal

    await writeJsonAtomic(snapshotPath, envelope, this.dataDir);

    const snapshot: Snapshot = {
      id: snapshotId,
      campaign_id: campaignId,
      name,
      created_at: capturedAt,
      data_path: relativePath
    };

    const stmt = this.db.getDatabase().prepare(`
      INSERT INTO snapshots (id, campaign_id, name, created_at, data_path)
      VALUES (?, ?, ?, ?, ?)
    `);
    try {
      stmt.run(snapshot.id, snapshot.campaign_id, snapshot.name, snapshot.created_at, snapshot.data_path);
    } catch (error) {
      await fs.rm(snapshotPath, { force: true }).catch(() => undefined); // no row, no file: the campaign was deleted meanwhile, for one
      throw error;
    }

    return snapshot;
  }

  private capture(campaignId: string, worldState: WorldState, files: CampaignFiles): SnapshotEnvelope {
    const db = this.db.getDatabase();
    // #292: characters.data is authoritative for humanity and the IP fields; capture the overlaid character.
    if (worldState.character) {
      const owner = db.prepare('SELECT data FROM characters WHERE campaign_id = ?').get(campaignId) as { data: string } | undefined;
      if (owner) overlayAuthoritativeCharacterFields(worldState.character, owner.data);
    }

    // The active session, for a reader that knows no `whole`; version 7 is read back from there
    const sessionRow = db.prepare(
      'SELECT * FROM sessions WHERE campaign_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1'
    ).get(campaignId) as Session | undefined;
    // Capture inventory if a campaign-scoped character copy exists
    let inventory: SnapshotInventory | null = null;
    const campCharRow = db.prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaignId) as { id: string } | undefined;
    if (campCharRow) {
      const charId = campCharRow.id;
      const moneyRow = db.prepare('SELECT balance FROM character_money WHERE character_id = ?').get(charId) as { balance: number } | undefined;
      const balance = moneyRow?.balance ?? 0;
      const items = db.prepare(
        'SELECT id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot FROM character_inventory WHERE character_id = ?'
      ).all(charId) as unknown[];
      const transactions = db.prepare(
        'SELECT id, character_id, type, amount, balance_after, description, item_ids, created_at FROM character_transactions WHERE character_id = ? ORDER BY created_at ASC, rowid ASC'
      ).all(charId) as unknown[];
      const wishlist = db.prepare(
        'SELECT id, character_id, item_key, item_name, item_data, added_at FROM character_wishlist WHERE character_id = ?'
      ).all(charId) as unknown[];
      inventory = { character_id: charId, balance, items: items as Record<string, unknown>[], transactions: transactions as Record<string, unknown>[], wishlist: wishlist as Record<string, unknown>[] };
    }

    // Capture NPC state for full rollback on restore (V3+)
    const npcRows = db.prepare(
      'SELECT id, campaign_id, name, relationship, attitude_score, organization, position, ' +
      'first_met, last_interaction, backstory, personality_traits, plot_hooks, favors_owed, ' +
      'notes, stats, skills, created_by, ai_generated_at, tags, pinned, role, role_ability_rank, stat_block, fan, created_at, updated_at ' +
      'FROM npcs WHERE campaign_id = ?'
    ).all(campaignId) as Record<string, unknown>[];
    const npcRelations = db.prepare(
      'SELECT id, campaign_id, source_npc_id, target_npc_id, target_label, relation_type, ' +
      'attitude_score, description, visibility, pinned, created_at FROM npc_relations WHERE campaign_id = ?'
    ).all(campaignId) as Record<string, unknown>[];
    const npcInteractions = db.prepare(
      'SELECT id, campaign_id, npc_id, session_id, summary, outcome, created_at ' +
      'FROM npc_interactions WHERE campaign_id = ?'
    ).all(campaignId) as Record<string, unknown>[];
    const campaignIntel = db.prepare(
      'SELECT id, campaign_id, source, source_ref, description, estimated_value, loot_type, ' +
      'hot, acquired_at, attributed_npc_id, attributed_at, resolved_at, created_at ' +
      'FROM campaign_intel WHERE campaign_id = ?'
    ).all(campaignId) as Record<string, unknown>[];
    const npcState: SnapshotNpcState = {
      npcs: npcRows,
      npc_relations: npcRelations,
      npc_interactions: npcInteractions,
      campaign_intel: campaignIntel,
    };

    const capturedAt = new Date().toISOString();
    const envelope: SnapshotEnvelope = {
      snapshot_version: WHOLE_CAMPAIGN_VERSION,
      captured_at: capturedAt,
      world_state: worldState,
      session: sessionRow ?? null,
      messages: [],
      whole: saveWhole(db, campaignId, files),
      inventory,
      netrun_state: worldState.netrun_state ?? null,
      npc_state: npcState,
      game_time: this.campaignTime(campaignId), // #618
      ip_state: { ip_history: ipRows(db, 'ip_history', campaignId), ip_session_moments: ipRows(db, 'ip_session_moments', campaignId), session_beats: ipRows(db, 'session_beats', campaignId) }, // #628
      facedown: (db.prepare('SELECT facedown FROM campaigns WHERE id = ?').pluck().get(campaignId) as string | null | undefined) ?? null, // #626
    };
    return envelope;
  }

  async restoreSnapshot(snapshotId: string, campaignId: string): Promise<void> {
    const snapshot = this.db.getDatabase().prepare(
      'SELECT * FROM snapshots WHERE id = ?'
    ).get(snapshotId) as Snapshot | undefined;

    if (!snapshot) {
      throw new NotFoundError('Snapshot');
    }

    // Verify campaign ownership (IDOR guard)
    if (snapshot.campaign_id !== campaignId) {
      throw new NotFoundError('Snapshot');
    }

    const content = this.readSnapshot(snapshot);
    const files = new CampaignFiles(this.dataDir, campaignId);
    const whole = content.envelope?.whole;
    const names = whole ? [...new Set([...files.names(), ...whole.files.architectures.map((a) => a.name)])] : files.names();
    await holdFiles(whole ? files.held(names) : [files.world], async () => {
      assertQuiet(this.db.getDatabase(), campaignId, files, names);
      this.apply(snapshot, content, files);
    }, this.dataDir);
  }

  /** At startup, before anything plays: a restore that was cut off between the files and the database is done again from its file. Answers the campaigns that `afterRestore` is due for. */
  resumeRestores(): string[] {
    const db = this.db.getDatabase();
    const cut = db.prepare('SELECT s.* FROM campaigns c JOIN snapshots s ON s.id = c.restoring AND s.campaign_id = c.id').all() as Snapshot[];
    const done: string[] = [];
    for (const snapshot of cut) {
      try {
        this.apply(snapshot, this.readSnapshot(snapshot), new CampaignFiles(this.dataDir, snapshot.campaign_id));
        done.push(snapshot.campaign_id);
      } catch {
        console.error('[session] a snapshot that was being restored could not be finished');
      }
    }
    db.prepare('UPDATE campaigns SET restoring = NULL WHERE restoring IS NOT NULL').run(); // never again later: what is played from here on would be lost
    return done;
  }

  /** The checked content of a snapshot: an envelope, or only a world state (version 1). */
  private readSnapshot(snapshot: Snapshot): { envelope?: SnapshotEnvelope; world: WorldState } {
    const snapshotPath = path.join(this.dataDir, snapshot.data_path); // nosemgrep: path-join-resolve-traversal -- data_path written by saveSnapshot (server-controlled); validatePath confines it
    validatePath(snapshotPath, this.dataDir);

    // File size guard (M-1: prevent memory exhaustion from oversized files)
    const stat = statSync(snapshotPath, { throwIfNoEntry: false });
    if (!stat) throw new ValidationError('Snapshot data not found');
    if (stat.size > MAX_SNAPSHOT_SIZE_BYTES) throw new ValidationError('Snapshot file too large');
    const rawData = parsed(readFileSync(snapshotPath, 'utf8'));
    if (typeof rawData !== 'object' || rawData === null) throw new ValidationError('Snapshot data not found');

    // V1 path — backward compat: a raw WorldState
    if (!('snapshot_version' in rawData)) {
      settleReputation(rawData);
      if (!validateWorldState(rawData)) {
        console.error('[session] snapshot world state invalid', ajv.errorsText(validateWorldState.errors));
        throw new ValidationError('Invalid snapshot');
      }
      return { world: rawData as WorldState };
    }
    if (!validateSnapshotEnvelope(rawData)) {
      // Ajv detail stays in the server log; the client gets fixed text
      console.error('[session] snapshot envelope invalid', ajv.errorsText(validateSnapshotEnvelope.errors));
      throw new ValidationError('Invalid snapshot envelope');
    }
    const envelope = rawData as unknown as SnapshotEnvelope;
    settleReputation(envelope.world_state); // #625: a snapshot from before it can hold any number
    if (!validateWorldState(envelope.world_state)) {
      console.error('[session] snapshot world state invalid', ajv.errorsText(validateWorldState.errors));
      throw new ValidationError('Invalid world state in snapshot');
    }
    // Validate captured_at is a parseable date before using in SQL
    if (isNaN(new Date(envelope.captured_at).getTime())) throw new ValidationError('Invalid captured_at timestamp in snapshot');
    if (envelope.snapshot_version < WHOLE_CAMPAIGN_VERSION) delete envelope.whole;
    const architectures = envelope.whole?.files.architectures ?? [];
    if (new Set(architectures.map((a) => a.name)).size !== architectures.length) throw new ValidationError('Invalid snapshot envelope');
    return { envelope, world: envelope.world_state };
  }

  /**
   * #812: all of it or nothing, without a wait. The files are the last step of the transaction; a crash between them and the commit leaves
   * `campaigns.restoring`, and the next start does it again. Holding the files (at startup nobody else is there).
   */
  private apply(snapshot: Snapshot, { envelope, world }: { envelope?: SnapshotEnvelope; world: WorldState }, files: CampaignFiles): void {
    const db = this.db.getDatabase();
    const campaignId = snapshot.campaign_id;
    const mark = db.prepare('UPDATE campaigns SET restoring = ? WHERE id = ?');
    let swap: Swap | undefined;
    mark.run(snapshot.id, campaignId);
    try {
      db.transaction(() => {
        db.prepare('DELETE FROM turn_undo WHERE campaign_id = ?').run(campaignId); // #789: nothing older comes back over it
        if (envelope) {
          this.restoreRows(snapshot, envelope);
        } else {
          // #292: the Humanity of a version 1 file goes to the DB-verified owner row
          const owner = db.prepare('SELECT id, data FROM characters WHERE campaign_id = ?').get(campaignId) as { id: string; data: string } | undefined;
          if (owner && isCharacterObject(world.character)) restoreCharacterSheet(db, owner, world.character, 1);
        }
        mark.run(null, campaignId);
        swap = swapFiles([
          { path: files.world, content: JSON.stringify(this.withoutEndedMinutes(campaignId, world), null, 2) },
          ...(envelope?.whole ? files.back(envelope.whole.files) : []),
        ], this.dataDir);
      })();
    } catch (error) {
      try {
        swap?.putBack(); // the files were changed and the database was not
      } finally {
        untilDone(() => { mark.run(null, campaignId); }); // a mark that stays would restore over what is played from here on
      }
      throw error;
    }
    swap?.done();
  }

  /** The database part, in the caller's transaction. */
  private restoreRows(snapshot: Snapshot, envelope: SnapshotEnvelope): void {
    const db = this.db.getDatabase();
    // #618: a snapshot from before the calendar leaves the date alone
    if (envelope.game_time !== undefined) db.prepare('UPDATE campaigns SET game_time = ? WHERE id = ?').run(readGameTime(envelope.game_time), snapshot.campaign_id);
    // #626: one from before the Facedowns leaves them alone
    if (envelope.facedown !== undefined) db.prepare('UPDATE campaigns SET facedown = ? WHERE id = ?').run(envelope.facedown === null ? null : JSON.stringify(readFacedowns(envelope.facedown)), snapshot.campaign_id);
    const { whole } = envelope;
    const characterId = () => (db.prepare('SELECT id FROM characters WHERE campaign_id = ?').get(snapshot.campaign_id) as { id: string } | undefined)?.id;
    const before = characterId();
    if (whole) restoreCharacter(db, snapshot.campaign_id, whole);
    // An older snapshot knows only its own session: those created after it go (cascade deletes their messages)
    else db.prepare('DELETE FROM sessions WHERE campaign_id = ? AND started_at > ?').run(snapshot.campaign_id, envelope.captured_at);

    // NPC state: V3 snapshots carry full NPC data — do a complete replace.
    // V2 snapshots fall back to timestamp-based trim (handles new NPCs only,
    // not field-level updates — accepted limitation of the V2 format).
    if (envelope.npc_state) {
      // Full replace: wipe current NPC state for campaign and re-insert from snapshot.
      // Delete in dependency order (intel + interactions + relations before npcs).
      db.prepare('DELETE FROM campaign_intel WHERE campaign_id = ?').run(snapshot.campaign_id);
      db.prepare('DELETE FROM npc_interactions WHERE campaign_id = ?').run(snapshot.campaign_id);
      db.prepare('DELETE FROM npc_relations WHERE campaign_id = ?').run(snapshot.campaign_id);
      // #615: a snapshot from before v59 does not know Roles: an NPC that is still here keeps theirs; #634: so it is with the stat block.
      // #504: a fan is one of this character: with another one than before nobody stays a fan that the file does not know
      const same = before === characterId();
      const stored = new Map((db.prepare('SELECT id, role, role_ability_rank, stat_block, fan FROM npcs WHERE campaign_id = ?')
        .all(snapshot.campaign_id) as Array<{ id: unknown; role: unknown; role_ability_rank: unknown; stat_block: unknown; fan: unknown }>).map((n) => [n.id, n]));
      db.prepare('DELETE FROM npcs WHERE campaign_id = ?').run(snapshot.campaign_id);

      const insertNpc = db.prepare(
        'INSERT INTO npcs (id, campaign_id, name, relationship, attitude_score, organization, position, ' +
        'first_met, last_interaction, backstory, personality_traits, plot_hooks, favors_owed, ' +
        'notes, stats, skills, created_by, ai_generated_at, tags, pinned, role, role_ability_rank, stat_block, fan, created_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );
      // The campaign comes from the snapshot row, never from the file, as for the session below
      for (const n of envelope.npc_state.npcs) {
        const from = Object.hasOwn(n, 'role') ? n : stored.get(n.id);
        const { role, role_ability_rank } = readNpcRole(from?.role, from?.role_ability_rank);
        const block = readNpcBlock((Object.hasOwn(n, 'stat_block') ? n : stored.get(n.id))?.stat_block);
        const fan = Object.hasOwn(n, 'fan') ? n.fan : same && stored.get(n.id)?.fan;
        insertNpc.run(n.id, snapshot.campaign_id, n.name, n.relationship, n.attitude_score, n.organization,
          n.position, n.first_met, n.last_interaction, n.backstory, n.personality_traits, n.plot_hooks,
          n.favors_owed, n.notes, n.stats, n.skills, n.created_by, n.ai_generated_at, n.tags,
          n.pinned, role, role_ability_rank, block && JSON.stringify(block), fan === 1 ? 1 : 0, n.created_at, n.updated_at);
      }

      const insertRel = db.prepare(
        'INSERT INTO npc_relations (id, campaign_id, source_npc_id, target_npc_id, target_label, ' +
        'relation_type, attitude_score, description, visibility, pinned, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );
      for (const r of envelope.npc_state.npc_relations) {
        insertRel.run(r.id, snapshot.campaign_id, r.source_npc_id, r.target_npc_id, r.target_label,
          r.relation_type, r.attitude_score, r.description, r.visibility, r.pinned, r.created_at);
      }

      const insertInt = db.prepare(
        'INSERT INTO npc_interactions (id, campaign_id, npc_id, session_id, summary, outcome, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      for (const i of envelope.npc_state.npc_interactions) {
        insertInt.run(i.id, snapshot.campaign_id, i.npc_id, i.session_id, i.summary, i.outcome, i.created_at);
      }

      const insertIntel = db.prepare(
        'INSERT INTO campaign_intel (id, campaign_id, source, source_ref, description, estimated_value, ' +
        'loot_type, hot, acquired_at, attributed_npc_id, attributed_at, resolved_at, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );
      for (const intel of envelope.npc_state.campaign_intel) {
        insertIntel.run(intel.id, snapshot.campaign_id, intel.source, intel.source_ref, intel.description,
          intel.estimated_value, intel.loot_type, intel.hot, intel.acquired_at,
          intel.attributed_npc_id, intel.attributed_at, intel.resolved_at, intel.created_at);
      }
    } else {
      // V2 fallback: trim only rows created after the snapshot point
      db.prepare('DELETE FROM npc_interactions WHERE campaign_id = ? AND created_at > ?').run(snapshot.campaign_id, envelope.captured_at);
      db.prepare('DELETE FROM npc_relations WHERE campaign_id = ? AND created_at > ?').run(snapshot.campaign_id, envelope.captured_at);
      db.prepare('DELETE FROM npcs WHERE campaign_id = ? AND created_at > ?').run(snapshot.campaign_id, envelope.captured_at);
      db.prepare('DELETE FROM campaign_intel WHERE campaign_id = ? AND created_at > ?').run(snapshot.campaign_id, envelope.captured_at);
    }

    if (whole) {
      restoreChat(db, snapshot.campaign_id, whole.chat, sanitizeBeatChart);
      restoreFights(db, snapshot.campaign_id, whole.fights); // after the NPC records
    } else if (envelope.session) {
      // Check if the session from the snapshot still exists (it may have been clobbered above if it started after captured_at, but snapshot sessions should predate captured_at)
      const existingSession = db.prepare('SELECT id FROM sessions WHERE id = ? AND campaign_id = ?').get(envelope.session.id, snapshot.campaign_id) as { id: string } | undefined;
      if (existingSession) {
        // Reactivate: clear ended_at
        db.prepare(
          'UPDATE sessions SET ended_at = NULL, end_reason = NULL, name = ?, name_locked = ?, beat_chart = ? WHERE id = ?'
        ).run(envelope.session.name, envelope.session.name_locked ? 1 : 0, sanitizeBeatChart(envelope.session.beat_chart), envelope.session.id);
      } else {
        // Insert the session from the snapshot — use snapshot.campaign_id (DB-verified) not
        // envelope.session.campaign_id (from untrusted JSON file) to prevent field-level tampering.
        db.prepare(
          'INSERT INTO sessions (id, campaign_id, started_at, ended_at, summary, end_reason, name, name_locked, beat_chart) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(
          envelope.session.id,
          snapshot.campaign_id,
          envelope.session.started_at,
          null,
          envelope.session.summary,
          null,
          envelope.session.name,
          envelope.session.name_locked ? 1 : 0,
          sanitizeBeatChart(envelope.session.beat_chart)
        );
      }

      // Clear any remaining messages for this session, then bulk insert snapshot messages
      db.prepare('DELETE FROM messages WHERE session_id = ?').run(envelope.session.id);
      const insertMsg = db.prepare(
        'INSERT INTO messages (id, session_id, campaign_id, role, content, metadata_json, feedback_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      );
      for (const msg of envelope.messages) {
        insertMsg.run(msg.id, envelope.session.id, snapshot.campaign_id, msg.role, msg.content, msg.metadata_json, msg.feedback_json, msg.created_at);
      }
    }

    // DB-verified owner of the campaign (#288 LOW-3); #292 also writes its Humanity, with or without inventory.
    const owner = db.prepare('SELECT id, data FROM characters WHERE campaign_id = ?').get(snapshot.campaign_id) as { id: string; data: string } | undefined;

    // Restore inventory if present
    if (envelope.inventory) {
      // SEC (#288 LOW-3): the inventory must belong to the campaign's character (DB-verified campaign id).
      // Throwing here rolls back the whole restoreTxn; world-state.json is written only after it.
      if (!owner || envelope.inventory.character_id !== owner.id) {
        throw new ValidationError('Snapshot inventory does not belong to this campaign');
      }
      const characterId = owner.id;
      const { balance, items, transactions, wishlist } = envelope.inventory;

      db.prepare('DELETE FROM character_inventory WHERE character_id = ?').run(characterId);
      db.prepare('DELETE FROM character_transactions WHERE character_id = ?').run(characterId);
      db.prepare('DELETE FROM character_wishlist WHERE character_id = ?').run(characterId);

      const restoredItems = linkDecks(dedupeEquippedArmor(
        (items as Record<string, unknown>[]).map(item => restoredInstallColumns(item, envelope.snapshot_version))
      ));
      const insertItem = db.prepare(
        'INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );
      for (const { item, equipped, slot } of restoredItems) {
        insertItem.run(item.id, characterId, item.item_key, item.item_name, item.item_category, item.item_data, item.quantity, item.purchase_price ?? null, item.acquired_at, equipped, slot);
      }

      const insertTx = db.prepare(
        'INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, item_ids, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      );
      for (const tx of transactions as Record<string, unknown>[]) {
        insertTx.run(tx.id, characterId, tx.type, tx.amount, tx.balance_after, tx.description, tx.item_ids ?? null, tx.created_at);
      }

      const insertWish = db.prepare(
        'INSERT INTO character_wishlist (id, character_id, item_key, item_name, item_data, added_at) VALUES (?, ?, ?, ?, ?, ?)'
      );
      for (const w of wishlist as Record<string, unknown>[]) {
        insertWish.run(w.id, characterId, w.item_key, w.item_name, w.item_data, w.added_at);
      }

      // Update character balance in character_money (updated_at = captured_at for restore point consistency)
      db.prepare(
        'INSERT INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?) ON CONFLICT(character_id) DO UPDATE SET balance = excluded.balance, updated_at = excluded.updated_at'
      ).run(characterId, balance, envelope.captured_at);
    }

    // #292: Humanity is authoritative in characters.data; restore it with the world state (pending rolls untouched).
    let progressBack = !owner || !!whole; // #812: the character row came back as it was
    if (owner && isCharacterObject(envelope.world_state.character)) {
      // The inventory says whose snapshot it is; another character keeps their I.P., and then its history as well.
      // Before version 4 the sheet's I.P. was not read from the character row (#292), so it may be out of date and is left alone too.
      const known = !!envelope.inventory && envelope.snapshot_version >= 4;
      if (restoreCharacterSheet(db, owner, envelope.world_state.character, envelope.snapshot_version, known) && known) progressBack = true;
    } else if (owner && !whole && envelope.game_time !== undefined) {
      redateLiving(db, owner, readGameTime(envelope.game_time));
    }
    if (progressBack) restoreIpTable(db, 'ip_history', snapshot.campaign_id, envelope);
    // After the sessions: a beat needs its own
    restoreIpTable(db, 'ip_session_moments', snapshot.campaign_id, envelope);
    restoreIpTable(db, 'session_beats', snapshot.campaign_id, envelope);
  }

  private campaignTime(campaignId: string): string {
    const row = this.db.getDatabase().prepare('SELECT game_time FROM campaigns WHERE id = ?').get(campaignId) as { game_time: string | null } | undefined;
    return readGameTime(row?.game_time);
  }

  /** #584: a Critical Injury for a minute counts in the fight it was dealt in; restored after that fight it is over. */
  private withoutEndedMinutes(campaignId: string, world: WorldState): WorldState {
    const injuries = world.character?.critical_injuries;
    if (!Array.isArray(injuries) || !injuries.some((i) => i?.until)) return world;
    const fight = this.db.getDatabase().prepare("SELECT id FROM encounters WHERE campaign_id = ? AND status = 'active'").get(campaignId) as { id: string } | undefined;
    return { ...world, character: { ...world.character!, critical_injuries: injuries.filter((i) => !i?.until || i.until.encounter === fight?.id) } };
  }

  async getSession(sessionId: string): Promise<Session | null> {
    const row = this.db.getDatabase().prepare(
      'SELECT id, campaign_id, started_at, ended_at, summary, end_reason, name, name_locked, beat_chart FROM sessions WHERE id = ?'
    ).get(sessionId) as (Omit<Session, 'name_locked'> & { name_locked: number }) | undefined;
    if (!row) return null;
    return { ...row, name_locked: row.name_locked === 1 };
  }

  async getActiveSession(campaignId: string): Promise<Session | null> {
    const row = this.db.getDatabase().prepare(`
      SELECT id, campaign_id, started_at, ended_at, summary, end_reason, name, name_locked, beat_chart
      FROM sessions
      WHERE campaign_id = ? AND ended_at IS NULL
      ORDER BY started_at DESC
      LIMIT 1
    `).get(campaignId) as (Omit<Session, 'name_locked'> & { name_locked: number }) | undefined;
    if (!row) return null;
    return { ...row, name_locked: row.name_locked === 1 };
  }

  async listSessions(campaignId: string): Promise<Session[]> {
    const rows = this.db.getDatabase().prepare(`
      SELECT id, campaign_id, started_at, ended_at, summary, end_reason, name, name_locked, beat_chart
      FROM sessions WHERE campaign_id = ? ORDER BY started_at DESC
    `).all(campaignId) as (Omit<Session, 'name_locked'> & { name_locked: number })[];
    return rows.map(row => ({ ...row, name_locked: row.name_locked === 1 }));
  }

  async renameSession(sessionId: string, name: string): Promise<void> {
    this.db.getDatabase().prepare(
      'UPDATE sessions SET name = ?, name_locked = 1 WHERE id = ?'
    ).run(name, sessionId);
  }

  async autoNameSession(sessionId: string, name: string): Promise<void> {
    const safeName = name.slice(0, 100);
    this.db.getDatabase().prepare(
      'UPDATE sessions SET name = ? WHERE id = ? AND name_locked = 0'
    ).run(safeName, sessionId);
  }

  async reactivateSession(sessionId: string): Promise<Session> {
    const row = this.db.getDatabase().prepare(
      'SELECT id, campaign_id, started_at, ended_at, summary, end_reason, name, name_locked, beat_chart FROM sessions WHERE id = ?'
    ).get(sessionId) as (Omit<Session, 'name_locked'> & { name_locked: number }) | undefined;

    if (!row) {
      throw new NotFoundError('Session');
    }

    // Atomically: end any other active session for this campaign, then clear ended_at on target
    const db = this.db.getDatabase();
    const reactivateTxn = db.transaction(() => {
      db.prepare(
        'UPDATE sessions SET ended_at = ?, end_reason = ? WHERE campaign_id = ? AND ended_at IS NULL AND id != ?'
      ).run(new Date().toISOString(), 'new_chat', row.campaign_id, sessionId);

      db.prepare(
        'UPDATE sessions SET ended_at = NULL, end_reason = NULL WHERE id = ?'
      ).run(sessionId);
    });
    reactivateTxn();

    return { ...row, ended_at: null, end_reason: null, name_locked: row.name_locked === 1 };
  }

  async deleteSession(sessionId: string): Promise<void> {
    const session = this.db.getDatabase().prepare(
      'SELECT id, campaign_id, ended_at FROM sessions WHERE id = ?'
    ).get(sessionId) as { id: string; campaign_id: string; ended_at: string | null } | undefined;

    if (!session) {
      throw new NotFoundError('Session');
    }
    if (!session.ended_at) {
      throw new ConflictError('Cannot delete an active session');
    }

    const result = this.db.getDatabase().prepare(
      'DELETE FROM sessions WHERE id = ?'
    ).run(sessionId);

    if (result.changes === 0) {
      throw new NotFoundError('Session');
    }
  }

  async listSnapshots(campaignId: string): Promise<Snapshot[]> {
    const stmt = this.db.getDatabase().prepare(`
      SELECT * FROM snapshots WHERE campaign_id = ? ORDER BY created_at DESC
    `);
    return stmt.all(campaignId) as Snapshot[];
  }

  async deleteSnapshot(snapshotId: string, campaignId: string): Promise<void> {
    const snapshot = this.db.getDatabase().prepare(
      'SELECT * FROM snapshots WHERE id = ?'
    ).get(snapshotId) as Snapshot | undefined;
    if (!snapshot) throw new NotFoundError('Snapshot');

    // Verify campaign ownership (IDOR guard)
    if (snapshot.campaign_id !== campaignId) throw new NotFoundError('Snapshot');

    const snapshotPath = path.join(this.dataDir, snapshot.data_path); // nosemgrep: path-join-resolve-traversal

    // Path traversal guard — reuse existing validatePath utility
    validatePath(snapshotPath, this.dataDir);

    // Delete file (ignore if already missing)
    await fs.unlink(snapshotPath).catch(() => {});

    this.db.getDatabase().prepare('DELETE FROM snapshots WHERE id = ?').run(snapshotId);
  }
}
