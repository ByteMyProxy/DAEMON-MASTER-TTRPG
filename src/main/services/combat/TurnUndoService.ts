/**
 * #789: undo of the last Turn. When a Turn begins, `follow` keeps what the campaign was: the world state and the rows of the fight and the
 * character (`turn_undo`). `undo` puts all of it back, with the Architecture files the Turn changed (`turn_files`), and its dice come again in
 * the same order (`turn_dice`). There is one such point per campaign, always of the Turn that is going on: it is replaced when the Turn
 * moves on and gone with the fight, so nothing earlier can be undone. Everything is in the database; the service itself has no state.
 *
 * The world state is a file and the fight is SQLite: the files change as the last step of the transaction. A crash in between leaves `restoring`
 * set, and the next start does the whole undo again (`resume`).
 */
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import type { DatabaseService } from '../database/sqlite.js';
import { ConflictError } from '../../../shared/errors.js';
import { TURN_ERRORS } from '../../../shared/combat/combatants.js';
import { plainLine } from '../../../shared/combat/enemyTurn.js';
import { UNDO_ERRORS, undoNotice } from '../../../shared/combat/undo.js';
import type { ChatMessage, MessageMetadata } from '../../../shared/types/chat.js';
import type { WorldState } from '../../../shared/types/session.js';
import { getDataDir } from '../../utils/dataDir.js';
import { holdFiles, readJson, swapFiles, validatePath, type FileContent, type Swap } from '../../utils/json.js';
import { untilDone } from '../../utils/untilDone.js';
import { diceStream, isUnderWay, underWay } from '../../utils/turnDice.js';

type Row = Record<string, string | number | null>;

/** What is put back row by row: `encounter` or `character` is the owner. Parents first. */
const WHOLE = [
  { table: 'encounter_combatants', by: 'encounter_id', owner: 'encounter' },
  { table: 'character_money', by: 'character_id', owner: 'character' },
  { table: 'character_inventory', by: 'character_id', owner: 'character' },
  { table: 'cyberware_hl_pending', by: 'character_id', owner: 'character' },
] as const;

/** Tables that only grow: what the Turn added is removed again, in the chat only marked. */
const GROWING = [
  { table: 'messages', by: 'campaign_id', owner: 'campaign' },
  { table: 'ip_history', by: 'campaign_id', owner: 'campaign' },
  { table: 'ip_session_moments', by: 'campaign_id', owner: 'campaign' },
  { table: 'session_beats', by: 'campaign_id', owner: 'campaign' },
  { table: 'campaign_intel', by: 'campaign_id', owner: 'campaign' },
  { table: 'character_transactions', by: 'character_id', owner: 'character' },
] as const;

/** A row that was not there: takes the JSON list of the ids that were. */
const ADDED = 'id NOT IN (SELECT value FROM json_each(?))';

/** Columns that say when and which version, not what. */
const NOT_BACK = new Set(['id', 'campaign_id', 'status', 'created_at', 'turn_version', 'updated_at']);

interface Kept {
  encounter: Row;
  character: Row | null;
  whole: Record<string, Row[]>;
  /** #626: `campaigns.facedown`. */
  facedown: string | null;
  /** The rows there were, by id: a rowid is given again once the newest rows are deleted. */
  there: Record<string, string[]>;
}

interface Point { id: string; turn: string; world: string; rows: string; restoring: number }

/** Invented cap: a Turn with more dice than this can no longer be undone. */
const MAX_DICE = 2000;
const TURN_VERSION_MAX = 2147483647;

/** Until the answer is called, the GM is writing in the chat: that answer belongs to the Turn, so it has to be there before an undo. */
export const gmWrites = (campaignId: string): (() => void) => underWay(`gm/${campaignId}`);

/** The file text of a world state, as `updateJson` writes it. */
const fileText = (world: WorldState): string => JSON.stringify(world, null, 2);

export class TurnUndoService {
  constructor(private readonly database: DatabaseService, private readonly dataDir: string = getDataDir()) {}

  private get db() { return this.database.getDatabase(); }

