/**
 * #812: the parts of a campaign that a snapshot holds since version 7, next to what `SessionManager` always saved: the character's row, every
 * session with its chat, the fights, the Architecture files and the journal. Rows are kept with all their columns and go back into the columns
 * the table has; whose they are comes from the campaign that is restored, never from the file.
 */
import { readdirSync, readFileSync } from 'fs';
import path from 'path';
import type { DatabaseService } from '../database/sqlite.js';
import { ConflictError, ValidationError } from '../../../shared/errors.js';
import { ARCHITECTURE_NAME } from '../../../shared/netrunning/architecture.js';
import { copyRoleRanks, isRole } from '../../../shared/rules/roleRanks.js';
import { SNAPSHOT_ERRORS } from '../../../shared/rules/snapshot.js';
import { MAX_CHARACTER_DATA_LENGTH } from '../../../shared/schemas/character-library.js';
import type { SnapshotRow, SnapshotWhole } from '../../../shared/types/session.js';
import { ownValue, parseJsonObject } from '../../../shared/utils/rawObject.js';
import type { FileContent } from '../../utils/json.js';
import { validatePath } from '../../utils/json.js';
import { isUnderWay } from '../../utils/turnDice.js';

type Db = ReturnType<DatabaseService['getDatabase']>;
type Table = 'characters' | 'sessions' | 'messages' | 'encounters' | 'encounter_combatants';

const TURN_VERSION_MAX = 2147483647;