  /** The Turn that is going on; null before Initiative, or while nobody has one. */
  now(campaignId: string): string | null {
    const row = this.db.prepare(`SELECT id, round, active_combatant_id AS active FROM encounters
      WHERE campaign_id = ? AND status = 'active' AND round IS NOT NULL AND active_combatant_id IS NOT NULL`).get(campaignId) as { id: string; round: number; active: string } | undefined;
    return row ? `${row.id}/${row.round}/${row.active}` : null;
  }

  /** At the end of a write that can move the Turn, in its transaction: a new Turn gets its point, the last one's is gone. Says whether one was kept. */
  follow(campaignId: string, before: string | null, world: WorldState): boolean {
    const turn = this.now(campaignId);
    if (turn === before) return false;
    this.drop(campaignId);
    if (turn !== null) this.keep(campaignId, turn, world);
    return turn !== null;
  }

  /** What the end of the last Turn wrote after the point was kept (the dive log of a run it ended) belongs to that Turn: the point is kept anew. */
  async keepAgain(campaignId: string): Promise<void> {
    const file = this.worldPath(campaignId);
    await holdFiles([file], async () => {
      const world = await readJson<WorldState | null>(file, null, this.dataDir);
      this.db.transaction(() => {
        const point = this.point(campaignId);
        const played = this.db.prepare('SELECT 1 FROM turn_dice WHERE campaign_id = ?').get(campaignId);
        if (!world || !point || played || point.turn !== this.now(campaignId)) return;
        this.drop(campaignId);
        this.keep(campaignId, point.turn, world);
      })();
    }, this.dataDir);
  }

  drop(campaignId: string): void {
    this.db.prepare('DELETE FROM turn_undo WHERE campaign_id = ?').run(campaignId);
  }

  /** Before an Architecture file changes, holding it: how it was when the Turn began. */
  keepFile(campaignId: string, file: string): void {
    const point = this.point(campaignId);
    if (!point || point.turn !== this.now(campaignId)) return;
    this.db.prepare('INSERT OR IGNORE INTO turn_files (campaign_id, path, content) VALUES (?, ?, ?)')
      .run(campaignId, path.relative(this.dataDir, file), this.read(file));
  }

  /** The die of this Turn that comes next, or a new one (`setDiceSource`). In the transaction of the roll: what did not happen used none. */
  readonly roll = (lo: number, hi: number, fresh: () => number): number => {
    const from = diceStream();
    if (!from) return fresh();
    const point = this.db.prepare(`SELECT campaign_id, turn FROM turn_undo WHERE restoring = 0
      AND campaign_id IN (@owner, (SELECT campaign_id FROM characters WHERE id = @owner))`).get({ owner: from.owner }) as { campaign_id: string; turn: string } | undefined;
    if (!point || point.turn !== this.now(point.campaign_id)) return fresh();
    const stream = this.streamName(from.stream, point);
    const again = this.db.prepare(`UPDATE turn_dice SET used = 1 WHERE n = (SELECT n FROM turn_dice
      WHERE campaign_id = ? AND stream = ? AND lo = ? AND hi = ? AND used = 0 ORDER BY n LIMIT 1) RETURNING value`)
      .get(point.campaign_id, stream, lo, hi) as { value: number } | undefined;
    if (again) return again.value;
    const value = fresh();
    const { dice } = this.db.prepare('SELECT COUNT(*) AS dice FROM turn_dice WHERE campaign_id = ?').get(point.campaign_id) as { dice: number };
    if (dice >= MAX_DICE) this.drop(point.campaign_id);
    else this.db.prepare('INSERT INTO turn_dice (campaign_id, stream, lo, hi, value) VALUES (?, ?, ?, ?, ?)').run(point.campaign_id, stream, lo, hi, value);
    return value;
  };

  /**
   * `action/<who>[/other/<foe>...]` with the id of who acts, so a Turn played by hand and by the GM, or a NET Action and an attack, meet the same dice.
   */
  private streamName(stream: string, point: { turn: string }): string {
    const [kind, who, ...rest] = stream.split('/');
    if (kind !== 'action') return stream;
    const [encounter, , active] = point.turn.split('/');
    const id = who === 'active' ? active
      : who === 'player' ? this.db.prepare("SELECT id FROM encounter_combatants WHERE encounter_id = ? AND kind = 'player'").pluck().get(encounter) as string | undefined ?? who
        : who;
    return ['action', id, ...rest].join('/');
  }

  /** Back to the beginning of the Turn that is going on. `expected` is the Turn the client saw; the notice goes into `sessionId`. */
  async undo(campaignId: string, expected: { activeId: string; version: number }, sessionId?: string): Promise<ChatMessage | undefined> {
    const files = this.files(campaignId).map((f) => f.path);
    let notice: ChatMessage | undefined;
    await holdFiles([this.worldPath(campaignId), ...files], async () => {
      if (isUnderWay(`gm/${campaignId}`)) throw new ConflictError(UNDO_ERRORS.GM_WRITING);
      const { character } = this.owners(campaignId);
      if (isUnderWay(campaignId) || (character !== null && isUnderWay(character))) throw new ConflictError(UNDO_ERRORS.BUSY);
      const live = this.db.prepare("SELECT active_combatant_id AS active, turn_version AS version FROM encounters WHERE campaign_id = ? AND status = 'active'")
        .get(campaignId) as { active: string | null; version: number } | undefined;
      const point = this.point(campaignId);
      if (!live || !point || point.restoring || point.turn !== this.now(campaignId)) throw new ConflictError(UNDO_ERRORS.NONE);
      if (live.active !== expected.activeId || live.version !== expected.version) throw new ConflictError(TURN_ERRORS.TURN_CHANGED);
      if (live.version >= TURN_VERSION_MAX) throw new ConflictError(TURN_ERRORS.TURN_LIMIT);
      // A file the Turn changed while this waited is not held
      if (this.files(campaignId).some((f) => !files.includes(f.path))) throw new ConflictError(TURN_ERRORS.TURN_CHANGED);
      if (this.untouched(campaignId, point)) throw new ConflictError(UNDO_ERRORS.NOTHING);
      const mark = this.db.prepare('UPDATE turn_undo SET restoring = ? WHERE campaign_id = ?');
      mark.run(1, campaignId);
      try {
        notice = this.restore(campaignId, point, sessionId);
      } catch (error) {
        untilDone(() => { mark.run(0, campaignId); });
        throw error;
      }
    }, this.dataDir);
    return notice;
  }

  /** At startup, before anything else plays: an undo that was cut off is done, and a point of an older version is dropped. */
  resume(): void {
    const cut = this.db.prepare('SELECT campaign_id FROM turn_undo WHERE restoring = 1').all() as { campaign_id: string }[];
    for (const { campaign_id } of cut) {
      try {
        this.restore(campaign_id, this.point(campaign_id)!);
      } catch {
        // Never again later: what is played from here on would be lost
        console.error('[undo] a Turn that was being taken back could not be finished');
        this.drop(campaign_id);
      }
    }
    this.db.prepare('DELETE FROM turn_undo WHERE schema <> ?').run(this.schema());
  }

  // ── The point ────────────────────────────────────────────────────────────