function read(file: string): string | null {
  try { return readFileSync(file, 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Where the campaign's files are. A name is checked before it becomes a path. */
export class CampaignFiles {
  readonly world: string;
  readonly journal: string;
  private readonly architectures: string;

  constructor(private readonly dataDir: string, campaignId: string) {
    const dir = path.join(dataDir, 'campaigns', campaignId); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- the id of a campaign row; validatePath below confines it
    validatePath(dir, dataDir);
    this.world = path.join(dir, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    this.journal = path.join(dir, 'journal.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    this.architectures = path.join(dir, 'net-architectures'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
  }

  architecture(name: string): string {
    if (!ARCHITECTURE_NAME.test(name)) throw new ValidationError('Invalid snapshot envelope');
    const file = path.join(this.architectures, `${name}.json`); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- letters, digits, _ and - only
    validatePath(file, this.dataDir);
    return file;
  }

  /** The Architectures there are now; a file the app could not have written is none. */
  names(): string[] {
    try {
      return readdirSync(this.architectures).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter((n) => ARCHITECTURE_NAME.test(n)).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  /** To hold (`holdFiles`), each path once and the world state first, as everybody else who holds several. */
  held(names: readonly string[]): string[] {
    return [this.world, ...[...new Set(names)].sort().map((n) => this.architecture(n)), this.journal];
  }

  read(): SnapshotWhole['files'] {
    return {
      architectures: this.names().flatMap((name) => { const content = read(this.architecture(name)); return content === null ? [] : [{ name, content }]; }),
      journal: read(this.journal),
    };
  }

  /** What has to be on disk afterwards, for `swapFiles`: an Architecture the snapshot does not have goes. */
  back(files: SnapshotWhole['files']): FileContent[] {
    const kept = new Set(files.architectures.map((a) => a.name));
    return [
      ...files.architectures.map((a) => ({ path: this.architecture(a.name), content: a.content })),
      ...this.names().filter((n) => !kept.has(n)).map((n) => ({ path: this.architecture(n), content: null })),
      { path: this.journal, content: files.journal },
    ];
  }
}

/** Neither half of an operation goes into a snapshot, nor is one restored under an operation that goes on. `held`: the Architectures that are held. */
export function assertQuiet(db: Db, campaignId: string, files: CampaignFiles, held: readonly string[]): void {
  if (isUnderWay(`gm/${campaignId}`)) throw new ConflictError(SNAPSHOT_ERRORS.GM_WRITING);
  const ids = db.prepare('SELECT id FROM characters WHERE campaign_id = @id UNION ALL SELECT id FROM sessions WHERE campaign_id = @id').pluck().all({ id: campaignId }) as string[];
  // A new file since the names were read is not held
  if ([campaignId, ...ids].some(isUnderWay) || files.names().some((n) => !held.includes(n))) throw new ConflictError(SNAPSHOT_ERRORS.BUSY);
}

const rows = (db: Db, sql: string, campaignId: string): SnapshotRow[] => db.prepare(sql).all(campaignId) as SnapshotRow[];

export function saveWhole(db: Db, campaignId: string, files: CampaignFiles): SnapshotWhole {
  const campaign = db.prepare('SELECT character_name, session_count FROM campaigns WHERE id = ?').get(campaignId) as { character_name: string | null; session_count: number };
  return {
    character: (db.prepare('SELECT * FROM characters WHERE campaign_id = ?').get(campaignId) as SnapshotRow | undefined) ?? null,
    character_name: campaign.character_name,
    session_count: campaign.session_count,
    chat: {
      sessions: rows(db, 'SELECT * FROM sessions WHERE campaign_id = ? ORDER BY rowid', campaignId),
      messages: rows(db, 'SELECT * FROM messages WHERE campaign_id = ? ORDER BY rowid', campaignId),
    },
    fights: {
      encounters: rows(db, 'SELECT * FROM encounters WHERE campaign_id = ? ORDER BY rowid', campaignId),
      combatants: rows(db, 'SELECT c.* FROM encounter_combatants c JOIN encounters e ON e.id = c.encounter_id WHERE e.campaign_id = ? ORDER BY c.rowid', campaignId),
    },
    files: files.read(),
  };
}

function insert(db: Db, table: Table, row: SnapshotRow): void {
  const columns = db.prepare(`SELECT * FROM ${table} LIMIT 0`).columns().map((c) => c.name).filter((c) => Object.hasOwn(row, c)); // nosemgrep -- a constant name
  db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(columns.map((c) => row[c])); // nosemgrep -- names of the table's own columns
}

/** Nobody, or a character whose sheet can be read: asked before a snapshot is saved and before it is restored. */
export const hasSheet = (row: SnapshotRow | null): boolean => (
  row === null || (typeof row.data === 'string' && row.data.length <= MAX_CHARACTER_DATA_LENGTH && !!parseJsonObject(row.data)));

/** #501: the file's record of rank gains as the reader takes it, with the rank that follows from it. A file from before it comes back to the letter. */
function withRanks(json: string): string {
  const record = parseJsonObject(json)!;
  if (!Object.hasOwn(record, 'role_ranks')) return json;
  copyRoleRanks(record, record);
  const data = JSON.stringify(record);
  if (data.length > MAX_CHARACTER_DATA_LENGTH) throw new ValidationError('Character data exceeds size limit');
  return data;
}

/**
 * The campaign has the snapshot's character again, or none. Another one goes with everything they had (cascade); the inventory is restored after this.
 */
export function restoreCharacter(db: Db, campaignId: string, whole: SnapshotWhole): void {
  const saved = whole.character;
  if (!hasSheet(saved)) throw new ValidationError('Invalid snapshot envelope');
  const owner = saved && db.prepare('SELECT campaign_id FROM characters WHERE id = ?').get(saved.id) as { campaign_id: string | null } | undefined;
  if (owner && owner.campaign_id !== campaignId) throw new ValidationError(SNAPSHOT_ERRORS.OTHER_CHARACTER);
  db.prepare('DELETE FROM characters WHERE campaign_id = ? AND id IS NOT ?').run(campaignId, saved?.id ?? null);
  const data = saved && withRanks(saved.data as string);
  const ownRole = data ? ownValue(parseJsonObject(data), 'role') : undefined;
  const role = isRole(ownRole) ? ownRole : saved?.role ?? null; // #503: the column says what the sheet says
  if (saved && owner) {
    db.prepare('UPDATE characters SET name = ?, role = ?, data = ? WHERE id = ?').run(saved.name, role, data, saved.id);
  } else if (saved) {
    const library = db.prepare('SELECT 1 FROM characters WHERE id = ? AND campaign_id IS NULL').get(saved.source_character_id ?? null);
    insert(db, 'characters', { ...saved, role, data, campaign_id: campaignId, origin: null, source_character_id: library ? saved.source_character_id : null });
  }
  db.prepare('UPDATE campaigns SET character_name = ?, session_count = ? WHERE id = ?').run(whole.character_name, whole.session_count, campaignId);
}

/** Every session as it was, the open one open, and the chat in its order. */
export function restoreChat(db: Db, campaignId: string, { sessions, messages }: SnapshotWhole['chat'], beatChart: (raw: string | null) => string | null): void {
  db.prepare('DELETE FROM sessions WHERE campaign_id = ?').run(campaignId); // with their messages and beats
  const ids = new Set(sessions.map((s) => s.id));
  for (const s of sessions) insert(db, 'sessions', { ...s, campaign_id: campaignId, beat_chart: beatChart(typeof s.beat_chart === 'string' ? s.beat_chart : null) });
  for (const m of messages) if (ids.has(m.session_id)) insert(db, 'messages', { ...m, campaign_id: campaignId });
}

/** The fights as they were, after the NPC records. A Turn that somebody still has on screen must not be taken for one of these: new versions. */
export function restoreFights(db: Db, campaignId: string, { encounters, combatants }: SnapshotWhole['fights']): void {
  const live = (db.prepare('SELECT MAX(turn_version) FROM encounters WHERE campaign_id = ?').pluck().get(campaignId) as number | null) ?? 0;
  db.prepare('DELETE FROM encounters WHERE campaign_id = ?').run(campaignId);
  const ids = new Set(encounters.map((e) => e.id));
  const npc = db.prepare('SELECT 1 FROM npcs WHERE id = ? AND campaign_id = ?');
  for (const e of encounters) {
    const version = Math.min(TURN_VERSION_MAX, Math.max(live, Number.isInteger(e.turn_version) ? e.turn_version as number : 0) + 1);
    insert(db, 'encounters', { ...e, campaign_id: campaignId, turn_version: version });
  }
  for (const c of combatants) if (ids.has(c.encounter_id)) insert(db, 'encounter_combatants', { ...c, npc_id: npc.get(c.npc_id ?? null, campaignId) ? c.npc_id : null });
}