  private schema(): number {
    return (this.db.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number }).v;
  }

  private worldPath(campaignId: string): string {
    const file = path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- a UUID from the route or our own table; validatePath below confines it
    validatePath(file, this.dataDir);
    return file;
  }

  private read(file: string): string | null {
    try { return readFileSync(file, 'utf8'); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  private point(campaignId: string): Point | undefined {
    return this.db.prepare('SELECT id, turn, world, rows, restoring FROM turn_undo WHERE campaign_id = ?').get(campaignId) as Point | undefined;
  }

  private files(campaignId: string): FileContent[] {
    const rows = this.db.prepare('SELECT path, content FROM turn_files WHERE campaign_id = ? ORDER BY path').all(campaignId) as FileContent[];
    return rows.map((f) => ({ ...f, path: path.join(this.dataDir, f.path) })); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- written by keepFile; holdFiles and swapFiles confine it
  }

  private keep(campaignId: string, turn: string, world: WorldState): void {
    this.db.prepare('INSERT INTO turn_undo (campaign_id, id, turn, schema, world, rows) VALUES (?, ?, ?, ?, ?, ?)')
      .run(campaignId, randomUUID(), turn, this.schema(), fileText(world), JSON.stringify(this.collect(campaignId)));
  }

  private collect(campaignId: string): Kept {
    const encounter = this.db.prepare("SELECT * FROM encounters WHERE campaign_id = ? AND status = 'active'").get(campaignId) as Row;
    const character = (this.db.prepare('SELECT * FROM characters WHERE campaign_id = ?').get(campaignId) as Row | undefined) ?? null;
    delete character?.patron_hold; // #641: picked once, whatever is taken back
    const owners = { encounter: encounter.id, character: character?.id ?? null };
    return {
      encounter, character, facedown: this.db.prepare('SELECT facedown FROM campaigns WHERE id = ?').pluck().get(campaignId) as string | null,
      whole: Object.fromEntries(WHOLE.map(({ table, by, owner }) => [table, this.db.prepare(`SELECT * FROM ${table} WHERE ${by} = ? ORDER BY rowid`).all(owners[owner]) as Row[]])), // nosemgrep -- names from the constant above
      there: this.there(campaignId),
    };
  }

  private owners(campaignId: string): { campaign: string; character: string | null } {
    return { campaign: campaignId, character: (this.db.prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaignId) as { id: string } | undefined)?.id ?? null };
  }

  private there(campaignId: string): Record<string, string[]> {
    const owners = this.owners(campaignId);
    return Object.fromEntries(GROWING.map(({ table, by, owner }) => [table, this.db.prepare(`SELECT id FROM ${table} WHERE ${by} = ?`).pluck().all(owners[owner]) as string[]])); // nosemgrep -- names from the constant above
  }

  /** Nothing to take back: everything is as it was. */
  private untouched(campaignId: string, point: Point): boolean {
    const then = JSON.parse(point.rows) as Kept;
    const now = this.collect(campaignId);
    const plain = (k: Kept) => JSON.stringify([Object.entries(k.encounter).filter(([c]) => !NOT_BACK.has(c)), k.character, k.whole, k.facedown]);
    return plain(then) === plain(now) && this.read(this.worldPath(campaignId)) === point.world && this.files(campaignId).length === 0
      && GROWING.every(({ table, by, owner }) => !this.db.prepare(`SELECT 1 FROM ${table} WHERE ${by} = ? AND ${ADDED} LIMIT 1`) // nosemgrep -- names from the constant above
        .get(this.owners(campaignId)[owner], JSON.stringify(then.there[table])));
  }

  // ── Back ─────────────────────────────────────────────────────────────────

  /** All of it or nothing. Holding the files (at startup nobody else is there). */
  private restore(campaignId: string, point: Point, sessionId?: string): ChatMessage | undefined {
    const db = this.db;
    let swap: Swap | undefined;
    try {
      const notice = db.transaction(() => {
        const kept = JSON.parse(point.rows) as Kept;
        const live = db.prepare('SELECT turn_version FROM encounters WHERE id = ? AND campaign_id = ?').get(kept.encounter.id, campaignId) as { turn_version: number } | undefined;
        const { character } = this.owners(campaignId);
        if (!live || character !== (kept.character?.id ?? null)) throw new ConflictError(UNDO_ERRORS.NONE);

        // Never the version of then: whatever is still under way for this Turn has to notice
        this.update('encounters', { ...kept.encounter, turn_version: live.turn_version + 1 }, ['id', 'campaign_id', 'status', 'created_at', 'updated_at']);
        if (kept.character) this.update('characters', kept.character, ['id', 'campaign_id', 'created_at']);
        db.prepare('UPDATE campaigns SET facedown = ? WHERE id = ?').run(kept.facedown, campaignId);
        const owners = { encounter: kept.encounter.id, campaign: campaignId, character };
        for (const { table, by, owner } of WHOLE) {
          db.prepare(`DELETE FROM ${table} WHERE ${by} = ?`).run(owners[owner]); // nosemgrep -- names from the constant above
          for (const row of kept.whole[table] ?? []) this.insert(table, table === 'encounter_combatants' ? { ...row, npc_id: this.npc(campaignId, row.npc_id) } : row);
        }
        for (const { table, by, owner } of GROWING) {
          if (table === 'messages') continue;
          db.prepare(`DELETE FROM ${table} WHERE ${by} = ? AND ${ADDED}`).run(owners[owner], JSON.stringify(kept.there[table])); // nosemgrep -- names from the constant above
        }
        const notice = this.markChat(campaignId, kept, sessionId);

        const files = this.files(campaignId);
        db.prepare('DELETE FROM turn_files WHERE campaign_id = ?').run(campaignId);
        db.prepare('UPDATE turn_dice SET used = 0 WHERE campaign_id = ?').run(campaignId);
        // The point stays: the Turn can be begun anew more than once. The notice is no part of it
        db.prepare('UPDATE turn_undo SET restoring = 0, rows = ? WHERE campaign_id = ?').run(JSON.stringify({ ...kept, there: this.there(campaignId) }), campaignId);
        swap = swapFiles([{ path: this.worldPath(campaignId), content: point.world }, ...files], this.dataDir);
        return notice;
      })();
      swap?.done();
      return notice;
    } catch (error) {
      swap?.putBack(); // the files were changed and the database was not
      throw error;
    }
  }

  /** The combatant's NPC record can have been deleted meanwhile; those stay as they are. */
  private npc(campaignId: string, id: string | number | null): string | number | null {
    return id !== null && this.db.prepare('SELECT 1 FROM npcs WHERE id = ? AND campaign_id = ?').get(id, campaignId) ? id : null;
  }

  private columns(table: string, row: Row, without: readonly string[] = []): string[] {
    const known = this.db.prepare(`SELECT * FROM ${table} LIMIT 0`).columns().map((c) => c.name); // nosemgrep -- a constant name
    return known.filter((c) => Object.hasOwn(row, c) && !without.includes(c));
  }

  private insert(table: string, row: Row): void {
    const columns = this.columns(table, row);
    this.db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(columns.map((c) => row[c])); // nosemgrep -- names of the table's own columns
  }

  private update(table: string, row: Row, without: readonly string[]): void {
    const columns = this.columns(table, row, without);
    this.db.prepare(`UPDATE ${table} SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...columns.map((c) => row[c]), row.id); // nosemgrep -- names of the table's own columns
  }

  /** What was said since stays readable but is marked: `undone` is the first key, so the GM's history leaves it out (`gmReply.ts`). One notice says why. */
  private markChat(campaignId: string, kept: Kept, sessionId?: string): ChatMessage | undefined {
    const there = JSON.stringify(kept.there.messages);
    const since = this.db.prepare(`SELECT session_id FROM messages WHERE campaign_id = ? AND ${ADDED} ORDER BY rowid DESC LIMIT 1`).get(campaignId, there) as { session_id: string } | undefined;
    this.db.prepare(`UPDATE messages SET metadata_json = '{"undone":true' || CASE WHEN metadata_json LIKE '{"%' THEN ',' || substr(metadata_json, 2) ELSE '}' END
      WHERE campaign_id = ? AND ${ADDED}`).run(campaignId, there);
    const session = sessionId ?? since?.session_id;
    if (session === undefined || !this.db.prepare('SELECT 1 FROM sessions WHERE id = ? AND campaign_id = ?').get(session, campaignId)) return undefined;
    const active = kept.whole.encounter_combatants?.find((c) => c.id === kept.encounter.active_combatant_id);
    const metadata: MessageMetadata = { undo: true, retrieval: { query: '', chunks: [] }, tokens: { prompt: 0, completion: 0 }, latency_ms: 0 };
    const message: ChatMessage = {
      id: randomUUID(), campaign_id: campaignId, session_id: session, role: 'assistant',
      content: undoNotice(plainLine(active?.name, 100) || 'the combatant'), metadata, created_at: new Date().toISOString(),
    };
    this.db.prepare('INSERT INTO messages (id, campaign_id, session_id, role, content, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(message.id, campaignId, session, message.role, message.content, JSON.stringify(metadata), message.created_at);
    return message;
  }
}
